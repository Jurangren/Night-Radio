// Album / song artwork lookup via NetEase metadata, cached in memory.
// Uses the same cookie as the bundled ncm-server so private/VIP metadata works.
const path = require('path');

let ncmApi = null;
try { ncmApi = require('NeteaseCloudMusicApi'); } catch (e) { console.warn('[covers] NeteaseCloudMusicApi 未安装，封面将不可用'); }

function readCookie() {
  if (process.env.NCM_COOKIE) return process.env.NCM_COOKIE;
  try {
    const { getCookie } = require('../ncm-server/request');
    return getCookie() || '';
  } catch {
    try { return require('fs').readFileSync(path.join(__dirname, '../.ncm_cookie'), 'utf8').trim(); }
    catch { return ''; }
  }
}

const cache = new Map(); // id -> {id, name, artist, album, cover, duration, at}
const TTL = 6 * 60 * 60 * 1000;

function normalizeCover(url) {
  if (!url) return '';
  let u = String(url).replace(/^http:\/\//, 'https://');
  // Smaller rendition is plenty for the UI and much faster on mobile.
  if (u.includes('music.126.net') && !u.includes('?')) u += '?param=320y320';
  return u;
}

async function fetchDetails(ids) {
  if (!ncmApi || !ids.length) return [];
  const cookie = readCookie();
  const r = await ncmApi.song_detail({ ids: ids.join(','), cookie });
  const songs = r?.body?.songs || [];
  return songs.map(s => ({
    id: String(s.id),
    name: s.name,
    artist: (s.ar || []).map(a => a.name).join(' / '),
    album: s.al?.name || '',
    cover: normalizeCover(s.al?.picUrl),
    duration: s.dt ? Math.round(s.dt / 1000) : 0,
    at: Date.now(),
  }));
}

async function get(ids) {
  const want = [...new Set((Array.isArray(ids) ? ids : String(ids).split(',')).map(String).filter(Boolean))];
  const out = {};
  const missing = [];
  for (const id of want) {
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < TTL) out[id] = hit;
    else missing.push(id);
  }
  // NetEase detail accepts a batch; chunk to keep URLs sane.
  for (let i = 0; i < missing.length; i += 40) {
    try {
      const rows = await fetchDetails(missing.slice(i, i + 40));
      for (const row of rows) {
        cache.set(row.id, row);
        out[row.id] = row;
      }
    } catch (e) {
      console.warn('[covers] lookup failed:', e.message);
    }
  }
  // Remember misses briefly so we do not hammer the API for unavailable songs.
  for (const id of missing) {
    if (!out[id]) {
      const row = { id, cover: '', at: Date.now() };
      cache.set(id, row);
      out[id] = row;
    }
  }
  return out;
}

module.exports = { get };
