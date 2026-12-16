require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const express = require('express');
const ncmApi = require('NeteaseCloudMusicApi');
const { setCookie, getCookie } = require('./request');
const axios = require('axios');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ── 扫码登录 ──
app.get('/qr-login', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Tender Night Radio — 网易云登录</title>
  <style>
    body { background:#0a0a0a; color:#dce8f0; font-family:monospace; display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; margin:0; gap:20px; }
    h2 { letter-spacing:0.1em; font-size:16px; }
    #qr-img { width:200px; height:200px; background:#fff; border-radius:8px; }
    #status { font-size:13px; color:#7eb8d4; letter-spacing:0.05em; }
    button { background:#7eb8d4; border:none; padding:10px 24px; font-family:monospace; font-size:13px; cursor:pointer; border-radius:4px; margin-top:8px; }
  </style>
</head>
<body>
  <h2>扫码登录网易云音乐</h2>
  <img id="qr-img" src="" alt="loading..."/>
  <div id="status">正在生成二维码...</div>
  <button onclick="refresh()">刷新二维码</button>
  <script>
    let key = '';
    let pollTimer = null;

    async function refresh() {
      document.getElementById('status').textContent = '正在生成二维码...';
      clearInterval(pollTimer);
      const kr = await fetch('/qr-key').then(r=>r.json());
      key = kr.key;
      const qr = await fetch('/qr-create?key=' + key).then(r=>r.json());
      document.getElementById('qr-img').src = qr.img;
      document.getElementById('status').textContent = '请用网易云 App 扫码';
      poll();
    }

    function poll() {
      pollTimer = setInterval(async () => {
        const r = await fetch('/qr-check?key=' + key).then(r=>r.json());
        if (r.code === 803) {
          clearInterval(pollTimer);
          document.getElementById('status').textContent = '✓ 登录成功！可以关闭此页面了';
        } else if (r.code === 802) {
          document.getElementById('status').textContent = '已扫码，请在 App 上确认...';
        } else if (r.code === 800) {
          clearInterval(pollTimer);
          document.getElementById('status').textContent = '二维码已过期，请刷新';
        }
      }, 2000);
    }

    refresh();
  </script>
</body>
</html>`);
});

app.get('/qr-key', async (req, res) => {
  try {
    const r = await ncmApi.login_qr_key({ cookie: getCookie() });
    res.json({ key: r.body?.data?.unikey });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/qr-create', async (req, res) => {
  try {
    const { key } = req.query;
    const r = await ncmApi.login_qr_create({ key, qrimg: true, cookie: getCookie() });
    res.json({ img: r.body?.data?.qrimg, url: r.body?.data?.qrurl });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/qr-check', async (req, res) => {
  try {
    const { key } = req.query;
    const r = await ncmApi.login_qr_check({ key, cookie: getCookie() });
    if (r.body?.code === 803 && r.body?.cookie) {
      setCookie(r.body.cookie);
      console.log('[NCM] 扫码登录成功');
    }
    res.json({ code: r.body?.code, message: r.body?.message });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 搜索（cloudsearch + 内存缓存 + 405 重试）
const searchCache = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.get('/search', async (req, res) => {
  const { keywords, limit = 10, type = 1 } = req.query;
  const key = `${keywords}|${limit}|${type}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return res.json(hit.body);
  const run = async () => {
    // 旧版 /api/search 频繁触发 405「操作频繁」，改用 cloudsearch（/api/cloudsearch/pc）。
    const r = await ncmApi.cloudsearch({ keywords, limit: Number(limit), type: Number(type), cookie: getCookie() });
    const rows = r.body?.result?.songs || [];
    const songs = rows.map(s => ({
      id: String(s.id),
      name: s.name,
      artist: (s.ar || []).map(a => a.name).join(' / '),
      album: s.al?.name || '',
      duration: s.dt || 0,
    }));
    return { result: { songs } };
  };
  try {
    let body;
    try { body = await run(); }
    catch (e) {
      console.warn('[search] retry after', e.status || e.message);
      await sleep(1200);
      body = await run();
    }
    searchCache.set(key, { t: Date.now(), body });
    if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value);
    res.json(body);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.body?.code });
  }
});

// 获取播放链接 —— 音质从高到低逐级回退：
// jymaster(超清母带) → hires(Hi-Res) → lossless(无损 FLAC) → exhigh(320k) → higher(192k) → standard(128k)
// 旧版 song_url 的 br 参数仍能生效（999000 会返回 FLAC），v1 在某些网络会 -460，所以先试旧版。
const QUALITY_LADDER = [
  { key: 'jymaster', br: 1999000, label: '超清母带' },
  { key: 'hires', br: 999000, label: 'Hi-Res' },
  { key: 'lossless', br: 999000, label: '无损' },
  { key: 'exhigh', br: 320000, label: '320K' },
  { key: 'higher', br: 192000, label: '192K' },
  { key: 'standard', br: 128000, label: '128K' },
];

function rankOf(body1, body2) {
  // 用返回的实际码率/格式判断音质等级，越大越好
  const d = body1?.data?.[0] || body2?.data?.[0] || {};
  if (!d.url) return -1;
  if (d.freeTrialInfo) return -1;                 // 试听片段不算可用音源
  const type = String(d.type || '').toLowerCase();
  const br = Number(d.br) || 0;
  if (type === 'flac' || type === 'ape' || type === 'alac') return 1000 + br;  // 无损优先
  return br;
}

let lastGoodQuality = null;

async function resolveSongUrl(id, level = 'lossless') {
  const cookie = getCookie();
  const start = Math.max(0, QUALITY_LADDER.findIndex(q => q.key === level));

  for (let i = start; i < QUALITY_LADDER.length; i++) {
    const q = QUALITY_LADDER[i];
    // 旧版接口：br 直接决定音质
    try {
      const r = await ncmApi.song_url({ id: Number(id), br: q.br, cookie });
      const d = r.body?.data?.[0];
      if (r.body?.code === 200 && d?.url && !d.freeTrialInfo) {
        if (rankOf(r.body) > 0) {
          lastGoodQuality = { id: String(id), level: q.key, label: q.label, type: d.type, br: d.br };
          return r.body;
        }
      }
    } catch (e) {
      // 换下一档
    }
    // v1 再试一次（无损/母带有时只在 v1 给）
    try {
      const r = await ncmApi.song_url_v1({ id: Number(id), level: q.key, cookie });
      const d = r.body?.data?.[0];
      if (r.body?.code === 200 && d?.url && !d.freeTrialInfo && rankOf(r.body) > 0) {
        lastGoodQuality = { id: String(id), level: q.key, label: q.label, type: d.type, br: d.br };
        return r.body;
      }
    } catch (e) { /* 继续下一档 */ }
    await sleep(120);
  }

  // 全部降级都拿不到（只剩试听片段也返回，至少能播）
  try {
    const r = await ncmApi.song_url({ id: Number(id), br: 128000, cookie });
    return r.body;
  } catch {
    const r = await ncmApi.song_url_v1({ id: Number(id), level: 'standard', cookie });
    return r.body;
  }
}

app.get('/song/url/v1', async (req, res) => {
  try {
    const { id, level = 'lossless' } = req.query;
    const body = await resolveSongUrl(id, level);
    res.json({ ...body, quality: lastGoodQuality });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 当前音质信息（调试用）
app.get('/quality', (req, res) => res.json({ ladder: QUALITY_LADDER.map(q => q.label), last: lastGoodQuality }));

// 代理音频流（浏览器直接播放），转发 Range 以支持拖动进度条
app.get('/stream/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const body = await resolveSongUrl(id, 'standard');
    const songData = body?.data?.[0];
    const url = songData?.url;
    if (!url) return res.status(404).json({ error: '无法获取播放链接' });
    // Flag trial songs via custom header so the main server can detect
    if (songData.freeTrialInfo || songData.payed === 0) {
      res.set('X-NCM-Trial', '1');
    }
    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;
    const resp = await axios.get(url, {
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
    resp.data.on('error', (err) => {
      console.error('[stream] 流中断:', err.message);
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    resp.data.pipe(res);
  } catch (e) {
    console.error('[stream] 错误:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// 获取歌词
app.get('/lyric', async (req, res) => {
  try {
    const { id } = req.query;
    const r = await ncmApi.lyric({ id: Number(id), cookie: getCookie() });
    res.json(r.body);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Similarity seeds are selected by the station from the user's current likes.
app.get('/similar', async (req,res) => {
  const id = String(req.query.id || '');
  if (!/^\d+$/.test(id)) return res.sendStatus(400);
  try {
    const result = await ncmApi.simi_song({id,limit:20,cookie:getCookie()});
    res.json({songs: result.body?.songs || []});
  } catch { res.status(502).json({error:'相似歌曲暂不可用'}); }
});

// 每日推荐
app.get('/recommend/songs', async (req, res) => {
  try {
    const r = await ncmApi.recommend_songs({ cookie: getCookie() });
    res.json(r.body);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 账号信息 ──
let _accountCache = null;
app.get('/user/account', async (req, res) => {
  if (req.query.fresh !== '0' && _accountCache && Date.now() - _accountCache.t < 30 * 60 * 1000) return res.json(_accountCache.body);
  try {
    const r = await ncmApi.user_account({ cookie: getCookie() });
    const body = r.body || {};
    if (body.code === 200 && body.profile?.userId) {
      _accountCache = { t: Date.now(), body };
      return res.json(body);
    }
    res.status(body.code || 500).json(body);
  } catch (e) { res.status(500).json({ error: e.message, code: e.body?.code }); }
});

// ── 听歌排行：type=0 总榜，type=1 周榜 ──
const recordCache = new Map();
app.get('/user/record', async (req, res) => {
  try {
    let uid = req.query.uid;
    if (!uid) {
      if (!_accountCache) {
        const a = await ncmApi.user_account({ cookie: getCookie() });
        if (a.body?.code === 200 && a.body.profile?.userId) _accountCache = { t: Date.now(), body: a.body };
      }
      uid = _accountCache?.body?.profile?.userId;
    }
    if (!uid) return res.status(400).json({ error: 'no uid (未登录？)' });
    const type = String(req.query.type ?? '0');
    const r = await ncmApi.user_record({ uid: Number(uid), type: Number(type), cookie: getCookie() });
    const body = r.body || {};
    recordCache.set(`${uid}:${type}`, { t: Date.now(), body });
    res.json(body);
  } catch (e) { res.status(500).json({ error: e.message, code: e.body?.code }); }
});

// ── 最近播放 ──
const recentSongCache = new Map();
app.get('/user/recent-songs', async (req, res) => {
  try {
    let uid = req.query.uid;
    if (!uid) {
      if (!_accountCache) {
        const a = await ncmApi.user_account({ cookie: getCookie() });
        if (a.body?.code === 200 && a.body.profile?.userId) _accountCache = { t: Date.now(), body: a.body };
      }
      uid = _accountCache?.body?.profile?.userId;
    }
    if (!uid) return res.status(400).json({ error: 'no uid' });
    const limit = Math.min(Number(req.query.limit) || 100, 300);
    const r = await ncmApi.record_recent_song({ uid: Number(uid), limit, cookie: getCookie() });
    const body = r.body || {};
    recentSongCache.set(`${uid}:${limit}`, { t: Date.now(), body });
    res.json(body);
  } catch (e) { res.status(500).json({ error: e.message, code: e.body?.code }); }
});

// Use the signed-in account only. NetEase's SDK requires the literal string "false" to unlike.
app.post('/song/like', async (req,res) => {
  const { id, liked } = req.body;
  if (!/^\d+$/.test(id) || typeof liked !== 'boolean') return res.status(400).json({error:'无效的收藏请求'});
  try {
    const response = await ncmApi.like({id:String(id),like:String(liked),cookie:getCookie()});
    if (response.body?.code !== 200) throw new Error('网易云未确认操作');
    res.json({ok:true});
  } catch { res.status(502).json({error:'网易云未能更新收藏，请确认登录状态'}); }
});

// ── 我喜欢的音乐（likelist） ──
const likeCache = new Map();
app.get('/user/likelist', async (req, res) => {
  try {
    let uid = req.query.uid;
    if (!uid) {
      if (!_accountCache) {
        const a = await ncmApi.user_account({ cookie: getCookie() });
        if (a.body?.code === 200 && a.body.profile?.userId) _accountCache = { t: Date.now(), body: a.body };
      }
      uid = _accountCache?.body?.profile?.userId;
    }
    if (!uid) return res.status(400).json({ error: 'no uid' });
    const r = await ncmApi.likelist({ uid: Number(uid), cookie: getCookie() });
    const body = r.body || {};
    likeCache.set(String(uid), { t: Date.now(), body });
    res.json(body);
  } catch (e) { res.status(500).json({ error: e.message, code: e.body?.code }); }
});

// ── 歌曲详情（批量），用于 likelist 补全 ──
const detailCache = new Map();
app.get('/song/detail', async (req, res) => {
  try {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 300);
    if (!ids.length) return res.json({ songs: [] });
    const key = ids.join(',');
    const hit = detailCache.get(key);
    if (hit && Date.now() - hit.t < 10 * 60 * 1000) return res.json(hit.body);
    const r = await ncmApi.song_detail({ ids: key, cookie: getCookie() });
    const body = { songs: r.body?.songs || [] };
    detailCache.set(key, { t: Date.now(), body });
    if (detailCache.size > 200) detailCache.delete(detailCache.keys().next().value);
    res.json(body);
  } catch (e) { res.status(500).json({ error: e.message, code: e.body?.code }); }
});

// ── 歌单详情（我喜欢的音乐歌单） ──
app.get('/playlist/detail', async (req, res) => {
  try {
    const r = await ncmApi.playlist_detail({ id: Number(req.query.id), cookie: getCookie() });
    res.json(r.body || {});
  } catch (e) { res.status(500).json({ error: e.message, code: e.body?.code }); }
});

// 手动设置 Cookie
app.post('/set-cookie', (req, res) => {
  const { cookie } = req.body;
  if (!cookie) return res.status(400).json({ error: 'cookie 必填' });
  setCookie(cookie);
  res.json({ ok: true });
});

app.get('/cookie-status', (req, res) => {
  const cookie = getCookie();
  res.json({ hasLogin: cookie.includes('MUSIC_U') });
});

const PORT = process.env.NCM_PORT || 3001;
app.listen(PORT, () => {
  const status = getCookie().includes('MUSIC_U') ? '已登录（Cookie 有效）' : '未登录，请访问 http://localhost:3001/qr-login 扫码';
  console.log(`NCM 服务运行中 → http://localhost:${PORT}`);
  console.log(`[NCM] ${status}`);
});
