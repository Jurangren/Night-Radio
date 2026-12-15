const express = require('express');
const router = express.Router();
const claude = require('./claude');
const ncm = require('./ncm');
const state = require('./state');
const tts = require('./tts');
const openai = require('./openai');
const settings = require('./settings');
const scheduler = require('./scheduler');
const covers = require('./covers');
const radio = require('./radio');

// 测试端点：直接调用 OpenAI 兼容接口，不经过任何中间层
const testOpenAI = async (req, res) => {
  const axios = require('axios');
  console.log('[test] OPENAI_API_KEY 长度:', openai.apiKey().length, '| base:', openai.baseUrl(), '| model:', openai.chatModel());
  try {
    const r = await axios.post(`${openai.baseUrl()}/chat/completions`, {
      model: openai.chatModel(),
      messages: [{ role: 'user', content: '说一句你好' }],
    }, {
      headers: { Authorization: `Bearer ${openai.apiKey()}` },
      timeout: 20000,
    });
    res.json({ ok: true, text: r.data.choices[0].message.content });
  } catch (e) {
    console.error('[test] 完整错误:', e.message);
    res.json({
      ok: false,
      message: e.message,
      code: e.code,
      status: e.response?.status,
      data: e.response?.data,
    });
  }
};
router.get('/test-openai', testOpenAI);
router.get('/test-deepseek', testOpenAI);

// ── 设置中心（热加载，改完立即生效，不需要重启）──
const MASK = (v) => {
  const t = String(v ?? '');
  if (!t) return '';
  return t.length <= 6 ? '••••' : `${t.slice(0, 3)}••••${t.slice(-2)}`;
};

function effectiveSettings() {
  const saved = settings.all();
  return {
    saved,
    // 当前真正生效的值（设置页 > .env > 默认）
    effective: {
      quality: settings.get('quality', '', 'lossless'),
      chatBaseUrl: openai.baseUrl(),
      chatModel: openai.chatModel(),
      chatApiKey: MASK(openai.apiKey()),
      ttsBaseUrl: openai.ttsBaseUrl(),
      ttsModel: openai.ttsModel(),
      ttsVoice: openai.ttsVoice(),
      ttsFormat: openai.ttsFormat(),
      ttsSpeed: openai.ttsSpeed() ?? '',
      ttsInstructions: openai.ttsInstructions(),
      ttsApiKey: MASK(openai.ttsApiKey()),
      autoFillMin: settings.get('autoFillMin', '', 4),
      speak: settings.get('speak', '', true) !== false,
      autoFill: settings.get('autoFill', '', true) !== false,
      ncmBaseUrl: process.env.NCM_API_BASE || 'http://localhost:3001',
    },
    editable: settings.EDITABLE,
    file: settings.FILE,
  };
}

router.get('/settings', (req, res) => {
  try { res.json(effectiveSettings()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/settings', (req, res) => {
  try {
    const patch = req.body && typeof req.body === 'object' ? req.body : {};
    settings.set(patch);
    // 热加载：清掉各模块里可能缓存的派生状态
    try { scheduler.reload?.(); } catch {}
    try { require('./radio').reload?.(); } catch {}
    console.log('[settings] 已热更新：', Object.keys(patch).join(', ') || '(空)');
    res.json({ ok: true, ...effectiveSettings() });
  } catch (err) {
    console.error('[/api/settings]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 重置设置（回到 .env）
router.post('/settings/reset', (req, res) => {
  try {
    settings.set(Object.fromEntries(settings.EDITABLE.map(k => [k, ''])));
    try { require('./radio').reload?.(); } catch {}
    res.json({ ok: true, ...effectiveSettings() });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── 电台直播流 ──
// 服务端按时间自己播；客户端只能连/断这条流，不能控制播放/切歌/暂停。
router.get('/radio/now', (req, res) => {
  try { res.json(radio.now()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// 连续音频流（audio/mpeg），支持中途加入，像真的电台
router.get('/radio/stream', (req, res) => {
  try { radio.join(req, res); }
  catch (err) {
    console.error('[/api/radio/stream]', err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.end();
  }
});

// GET /api/now — 当前播放状态
router.get('/now', (req, res) => {
  res.json(state.getNowPlaying() || { status: 'idle', serverTime: Date.now() });
});

// GET /api/taste — 最近播放记录
router.get('/taste', (req, res) => {
  res.json(state.getRecentPlays(20));
});

// GET /api/history — 播放历史（用于日志页）
router.get('/history', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 60, 300);
  res.json(state.getRecentPlays(limit));
});

// GET /api/messages — 与 DJ 的对话历史
router.get('/messages', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 40, 200);
  res.json(state.getMessages(limit));
});

// GET /api/covers?ids=1,2,3 — 封面/元数据批量查询
router.get('/covers', async (req, res) => {
  try {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 80);
    if (!ids.length) return res.json({});
    res.json(await covers.get(ids));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/chat — 与 DJ 对话
router.post('/chat', async (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ error: 'message 必填' });

  try {
    const response = await claude.think(message);
    const items = await resolveNames(response.play || []);
    response.items = items;
    state.addMessage('user', message);
    state.addMessage('assistant', response.say || '');
    // 真正排进电台队列，并通过 WS 通知所有前端
    const added = radio.enqueue(items);
    response.queued = added;
    response.radio = radio.now();
    global.broadcast({ type: 'queue', data: response.radio.queue });
    // 文本先返回；语音由前端按需调用 /api/tts，避免把对话卡在 TTS 上。
    res.json(response);
  } catch (err) {
    // AI 网关不可达 / 超时：不把 500 甩给前端，改从本地曲库按关键词找歌排进队列
    console.warn('[/api/chat] AI 不可用，尝试本地曲库兜底：', err.message);
    let items = [];
    try { items = localSearchSongs(message, 6); } catch {}
    if (items.length) {
      const added = radio.enqueue(items);
      const say = added
        ? 'DJ 网关暂时连不上，先从本地曲库给你排了 ' + added + ' 首。'
        : 'DJ 网关暂时连不上；你要的这几首已经在队列里了，稍后就会播到。';
      state.addMessage('user', message);
      state.addMessage('assistant', say);
      global.broadcast({ type: 'queue', data: radio.now().queue });
      return res.json({ say, play: [], reason: '', items, queued: added, radio: radio.now(), fallback: 'library' });
    }
    res.status(503).json({ error: 'AI DJ 暂时连不上，本地曲库也没找到匹配的歌：' + err.message });
  }
});

// POST /api/tts — 按需合成语音（带磁盘缓存）
router.post('/tts', async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 600);
  if (!text) return res.status(400).json({ error: 'text 必填' });
  try {
    const audio = await tts.synthesize(text);
    res.json({ audio });
  } catch (err) {
    console.error('[/api/tts]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 从自然语言里抽关键词，在本地曲库里找歌（AI 不可用时的兜底）
function localSearchSongs(text, limit = 5) {
  const raw = String(text || '').trim()
    .replace(/^(我想|我要|想|要|给我|帮我|请|麻烦|能不能|可以)?\s*(听|放|播|来|推荐|点)?\s*(一首|几首|一些)?\s*/u, '')
    .replace(/[，。！？,.!?\s]+$/g, '')
    .trim();
  const candidates = [raw];
  // 「想听 歌名 - 艺术家」这种直接拆
  const parts = raw.split(/\s+[-–—]\s+/);
  if (parts.length > 1) candidates.push(...parts);
  // 再按常见语气词拆：「想听王菲的歌」→「王菲」
  for (const c of [...candidates]) {
    const m = c.match(/^(.*?)(?:的)?(?:歌|歌曲|音乐)$/u);
    if (m && m[1]) candidates.push(m[1].trim());
  }
  const out = [];
  const seen = new Set();
  for (const kw of candidates.map(k => k.trim()).filter(k => k.length >= 1)) {
    for (const r of state.searchLibrary(kw, 20, 0).songs) {
      const id = String(r.song_id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: r.song_name, artist: r.artist, album: r.album, duration: Number(r.duration) || 0, source: 'library' });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

// POST /api/resolve — 把 "歌名 - 艺术家" 批量解析成可播放歌曲
// 先按歌名检索（本地曲库优先），再按艺术家/歌名相似度打分，避免整串搜索命中无关歌曲。
async function resolveNames(input) {
  const names = Array.isArray(input) ? input.slice(0, 20) : [];
  if (!names.length) return [];
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s·・.。'’"“”]/g, '');
  const toSec = (d) => {
    if (!d) return 0;
    const n = Number(d);
    if (Number.isFinite(n) && n > 0) return n > 10000 ? Math.round(n / 1000) : n;
    const m = String(d).match(/^(\d+):(\d{1,2})$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
  };
  const scoreOf = (name, artist, title, artistHint) => {
    let score = 0;
    const n = norm(name), t = norm(title), a = norm(artist), h = norm(artistHint);
    if (n === t) score += 10;
    else if (t && t.length > 2 && (n.includes(t) || t.includes(n))) score += 5;
    if (h) {
      if (a === h) score += 4;
      else if (a && (a.includes(h) || h.includes(a))) score += 2;
    }
    return score;
  };
  const out = [];
  const seen = new Set();
  for (const raw of names) {
    const full = String(raw || '').trim();
    if (!full) continue;
    const parts = full.split(/\s+[-–—]\s+/);
    const title = parts[0].trim();
    const artistHint = parts.slice(1).join(' ').trim();

    // 1) 本地曲库优先：秒回、不会受 NCM 搜索风控影响
    let localBest = null;
    try {
      const pool = new Map();
      if (title) {
        for (const r of state.searchLibrary(title, 40, 0).songs) pool.set(String(r.song_id), r);
      }
      if (artistHint) {
        for (const r of state.searchLibrary(artistHint, 25, 0).songs) {
          if (norm(r.song_name).includes(norm(title)) || norm(title).includes(norm(r.song_name))) {
            pool.set(String(r.song_id), r);
          }
        }
      }
      const ranked = [...pool.values()]
        .map(r => ({ r, score: scoreOf(r.song_name, r.artist, title, artistHint) }))
        .sort((x, y) => y.score - x.score);
      if (ranked[0] && ranked[0].score >= 5) localBest = ranked[0];
    } catch (err) {
      console.warn('[/api/resolve] local', title, err.message);
    }
    if (localBest) {
      const r = localBest.r;
      const id = String(r.song_id);
      if (!seen.has(id)) {
        seen.add(id);
        out.push({ id, name: r.song_name, artist: r.artist, album: r.album, duration: toSec(r.duration), source: 'library' });
      }
      continue;
    }

    // 2) 回退到 NCM 搜索（当前 NetEase 搜索接口可能 500，失败则跳过）
    let hits = [];
    try {
      const queries = [artistHint ? `${title} ${artistHint}` : title];
      const sets = [];
      for (const q of queries) sets.push(await ncm.search(q, 8).catch(() => []));
      if (!sets.flat().length && artistHint) sets.push(await ncm.search(title, 8).catch(() => []));
      const byId = new Map();
      for (const row of sets.flat()) if (!byId.has(String(row.id))) byId.set(String(row.id), row);
      hits = [...byId.values()];
    } catch (err) { console.warn('[/api/resolve] ncm', title, err.message); }
    const scored = hits
      .filter(h => !seen.has(String(h.id)))
      .map(h => ({ h, score: scoreOf(h.name, h.artist, title, artistHint) }))
      .filter(x => x.score >= 5)
      .sort((a, b) => b.score - a.score);
    const best = scored[0]?.h;
    if (best) {
      seen.add(String(best.id));
      out.push({ ...best, duration: toSec(best.duration) });
    }
  }
  return out;
}

router.post('/resolve', async (req, res) => {
  try { res.json(await resolveNames(req.body?.names)); }
  catch (err) { console.error('[/api/resolve]', err.message); res.json([]); }
});



// POST /api/search — 搜索歌曲
router.post('/search', async (req, res) => {
  const { keyword } = req.body;
  if (!keyword) return res.status(400).json({ error: 'keyword 必填' });
  try {
    const results = await ncm.search(keyword);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/song-url/:id — 获取播放链接（短缓存，避免连续切歌时重复请求）
const urlCache = new Map();
const URL_TTL = 8 * 60 * 1000;
router.get('/song-url/:id', async (req, res) => {
  const id = String(req.params.id);
  const hit = urlCache.get(id);
  if (hit && Date.now() - hit.at < URL_TTL) return res.json({ url: hit.url });
  try {
    let url = await ncm.getSongUrl(id, settings.get('quality', '', 'lossless'));
    url = String(url).replace(/^http:\/\//, 'https://');
    urlCache.set(id, { url, at: Date.now() });
    res.json({ url });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

// GET /api/lyrics/:id — 歌词
router.get('/lyrics/:id', async (req, res) => {
  try {
    const lyric = await ncm.getLyric(req.params.id);
    res.json({ lyric });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

// GET /api/stream/:id — 通过 NCM 服务代理音频流
router.get('/stream/:id', async (req, res) => {
  try {
    const axios = require('axios');
    const NCM_BASE = process.env.NCM_API_BASE || 'http://localhost:3001';
    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;
    const resp = await axios.get(`${NCM_BASE}/stream/${req.params.id}`, {
      responseType: 'stream',
      timeout: 120000,
      headers,
      maxRedirects: 5,
      validateStatus: s => s >= 200 && s < 400,
    });
    res.status(resp.status === 206 ? 206 : 200);
    res.set('Content-Type', resp.headers['content-type'] || 'audio/mpeg');
    if (resp.headers['content-length']) res.set('Content-Length', resp.headers['content-length']);
    if (resp.headers['content-range']) res.set('Content-Range', resp.headers['content-range']);
    res.set('Accept-Ranges', 'bytes');
    // Detect expired VIP — notify frontend
    if (resp.headers['x-ncm-trial'] === '1') {
      console.warn('[stream] VIP cookie 可能已过期，返回试听片段');
      global.broadcast({ type: 'vip-expired' });
    }
    resp.data.on('error', (err) => {
      console.error('[stream proxy] 流中断:', err.message);
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    resp.data.pipe(res);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/recommend — 主动推荐 10 首歌 + DJ 播报
router.post('/recommend', async (req, res) => {
  try {
    const recent = state.getRecentPlays(30);
    let response = { say: '', play: [], reason: '' };
    let aiError = '';
    try {
      response = await claude.recommend(recent);
    } catch (err) {
      aiError = err.message;
      console.warn('[/api/recommend] AI 不可用，改用本地曲库 / 每日推荐：', err.message);
    }

    // 不再等待 TTS：文本和歌单立即返回，语音由前端按需请求。
    let items = await resolveNames(response.play || []);
    if (!items.length) {
      // AI 失败或没解析出歌：从本地曲库 / 网易云每日推荐补一批
      const added = await radio.fallbackBatch(10);
      if (!added) return res.status(503).json({ error: aiError || '暂时没有可播放的歌曲（本地曲库为空且网易云不可达）' });
      items = radio.now().queue.slice(0, 10);
    }
    const added = radio.enqueue(items);
    const payload = { ...response, items, queued: added, radio: radio.now() };
    global.broadcast({ type: 'recommend', ...payload });
    res.json(payload);
  } catch (err) {
    console.error('[/api/recommend]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/played — 记录播放
router.post('/played', (req, res) => {
  const { id, name, artist, album, duration } = req.body;
  if (!id || !name) return res.status(400).json({ error: '缺少参数' });
  state.addPlay({ id, name, artist });
  state.setNowPlaying({ id: String(id), name, artist, album: album || '', duration: duration || 0, playing: true });
  global.broadcast({ type: 'now-playing', data: { id: String(id), name, artist, album: album || '', duration: duration || 0, playing: true } });
  res.json({ ok: true });
});

// GET /api/weather — 当前天气
router.get('/weather', async (req, res) => {
  try {
    const weather = require('./weather');
    const data = await weather.getCurrent();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ====== 本地曲库 API ======

// GET /api/library — 搜索/浏览曲库
router.get('/library', (req, res) => {
  const { keyword, limit = 50, offset = 0 } = req.query;
  const result = state.searchLibrary(keyword, parseInt(limit), parseInt(offset));
  res.json(result);
});

// GET /api/library/stats — 曲库统计
router.get('/library/stats', (req, res) => {
  res.json(state.getLibraryStats());
});
// GET /api/library/random — 随机获取歌曲
router.get('/library/random', (req, res) => {
  const count = parseInt(req.query.count) || 10;
  const exclude = req.query.exclude ? req.query.exclude.split(',') : [];
  const songs = state.getRandomFromLibrary(count, exclude);
  res.json(songs);
});



// POST /api/briefing — 手动触发早间播报
router.post('/briefing', async (req, res) => {
  try {
    await scheduler.morningBriefing();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
