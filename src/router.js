const express = require('express');
const router = express.Router();
const claude = require('./claude');
const ncm = require('./ncm');
const state = require('./state');
const tts = require('./tts');
const openai = require('./openai');
const settings = require('./settings');
const prompts = require('./prompts');
const narration = require('./narration');
const scheduler = require('./scheduler');
const covers = require('./covers');
const radio = require('./radio');
const songContext = require('./song-context');
const { QueueError } = require('./queue');
const { resolveNames } = require('./resolve');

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
    saved: { ...saved, chatApiKey: MASK(saved.chatApiKey), ttsApiKey: MASK(saved.ttsApiKey) },
    // 当前真正生效的值（设置页 > .env > 默认）
    effective: {
      quality: settings.get('quality', '', 'lossless'),
      chatBaseUrl: openai.baseUrl(),
      chatModel: openai.chatModel(),
      chatApiKey: MASK(openai.apiKey()),
      ttsBaseUrl: openai.ttsBaseUrl(),
      ttsModel: openai.ttsModel(),
      ttsVoice: openai.ttsVoice(),
      japaneseVoice: narration.enabled(),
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

router.get('/prompts', (req,res) => res.json(prompts.list()));
router.put('/prompts/:id', (req,res) => {
  try {
    prompts.save(req.params.id,req.body?.text);
    if (['intro','bilingual','persona','comments'].includes(req.params.id)) radio.refreshPreviewVoice();
    res.json(prompts.list());
  } catch (error) { res.status(400).json({error:error.message}); }
});

router.get('/settings', (req, res) => {
  try { res.json(effectiveSettings()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/settings', (req, res) => {
  try {
    const patch = req.body && typeof req.body === 'object' ? req.body : {};
    const language = narration.enabled();
    settings.set(patch);
    if (language !== narration.enabled()) radio.refreshPreviewVoice();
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
    const language = narration.enabled();
    settings.set(Object.fromEntries(settings.EDITABLE.map(k => [k, ''])));
    if (language !== narration.enabled()) radio.refreshPreviewVoice();
    try { require('./radio').reload?.(); } catch {}
    res.json({ ok: true, ...effectiveSettings() });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── 电台直播流 ──
// 播放进度由服务端统一推进；接收器独立连接。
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

// Full calendar day, chronological, independent of the bounded recent-history list.
router.get('/timeline', (req,res) => {
  const day = String(req.query.day || '');
  const plays = state.playsOn(day);
  if (!plays) return res.status(400).json({ error: '日期无效' });
  const [year, month, date] = day.split('-').map(Number);
  const start = new Date(year, month-1, date).getTime()/1000;
  const end = new Date(year, month-1, date+1).getTime()/1000;
  res.json({ day, start, end, liveId:radio.now().playId, now: Math.floor(Date.now()/1000), plays });
});

router.get('/favorite/:id',async (req,res)=>{
  const {id} = req.params;
  if (!/^\d+$/.test(id)) return res.sendStatus(400);
  try { res.set('Cache-Control','no-store').json({id,liked:await ncm.favorite(id)}); }
  catch { res.status(502).json({error:'无法读取网易云收藏，请检查登录状态'}); }
});
router.post('/favorite/:id',async (req,res)=>{
  const {id} = req.params, {liked} = req.body;
  if (typeof liked !== 'boolean' || !/^\d+$/.test(id)) return res.sendStatus(400);
  if (radio.now().track?.id !== id) return res.status(409).json({ error:'已换歌，请重新确认' });
  try {
    const result = {id,liked:await ncm.favorite(id,liked)};
    global.broadcast?.({type:'favorite',data:result});
    res.json(result);
  } catch { res.status(502).json({error:'未能确认网易云收藏状态，请稍后重试'}); }
});

router.post('/radio/control', async (req,res) => {
  try {
    const { type, id, otherId, position, startedAt } = req.body;
    if (type === 'previous') {
      const previous = state.getRecentPlays(20).find(s=>s.song_id!==radio.now().track?.id);
      if (!previous) throw new QueueError('暂无上一首');
      const song = state.libraryItem(previous.song_id) || {id:previous.song_id,name:previous.song_name,artist:previous.artist};
      return res.json(await radio.control([], [song], 'now', startedAt));
    }
    if (type === 'request') {
      const item = state.libraryItem(id) || state.getRecentPlays(300)
        .find(row => row.song_id === String(id));
      if (!item) throw new QueueError('无法找到这首歌');
      const song = item.song_id ? {id:item.song_id, name:item.song_name, artist:item.artist} : item;
      return res.json(await radio.control([], [song], 'next', startedAt));
    }
    res.json(await radio.control([{ type, id, otherId, position }], [], 'next', startedAt));
  } catch (err) { res.status(err instanceof QueueError ? err.status : 500).json({error:err.message}); }
});

// The model sees a snapshot. IDs are always checked against that snapshot AND the live queue.
router.post('/chat', async (req, res) => {
  const message = String(req.body?.message || '').trim();
  if (!message) return res.status(400).json({ error: 'message 必填' });
  const sentAt = Math.floor(Date.now()/1000);
  const snapshot = radio.now();
  try {
    let response, items;
    try {
      response = await claude.think(message, snapshot);
    } catch (err) {
      items = localSearchSongs(message, 6);
      if (!items.length) return res.status(503).json({error:'暂时连不上 DJ，本地曲库也没有匹配结果。'});
      response = { say:'DJ 暂时离线，已从本地曲库选歌。', play:[], fallback:'library' };
    }
    const originalSay = response.say;
    const actions = response.actions || [];
    if (!Array.isArray(actions)) throw new QueueError('DJ 的排歌指令不完整');
    const ids = new Set(snapshot.queue.map(song=>song.id));
    for (const a of actions) {
      if (!a || [a.id,a.otherId].some(id=>id && !ids.has(String(id)))) throw new QueueError('请确认要调整的是待播歌曲');
    }
    items ??= await resolveNames(response.play || []);
    if (!actions.length && (response.mix || /^我现在想听「.+」一点的感觉，给我排几首/.test(message))) {
      items = await radio.mix(items,Math.max(4,Math.round((items.length || 8)/4)*4));
      response.play = items.map(s=>`${s.name} - ${s.artist}`);
    }
    const placement = items.length ? response.placement || 'next' : 'next';
    let change = { radio: radio.now(), queued: 0 };
    if (actions.length && snapshot.queue.map(t=>t.id).join(',') !== change.radio.queue.map(t=>t.id).join(',')) {
      throw new QueueError('队列已变动，请确认后重试',409);
    }
    if (actions.length || items.length) {
      change = await radio.control(actions, items, placement, snapshot.startedAt);
    }
    if (response.play?.length && !change.queued && !actions.length) response.say = items.length
      ? '歌曲正在播出或已经排好，不重复添加。' : '没有找到可用音源，队列未变。';
    if (!response.say && actions.length) response.say = '已调整播出顺序。';
    const repliedAt = Math.floor(Date.now()/1000);
    state.addMessage('user',message,sentAt);
    if (response.say !== originalSay) response.japanese = [];
    const {japanese,...visible} = response;
    visible.messageId = state.addMessage('assistant',response.say || '',repliedAt,japanese);
    visible.sentAt = sentAt;
    visible.repliedAt = repliedAt;
    res.json({ ...visible, items, ...change });
  } catch (err) {
    res.status(err instanceof QueueError ? err.status : 500).json({error:err.message});
  }
});

// POST /api/tts — 按需合成语音（带磁盘缓存）
router.post('/tts', async (req, res) => {
  const raw = String(req.body?.text || '').trim();
  if (!raw) return res.status(400).json({ error: 'text 必填' });
  try {
    const id = Number(req.body.messageId);
    let lines = [];
    if (narration.enabled()) {
      if (Number.isSafeInteger(id) && id>0) lines = state.voiceLines(id);
      // Old chat rows predating Japanese mode are translated here, then cached as audio.
      if (!lines.length && raw.length <= 2400) lines = (await claude.spoken(raw, true)).japanese;
    }
    const controller = new AbortController();
    res.once('close',()=>{ if (!res.writableEnded) controller.abort(); });
    const spoken = lines.length ? lines : narration.split(raw);
    const urls = await narration.synthesize(spoken,tts.synthesize,controller.signal);
    res.json({audio:urls[0], urls, language:lines.length?'ja':'original'});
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
    res.json(await songContext.lyrics(req.params.id));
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

// Manual batches use the same verified pool as startup and automatic refills.
router.post('/recommend', async (req,res) => {
  try {
    const items = await radio.fill({manual:true});
    if (!items.length) return res.status(503).json({error:'暂时没有可用的新曲目'});
    res.json({items,queued:items.length,discoveries:items.filter(s=>s.discovery).length,
      play:items.map(s=>`${s.name} - ${s.artist}`),say:'',radio:radio.now()});
  } catch (err) { res.status(500).json({error:err.message}); }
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
