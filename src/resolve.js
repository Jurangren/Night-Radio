const state = require('./state');
const ncm = require('./ncm');

const norm = (s) => String(s || '').toLowerCase().replace(/[\s·・.。'’"“”]/g, '');

function toSec(d) {
  if (!d) return 0;
  const n = Number(d);
  if (Number.isFinite(n) && n > 0) return n > 10000 ? Math.round(n / 1000) : n;
  const m = String(d).match(/^(\d+):(\d{1,2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

function scoreOf(name, artist, title, artistHint) {
  let score = 0;
  const n = norm(name), t = norm(title), a = norm(artist), h = norm(artistHint);
  if (n === t) score += 10;
  else if (t && t.length > 2 && (n.includes(t) || t.includes(n))) score += 5;
  if (h) {
    if (a === h) score += 4;
    else if (a && (a.includes(h) || h.includes(a))) score += 2;
  }
  return score;
}

// 把 "歌名 - 艺术家" 批量解析成可播放歌曲（本地曲库优先，其次 NCM 搜索）
async function resolveNames(input) {
  const names = Array.isArray(input) ? input.slice(0, 20) : [];
  if (!names.length) return [];
  const out = [];
  const seen = new Set();
  for (const raw of names) {
    const full = String(raw || '').trim();
    if (!full) continue;
    const parts = full.split(/\s+[-–—]\s+/);
    const title = parts[0].trim();
    const artistHint = parts.slice(1).join(' ').trim();

    // 1) 本地曲库优先：秒回、不受 NCM 搜索风控影响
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

    // 2) 回退到 NCM 搜索
    let hits = [];
    try {
      const q = artistHint ? `${title} ${artistHint}` : title;
      const sets = [await ncm.search(q, 8).catch(() => [])];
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

module.exports = { resolveNames, toSec };
