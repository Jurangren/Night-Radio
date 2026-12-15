// 把网易云账号里的「我喜欢的音乐 / 最近播放 / 听歌排行」同步进本地曲库（tim.db 的 library 表）。
// 用法：node scripts/sync-library.js
// 需要 ncm-server 正在运行（NCM_API_BASE，默认 http://127.0.0.1:3001）并已登录。
require('dotenv').config();
const path = require('path');
const Database = require('better-sqlite3');
const axios = require('axios');

const BASE = process.env.NCM_API_BASE || 'http://127.0.0.1:3001';
const db = new Database(path.join(__dirname, '../tim.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS library (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id TEXT UNIQUE NOT NULL,
    song_name TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT DEFAULT '',
    album_id TEXT DEFAULT '',
    duration TEXT DEFAULT '',
    source TEXT DEFAULT 'ncm',
    created_at INTEGER DEFAULT (unixepoch())
  );
`);

const upsert = db.prepare(`
  INSERT INTO library (song_id, song_name, artist, album, album_id, duration, source)
  VALUES (?, ?, ?, ?, ?, ?, 'ncm')
  ON CONFLICT(song_id) DO UPDATE SET
    song_name = excluded.song_name,
    artist = excluded.artist,
    album = excluded.album,
    album_id = excluded.album_id,
    duration = excluded.duration
`);

const get = async (p, params) => (await axios.get(BASE + p, { params, timeout: 30000 })).data;

function collectFromDetail(songs) { return songs || []; }

async function details(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150);
    try {
      const d = await get('/song/detail', { ids: chunk.join(',') });
      out.push(...(d.songs || []));
    } catch (e) {
      console.warn('[sync] song/detail 失败：', e.message);
    }
    process.stdout.write(`\r[sync] 歌曲详情 ${Math.min(ids.length, i + 150)} / ${ids.length}`);
  }
  process.stdout.write('\n');
  return out;
}

function toRow(s) {
  if (!s || !s.id || !s.name) return null;
  const artist = (s.ar || []).map(a => a.name).join(' / ') || s.artist || '';
  const album = s.al?.name || s.album || '';
  const albumId = s.al?.id ? String(s.al.id) : '';
  const duration = s.dt ? String(Math.round(s.dt / 1000)) : String(s.duration || '');
  return { id: String(s.id), name: s.name, artist, album, albumId, duration };
}

(async () => {
  try {
    const liked = (await get('/user/likelist')).ids || [];
    console.log('[sync] 我喜欢的音乐：', liked.length, '首');
    const recent = ((await get('/user/recent-songs', { limit: 300 })).data?.list || [])
      .map(r => r.data || r).map(x => x.id).filter(Boolean);
    console.log('[sync] 最近播放：', recent.length, '首');
    const allTime = ((await get('/user/record', { type: 0 })).allData || []).map(r => r.song?.id).filter(Boolean);
    console.log('[sync] 总听歌排行：', allTime.length, '首');

    const ids = [...new Set([...liked, ...recent, ...allTime].map(String))];
    console.log('[sync] 去重后共', ids.length, '首，开始拉取详情…');
    const songs = await details(ids);

    let inserted = 0;
    const tx = db.transaction((rows) => {
      for (const s of rows) {
        const r = toRow(s);
        if (!r) continue;
        upsert.run(r.id, r.name, r.artist, r.album, r.albumId, r.duration);
        inserted++;
      }
    });
    tx(songs);
    const total = db.prepare('SELECT COUNT(*) AS c FROM library').get().c;
    console.log(`\n[sync] 完成：写入/更新 ${inserted} 首，本地曲库共 ${total} 首`);
  } catch (e) {
    console.error('[sync] 失败：', e.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
