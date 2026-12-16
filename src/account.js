// 账号画像：从网易云实时拉取用户真实听歌数据（总榜/周榜/最近播放/喜欢的歌）
// 每次调用都重新请求接口（不缓存），保证 DJ 的选歌依据就是"此刻的真实数据"。
const axios = require('axios');

const BASE = () => process.env.NCM_API_BASE || 'http://localhost:3001';

async function get(path, params = {}, timeout = 25000) {
  const { data } = await axios.get(`${BASE()}${path}`, { params, timeout });
  return data;
}

function pickSong(s, extra = {}) {
  if (!s) return null;
  const ar = s.ar?.map(a => a.name).join(' / ') || s.artist || '';
  const al = s.al?.name || s.album || '';
  return {
    id: String(s.id),
    name: s.name || '',
    artist: ar,
    album: al,
    duration: s.dt ? Math.round(s.dt / 1000) : (s.duration || 0),
    ...extra,
  };
}

async function getAccount() {
  try {
    const data = await get('/user/account');
    const p = data?.profile || {};
    if (!p.userId) return null;
    return { userId: String(p.userId), nickname: p.nickname || '', avatar: p.avatarUrl || '', vipType: data?.account?.vipType || 0 };
  } catch { return null; }
}

// 听歌排行 type: 0=总榜(所有时间) 1=周榜(最近一周)
async function getRecord(type = 0, timeout) {
  try {
    const data = await get('/user/record', { type: String(type) }, timeout);
    const rows = type === 1 ? (data?.weekData || []) : (data?.allData || []);
    return rows.map(r => pickSong(r.song, { playCount: r.playCount || 0, score: r.score || 0 })).filter(s => s?.id);
  } catch { return []; }
}

// 最近播放
async function getRecent(limit = 100, timeout) {
  try {
    const data = await get('/user/recent-songs', { limit: String(limit) }, timeout);
    const list = data?.data?.list || [];
    return list.map(row => pickSong(row.data || row, { playTime: row.playTime || 0 }))
      .filter(s => s && s.id && s.name);
  } catch { return []; }
}

// 我喜欢的音乐（likelist 只有 id，再补歌曲详情）
async function getLiked(limit = 60) {
  try {
    const data = await get('/user/likelist');
    const ids = (data?.ids || []).slice(0, limit);
    if (!ids.length) return [];
    const out = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      try {
        const d = await get('/song/detail', { ids: chunk.join(',') });
        for (const s of (d?.songs || [])) {
          const item = pickSong(s);
          if (item?.id) out.push(item);
        }
      } catch { /* 忽略 */ }
    }
    return out.slice(0, limit);
  } catch { return []; }
}

// 汇总成一份实时画像（每次都重新请求接口）
async function buildProfile() {
  const [account, allTime, week, recent, liked] = await Promise.all([
    getAccount(),
    getRecord(0),
    getRecord(1),
    getRecent(100),
    getLiked(60),
  ]);

  const artists = new Map();
  const albums = new Map();
  const bump = (map, name, w) => { if (name) map.set(name, (map.get(name) || 0) + w); };
  allTime.slice(0, 30).forEach((s, i) => { bump(artists, s.artist, 30 - i); bump(albums, s.album, 30 - i); });
  week.slice(0, 20).forEach((s, i) => { bump(artists, s.artist, 20 - i); bump(albums, s.album, 20 - i); });
  recent.slice(0, 40).forEach(s => { bump(artists, s.artist, 2); bump(albums, s.album, 2); });
  liked.slice(0, 40).forEach(s => { bump(artists, s.artist, 3); bump(albums, s.album, 3); });

  const top = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);

  return {
    fetchedAt: Date.now(),
    account,
    allTime,
    week,
    recent,
    liked,
    topArtists: top(artists, 12),
    topAlbums: top(albums, 8),
  };
}

module.exports = { buildProfile, getAccount, getRecord, getRecent, getLiked };

// ── 候选池：从实时账号数据里挑出「真的在这个账号里出现过的歌」──
// 用于给 AI 的选歌结果做校验/兜底，避免模型凭记忆乱编（比如乱推周杰伦）。
function buildPool(p) {
  const pool = new Map();
  const add = (s, weight, tag) => {
    if (!s || !s.id || !s.name) return;
    const cur = pool.get(s.id);
    if (cur) {
      cur.weight = Math.max(cur.weight, weight);
      if (!cur.tags.includes(tag)) cur.tags.push(tag);
    } else {
      pool.set(s.id, {
        id: s.id,
        name: s.name,
        artist: s.artist || '',
        album: s.album || '',
        duration: s.duration || 0,
        weight,
        tags: [tag],
      });
    }
  };
  (p.allTime || []).forEach((s, i) => add(s, 100 - i, '总榜'));
  (p.week || []).forEach((s, i) => add(s, 90 - i, '周榜'));
  (p.recent || []).forEach(s => add(s, 40, '最近'));
  (p.liked || []).forEach(s => add(s, 30, '喜欢'));
  return [...pool.values()];
}

// 按权重加权随机抽取 n 首，排除 exclude 里的 id 与艺人尽量不重复
function pickFromPool(pool, n = 10, excludeIds = [], opts = {}) {
  const { spreadArtists = true } = opts;
  const excluded = new Set(excludeIds.map(String));
  const items = pool.filter(x => !excluded.has(String(x.id)));
  if (!items.length) return [];
  const out = [];
  const usedArtists = new Set();
  let guard = 0;
  while (out.length < n && guard++ < n * 40) {
    const candidates = spreadArtists && out.length < n
      ? items.filter(x => !usedArtists.has(x.artist))
      : items;
    const list = candidates.length ? candidates : items;
    const total = list.reduce((sum, x) => sum + Math.max(1, x.weight), 0);
    let r = Math.random() * total;
    let chosen = list[list.length - 1];
    for (const x of list) {
      r -= Math.max(1, x.weight);
      if (r <= 0) { chosen = x; break; }
    }
    if (out.some(x => x.id === chosen.id)) continue;
    out.push(chosen);
    usedArtists.add(chosen.artist);
  }
  return out;
}

module.exports.buildPool = buildPool;
module.exports.pickFromPool = pickFromPool;
