const Database = require('better-sqlite3');

const db = new Database(require('./paths').database);

db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS plays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id TEXT,
    song_name TEXT,
    artist TEXT,
    played_at INTEGER DEFAULT (unixepoch()),
    source TEXT DEFAULT 'ncm'
  );
  CREATE INDEX IF NOT EXISTS plays_by_time ON plays(played_at);
  CREATE TABLE IF NOT EXISTS prefs (
    key TEXT PRIMARY KEY,
    value TEXT
  );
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

// Link an on-air note to one broadcast, not a song ID (replays get their own note).
if (!db.pragma('table_info(messages)').some(c=>c.name==='intro_play_id')) {
  db.exec('ALTER TABLE messages ADD COLUMN intro_play_id INTEGER');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_intro_per_play ON messages(intro_play_id) WHERE intro_play_id IS NOT NULL');
if (!db.pragma('table_info(messages)').some(c=>c.name==='japanese')) {
  db.exec('ALTER TABLE messages ADD COLUMN japanese TEXT');
}
function voiceLines(messageId) {
  const row = db.prepare("SELECT japanese FROM messages WHERE id=? AND role='assistant'").get(messageId);
  return row?.japanese ? JSON.parse(row.japanese) : [];
}
function addIntro(playId, content, lines = []) {
  db.prepare(`INSERT OR IGNORE INTO messages(role,content,intro_play_id,japanese) VALUES ('assistant',?,?,?)`).run(content,playId,JSON.stringify(lines));
  return db.prepare(`SELECT role,content,created_at,intro_play_id, song_name,messages.id FROM messages
    JOIN plays ON plays.id=messages.intro_play_id WHERE intro_play_id=?`).get(playId);
}

// 消息历史（最近 20 条）
function getMessages(limit = 20) {
  return db.prepare(`SELECT role, content, created_at, intro_play_id, song_name,messages.id FROM messages
    LEFT JOIN plays ON plays.id=messages.intro_play_id ORDER BY messages.id DESC LIMIT ?`).all(limit).reverse();
}
function addMessage(role, content, at = Math.floor(Date.now()/1000), lines = []) {
  return db.prepare('INSERT INTO messages (role, content, created_at, japanese) VALUES (?, ?, ?, ?)')
    .run(role, content, at, lines.length ? JSON.stringify(lines) : null).lastInsertRowid;
}

// Keep past rows intact. Only new broadcasts have exact segment boundaries.
const playColumns = db.pragma('table_info(plays)').map(c=>c.name);
if (!playColumns.includes('ended_at')) db.exec('ALTER TABLE plays ADD COLUMN ended_at INTEGER');
if (!playColumns.includes('length_sec')) db.exec('ALTER TABLE plays ADD COLUMN length_sec REAL');
function addPlay(song) {
  return db.prepare('INSERT INTO plays (song_id, song_name, artist, length_sec) VALUES (?, ?, ?, ?)')
    .run(song.id, song.name, song.artist, song.duration || null).lastInsertRowid;
}
function endPlay(id) {
  if (id) db.prepare('UPDATE plays SET ended_at = unixepoch() WHERE id=?').run(id);
}
// Calendar days follow the station host's time zone. Range boundaries handle DST.
function playsOn(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [y,m,d] = day.split('-').map(Number);
  const start = new Date(y,m-1,d);
  if (start.getFullYear() !== y || start.getMonth() !== m-1 || start.getDate() !== d) return null;
  const end = new Date(y,m-1,d+1);
  return db.prepare(`SELECT plays.id,plays.song_id,plays.song_name,plays.artist,plays.played_at,plays.ended_at,
    strftime('%H:%M:%S',played_at,'unixepoch','localtime') AS time,library.album,COALESCE(plays.length_sec,library.duration) AS duration
    FROM plays LEFT JOIN library USING (song_id) WHERE played_at < ? AND
    (played_at >= ? OR ended_at > ? OR (ended_at IS NULL AND played_at+length_sec > ?))
    ORDER BY played_at,plays.id`).all(end.getTime()/1000,...Array(3).fill(start.getTime()/1000));
}
function libraryItem(id) {
  return db.prepare('SELECT song_id as id,song_name as name,artist,album,duration FROM library WHERE song_id=?').get(String(id));
}
function getRecentPlays(limit = 20) {
  return db.prepare('SELECT * FROM plays ORDER BY played_at DESC, id DESC LIMIT ?').all(limit);
}

// 偏好 key-value
function getPref(key) {
  const row = db.prepare('SELECT value FROM prefs WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : null;
}
function setPref(key, value) {
  db.prepare('INSERT OR REPLACE INTO prefs (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

// 当前播放状态（内存中，同时持久化到 prefs，重启后仍可恢复）
let _nowPlaying = null;
try { _nowPlaying = getPref('now_playing') || null; } catch { _nowPlaying = null; }
if (_nowPlaying) _nowPlaying = { ..._nowPlaying, playing: false };

function setNowPlaying(song) {
  _nowPlaying = song;
  try { setPref('now_playing', { ...song, at: Date.now(), playing: true }); } catch {}
}
function getNowPlaying() { return _nowPlaying; }

// ====== 本地曲库 ======

function searchLibrary(keyword = '', limit = 50, offset = 0) {
  if (keyword) {
    const like = `%${keyword}%`;
    const songs = db.prepare(
      'SELECT * FROM library WHERE song_name LIKE ? OR artist LIKE ? OR album LIKE ? ORDER BY song_name LIMIT ? OFFSET ?'
    ).all(like, like, like, limit, offset);
    const total = db.prepare(
      'SELECT COUNT(*) as c FROM library WHERE song_name LIKE ? OR artist LIKE ? OR album LIKE ?'
    ).get(like, like, like);
    return { songs, total: total.c };
  }
  const songs = db.prepare('SELECT * FROM library ORDER BY artist, song_name LIMIT ? OFFSET ?').all(limit, offset);
  const total = db.prepare('SELECT COUNT(*) as c FROM library').get();
  return { songs, total: total.c };
}

function getRandomFromLibrary(count = 10, excludeIds = []) {
  const placeholders = excludeIds.map(() => '?').join(',');
  let query = 'SELECT * FROM library';
  if (excludeIds.length > 0) {
    query += ` WHERE song_id NOT IN (${placeholders})`;
  }
  query += ' ORDER BY RANDOM() LIMIT ?';
  return db.prepare(query).all(...excludeIds.map(String), count);
}

// Include the entire local history, not just the rows displayed in the log.
function knownSongIds() {
  return new Set(db.prepare('SELECT song_id FROM plays UNION SELECT song_id FROM library')
    .pluck().all().map(String));
}

function getLibraryStats() {
  const total = db.prepare('SELECT COUNT(*) as c FROM library').get().c;
  const artists = db.prepare('SELECT COUNT(DISTINCT artist) as c FROM library').get().c;
  const albums = db.prepare("SELECT COUNT(DISTINCT album) as c FROM library WHERE album != ''").get().c;
  const plays = db.prepare('SELECT COUNT(*) as c FROM plays').get().c;
  const topArtists = db.prepare(
    'SELECT artist, COUNT(*) as cnt FROM library GROUP BY artist ORDER BY cnt DESC LIMIT 30'
  ).all();
  const topAlbums = db.prepare(
    "SELECT album, artist, COUNT(*) as cnt FROM library WHERE album != '' GROUP BY album ORDER BY cnt DESC LIMIT 20"
  ).all();
  return { total, artists, albums, plays, topArtists, topAlbums };
}

module.exports = {
  getMessages, addMessage, addIntro, voiceLines, addPlay, endPlay, getRecentPlays, playsOn, libraryItem,
  getPref, setPref, setNowPlaying, getNowPlaying,
  searchLibrary, getRandomFromLibrary, getLibraryStats, knownSongIds,
};
