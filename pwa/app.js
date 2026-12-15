/* ============================================================
   TENDER NIGHT RADIO — 播放器
   电台由服务端自己播出（按时间推进），这个页面只能：
     · 连上 / 断开 那条直播流
     · 看当前在播什么、歌词、队列、DJ 对话
     · 改设置（热加载）
   ============================================================ */
(() => {
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmt = (sec) => {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

const ls = {
  get(k, d) { try { const v = localStorage.getItem('timradio.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('timradio.' + k, JSON.stringify(v)); } catch {} },
};

async function api(path, opts = {}) {
  const res = await fetch(path, {
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const S = {
  connected: false,      // 是否连着直播流
  state: null,           // /api/radio/now 快照
  stateAt: 0,            // 收到快照时的本地时间（用于插值进度）
  queued: [],            // 即将播放（st.queue 的副本）
  history: [],           // 刚播过
  covers: new Map(),
  coverPending: new Set(),
  coverMiss: new Map(),  // id -> 失败时间（60s 内不重复请求）
  volume: clamp(ls.get('vol', 0.62), 0, 1),
  qtab: 'queue',
  qfilter: '',
  tab: ls.get('tab', 'queue'),
  messages: [],
  chatBusy: false,
  lyric: [],
  lyricAt: -1,
  lyricFor: '',
  lyricLoadingFor: '',
  lyricRetryId: '',
  lyricRetryAt: 0,
  lib: { offset: 0, query: '', total: 0, songs: [], loading: false, on: false, seq: 0, loaded: false },
  log: { hist: [], msgs: [] },
  stats: null,
  settings: null,
  drawOpen: false,
  page: null,
  speak: true,
  auto: true,
  lastTrackId: '',
  mediaFor: '',
  queueSig: '',
  running: false,
};

const audio = new Audio();
audio.preload = 'none';
audio.volume = S.volume;

/* ================= 流连接 ================= */
let streamRetry = null;

function startAudio() {
  clearTimeout(streamRetry);
  audio.src = '/api/radio/stream?t=' + Date.now();
  const p = audio.play();
  if (p && p.catch) p.catch(err => {
    if (!S.connected) return;
    if (err && err.name === 'NotAllowedError') {
      // 浏览器自动播放策略：恢复成“未连接”，让用户再点一次
      S.connected = false;
      renderConnection();
      setOrder();
      toast('浏览器阻止了播放，请再点一次播放键');
    }
  });
}

function connectStream() {
  if (S.connected) return;
  S.connected = true;
  startAudio();
  renderConnection();
  setOrder();
}

function disconnectStream() {
  S.connected = false;
  clearTimeout(streamRetry);
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  renderConnection();
  setOrder();
}

function toggleStream() {
  if (S.connected) disconnectStream(); else connectStream();
}

/* ================= 渲染：当前播放 ================= */
function coverUrl(item) {
  if (!item) return '';
  return item.cover || (S.covers.get(String(item.id))?.cover) || '';
}

function paintCover(item, imgSel, fallbackSel, boxSel) {
  const url = coverUrl(item);
  const img = $(imgSel), box = boxSel ? $(boxSel) : null, fb = fallbackSel ? $(fallbackSel) : null;
  if (img) {
    if (url) { if (img.getAttribute('src') !== url) img.src = url; img.style.display = ''; }
    else { img.removeAttribute('src'); img.style.display = 'none'; }
  }
  if (box) box.classList.toggle('no-art', !url);
  if (fb) fb.style.display = url ? 'none' : '';
}

// 服务端快照 + 本地时间插值：进度条/歌词在两次轮询之间也能平滑推进
function currentPosition() {
  const st = S.state || {};
  if (st.status !== 'playing' && st.status !== 'talk') return 0;
  const base = Number(st.position) || 0;
  const dur = Number(st.duration) || 0;
  const elapsed = Math.max(0, (Date.now() - (S.stateAt || Date.now())) / 1000);
  const pos = base + elapsed;
  return dur ? Math.min(pos, dur) : pos;
}

function renderNow() {
  const st = S.state || {};
  const track = st.track || null;
  const isTalk = st.status === 'talk';
  const title = isTalk ? (st.text || 'DJ 播报').slice(0, 40) + (String(st.text || '').length > 40 ? '…' : '')
    : (track?.name || '等待调频');
  const artist = isTalk ? 'DJ · AI DJ' : (track ? [track.artist, track.album].filter(Boolean).join(' · ') : '服务端正在准备下一首');

  $('#title').textContent = title;
  $('#artist').textContent = artist;
  $('#context').textContent = isTalk ? 'DJ TALK' : (track ? `正在播放 · ${track.artist || '—'}` : 'TENDER NIGHT RADIO');
  $('#infoBars').hidden = !(S.connected && (st.status === 'playing' || isTalk));

  paintCover(isTalk ? null : track, '#cover', '#coverFallback', '#coverBtn');
  const halo = $('#haloArt');
  const hurl = isTalk ? '' : coverUrl(track);
  if (hurl) { if (halo.getAttribute('src') !== hurl) halo.src = hurl; } else halo.removeAttribute('src');

  document.title = track ? `${track.name} · ${track.artist} — Tender Night Radio` : 'Tender Night Radio · 私人电台';

  // 进度（服务端给出 position / duration，本地插值）
  const pos = currentPosition();
  const dur = Number(st.duration) || 0;
  const ratio = dur ? clamp(pos / dur, 0, 1) : 0;
  const seek = $('#seek');
  if (seek) {
    seek.value = String(pos);
    seek.max = String(dur || 1);
    seek.disabled = true;              // 不能拖动：电台是直播流
    seek.style.setProperty('--music-progress', `${ratio * 100}%`);
  }
  $('#cur').textContent = fmt(pos);
  $('#dur').textContent = dur ? fmt(dur) : '–:––';
  $('#playRing').style.setProperty('--music-progress', `${ratio * 100}%`);

  $('#stage').dataset.playing = String(S.connected && st.status === 'playing');
  renderConnection();
  renderLyricsFor(track);
  if (track && String(track.id) !== S.mediaFor) { S.mediaFor = String(track.id); updateMediaSession(track); }
  renderQueue();
  // 当前曲目 / 队列歌曲缺封面时补拉
  ensureCovers([ ...(track ? [track] : []), ...S.queued ], () => renderNow());
}

function renderConnection() {
  const btn = $('#play');
  const icon = $('#playIcon use');
  const label = S.connected ? '断开直播' : '连接直播';
  if (icon) icon.setAttribute('href', S.connected ? '#i-pause' : '#i-play');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.classList.toggle('loading', false);
}

function setOrder() {
  const st = S.state || {};
  const el = $('#order');
  if (!el) return;
  if (!S.connected) { el.innerHTML = '未连接 · 按中间的按钮收听直播'; return; }
  if (!st.status || st.status === 'idle') { el.innerHTML = '直播准备中 · 稍等片刻'; return; }
  if (st.status === 'talk') { el.innerHTML = '<b>DJ</b> 正在说话 · 之后进入下一首'; return; }
  const total = (S.queued.length || 0) + 1;
  el.innerHTML = `顺序播出 · <b>1</b> / ${total} · 服务端自主播放`;
}

/* ================= 队列 / 最近播出 ================= */
function rowHtml(item, i, { selected = false, num = null } = {}) {
  const url = coverUrl(item);
  return `<li ${selected ? 'data-selected="true"' : ''}>
    <button type="button" class="q-row" ${selected ? 'aria-current="true"' : ''} data-qid="${esc(item.id || '')}" title="${esc(item.name || '')}">
      <span class="q-num">${num != null ? String(num).padStart(2, '0') : (selected ? '<span class="bars"><i></i><i></i><i></i><i></i></span>' : '')}</span>
      <span class="q-thumb">${url ? `<img src="${esc(url)}" alt="" loading="lazy">` : '<svg class="ic"><use href="#i-disc"/></svg>'}</span>
      <span class="q-copy"><strong>${esc(item.name || '—')}</strong><small>${esc(item.artist || '—')}</small></span>
    </button>
  </li>`;
}

function renderQueue() {
  const st = S.state || {};
  const list = $('#qList');
  if (!list) return;
  const isHist = S.qtab === 'history';
  const queue = Array.isArray(S.queued) ? S.queued : [];
  const source = isHist ? S.history : [ ...(st.track ? [st.track] : []), ...queue ];
  const q = S.qfilter.trim().toLowerCase();
  const rows = source
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => !q || `${item.name} ${item.artist}`.toLowerCase().includes(q));

  // 内容签名没变就不重写 DOM（否则每秒轮询会打断滚动与点击）
  const sig = (isHist ? 'h|' : 'q|') + q + '|' + rows.map(({ item, i }) =>
    [item.id, item.name, item.artist, coverUrl(item), i === 0 && !isHist ? 1 : 0, isHist ? '' : i + 1].join('~')
  ).join('|');
  if (sig !== S.queueSig) {
    S.queueSig = sig;
    const scrollTop = list.scrollTop;
    list.innerHTML = rows.length
      ? rows.map(({ item, i }) => rowHtml(item, i, {
          selected: !isHist && i === 0,
          num: isHist ? null : i + 1,
        })).join('')
      : `<li class="q-empty">${isHist ? '还没有播出记录' : '队列是空的，等一下会让 DJ 补歌'}</li>`;
    list.scrollTop = scrollTop;
  }

  $('#qCount').textContent = String(queue.length + (st.track ? 1 : 0));
  $('#hCount').textContent = String(S.history.length);
  setOrder();
  ensureCovers(source, () => renderQueue());
}

function ensureCovers(items, rerender) {
  const ids = [...new Set((items || [])
    .filter(it => it && it.id && !coverUrl(it) && !S.covers.has(String(it.id)) && !S.coverPending.has(String(it.id)))
    .filter(it => !(S.coverMiss.get(String(it.id)) > Date.now() - 60000))
    .map(it => String(it.id)))]
    .slice(0, 60);
  if (!ids.length) return;
  ids.forEach(id => S.coverPending.add(id));
  api(`/api/covers?ids=${encodeURIComponent(ids.join(','))}`)
    .then(data => {
      for (const [id, meta] of Object.entries(data || {})) {
        if (meta && meta.cover) S.covers.set(String(id), meta);
        else S.coverMiss.set(String(id), Date.now());
      }
      // 接口返回了但不包含的 id 也记一次失败，避免反复查询
      for (const id of ids) if (!data || !data[id]) S.coverMiss.set(id, Date.now());
    })
    .catch(() => { ids.forEach(id => S.coverMiss.set(id, Date.now())); })
    .finally(() => {
      ids.forEach(id => S.coverPending.delete(id));
      if (typeof rerender === 'function') rerender();
    });
}

/* ================= 歌词 ================= */
function parseLrc(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)/);
    if (!m) continue;
    const t = Number(m[1]) * 60 + Number(m[2]) + Number('0.' + (m[3] || 0));
    const content = (m[4] || '').trim();
    if (!content) continue;
    if (/^(作词|作曲|编曲|制作人?|出品|监制|词|曲|混音|母带|吉他|贝斯|鼓|键盘|和声|录音|发行)\s*[:：]/.test(content)) continue;
    out.push({ t, text: content });
  }
  return out.sort((a, b) => a.t - b.t);
}

function renderLyricsFor(track) {
  if (!track) { S.lyric = []; S.lyricFor = ''; S.lyricAt = -1; renderLyrics(); return; }
  const id = String(track.id);
  if (S.lyricFor === id || S.lyricLoadingFor === id) return;
  if (S.lyricRetryId === id && Date.now() < S.lyricRetryAt) return;
  S.lyricLoadingFor = id;
  S.lyric = [];
  S.lyricAt = -1;
  renderLyrics('正在载入歌词…');
  api(`/api/lyrics/${encodeURIComponent(id)}`)
    .then(d => {
      if (S.state?.track && String(S.state.track.id) !== id) return;   // 已经换歌了
      S.lyricFor = id;
      S.lyricLoadingFor = '';
      S.lyric = parseLrc(d.lyric);
      renderLyrics();
      syncLyrics();
    })
    .catch(() => {
      if (S.lyricLoadingFor !== id) return;
      S.lyricLoadingFor = '';
      S.lyricRetryId = id;
      S.lyricRetryAt = Date.now() + 30000;
      renderLyrics('歌词加载失败');
    });
}

function renderLyrics(emptyText) {
  const pane = $('#lyricsLines');
  if (!pane) return;
  if (!S.lyric.length) {
    pane.innerHTML = `<div class="lyrics-empty"><svg class="ic"><use href="#i-mic"/></svg><span>${esc(emptyText || '这首歌没有歌词')}</span></div>`;
    return;
  }
  pane.innerHTML = S.lyric.map((l, i) => `<button type="button" data-lt="${l.t}">${esc(l.text)}</button>`).join('');
  S.lyricAt = -1;
}

function syncLyrics() {
  if (S.tab !== 'lyrics' || !S.lyric.length) return;
  const st = S.state || {};
  const t = st.status === 'playing' ? currentPosition() : -1;
  let idx = -1;
  for (let i = 0; i < S.lyric.length; i++) if (t >= S.lyric[i].t - 0.4) idx = i;
  if (idx === S.lyricAt) return;
  S.lyricAt = idx;

  const pane = $('#lyricsLines');
  const btns = $$('button', pane);
  btns.forEach((b, i) => b.setAttribute('aria-current', i === idx ? 'true' : 'false'));
  const cur = btns[Math.max(0, idx)];
  if (cur && pane) {
    pane.scrollTo({
      top: cur.offsetTop + (cur.offsetHeight - pane.clientHeight) / 2,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
}

/* ================= DJ 对话 ================= */
function renderDj() {
  const box = $('#djLog');
  if (!box) return;
  const parts = S.messages.map(m => `<div class="bubble ${m.role === 'user' ? 'me' : ''}">
      <small>${m.role === 'user' ? '你' : 'DJ'}</small>${esc(m.content || '')}</div>`);
  if (!S.messages.length) {
    parts.push(`<div class="bubble"><small>DJ</small>${esc((S.state?.say) || '电台已就绪。想听什么就说，我把它排进下一轮。')}</div>`);
  }
  if (S.chatBusy) parts.push(`<div class="bubble typing"><small>DJ</small>正在想…</div>`);
  box.innerHTML = parts.join('');
  box.scrollTop = box.scrollHeight;
}

async function sendChat(text) {
  text = String(text || '').trim();
  if (!text || S.chatBusy) return;
  S.chatBusy = true;
  const input = $('#askInput');
  if (input) input.value = '';
  S.messages.push({ role: 'user', content: text });
  renderDj();
  try {
    const data = await api('/api/chat', { method: 'POST', body: { message: text } });
    const items = Array.isArray(data.items) ? data.items : [];
    if (data.say) S.messages.push({ role: 'assistant', content: data.say });
    else if (items.length) S.messages.push({ role: 'assistant', content: `已经把 ${items.length} 首排进下一轮了。` });
    if (items.length) toast(`已排入 ${items.length} 首`);
    await refreshState();
  } catch (e) {
    S.messages.push({ role: 'assistant', content: `我没听清：${e.message}` });
  } finally {
    S.chatBusy = false;
    renderDj();
  }
}

async function loadMessages() {
  try {
    const rows = await api('/api/messages?limit=40');
    if (Array.isArray(rows) && rows.length) {
      S.messages = rows.map(r => ({ role: r.role, content: r.content }));
    }
  } catch {}
}

/* ================= 时间 / 状态同步 ================= */
let pollBusy = false;

function applyState(st) {
  if (!st || typeof st !== 'object') return;
  const t = Number(st.serverTime) || 0;
  // 单调守卫：轮询响应与 WS 推送可能乱序到达，旧快照不允许覆盖新快照
  if (S.state && Number(S.state.serverTime) && t && t < Number(S.state.serverTime)) return;
  S.state = st;
  S.stateAt = Date.now();
  S.queued = Array.isArray(st.queue) ? st.queue : [];
  const trackId = st.status === 'playing' && st.track ? String(st.track.id) : '';
  if (trackId && trackId !== S.lastTrackId) {
    S.lastTrackId = trackId;
    scheduleHistoryReload();
  }
  renderNow();
}

let histTimer = null;
function scheduleHistoryReload() {
  clearTimeout(histTimer);
  histTimer = setTimeout(() => loadHistory(), 1200);
}

async function refreshState() {
  if (pollBusy) return;
  pollBusy = true;
  try {
    const st = await api('/api/radio/now');
    applyState(st);
  } catch { /* 服务端暂时不可达 */ }
  finally { pollBusy = false; }
}

async function loadHistory() {
  try {
    const rows = await api('/api/history?limit=60');
    S.history = (rows || []).map(r => ({
      id: String(r.song_id), name: r.song_name, artist: r.artist, album: '', duration: 0,
      cover: '',
    }));
    renderQueue();
  } catch {}
}

/* ================= 视图切换 ================= */
function setTab(tab) {
  if (tab !== 'queue' && tab !== 'lyrics' && tab !== 'dj') tab = 'queue';
  S.tab = tab;
  ls.set('tab', tab);
  $$('.tabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
  const show = { queue: 'paneQueue', lyrics: 'paneLyrics', dj: 'paneDj' };
  for (const [key, id] of Object.entries(show)) { const el = $('#' + id); if (el) el.hidden = key !== tab; }
  if (tab === 'lyrics') {
    const tr = S.state?.track;
    if (tr) renderLyricsFor(tr);
    syncLyrics();
  }
  if (tab === 'dj') renderDj();
  const ic = $('#viewToggleIcon use');
  if (ic) ic.setAttribute('href', tab === 'queue' ? '#i-mic' : tab === 'lyrics' ? '#i-sparkles' : '#i-list-music');
}

function openPage(page, fromHash = false) {
  if (page && !['library', 'log', 'settings'].includes(page)) page = null;
  page = page || null;
  S.page = page;
  for (const p of ['Library', 'Log', 'Settings']) {
    const el = $(`#page${p}`);
    if (el) el.hidden = page !== p.toLowerCase();
  }
  $('#stage').style.display = page ? 'none' : '';
  if (!fromHash) {
    const h = page ? '#/' + page : '#/';
    if (location.hash !== h) { try { history.replaceState(null, '', h); } catch { location.hash = h; } }
  }
  if (page === 'library') { if (!S.lib.on) { S.lib.on = true; loadLibrary(true); } }
  if (page === 'log') loadLog();
  if (page === 'settings') loadSettings();
  closeDrawer();
}

function closeDrawer() { S.drawOpen = false; const el = $('#drawer'); if (el) el.hidden = true; }

/* ================= 曲库 ================= */
async function loadLibrary(reset) {
  if (reset) { S.lib.offset = 0; S.lib.songs = []; S.lib.total = 0; S.lib.loaded = false; }
  else if (S.lib.loading) return;
  const seq = ++S.lib.seq;           // 新请求总是覆盖旧请求（搜索时不会被慢请求卡住）
  S.lib.loading = true;
  if (reset) renderLibrary(true);
  try {
    const q = S.lib.query;
    const data = await api(`/api/library?limit=40&offset=${S.lib.offset}${q ? `&keyword=${encodeURIComponent(q)}` : ''}`);
    if (seq !== S.lib.seq) return;
    const seen = new Set(S.lib.songs.map(s => String(s.id)));
    for (const r of (data.songs || [])) {
      const id = String(r.song_id);
      if (seen.has(id)) continue;
      seen.add(id);
      S.lib.songs.push({ id, name: r.song_name, artist: r.artist, album: r.album || '', duration: r.duration || 0, cover: '' });
    }
    S.lib.total = Number(data.total) || S.lib.songs.length;
    S.lib.offset += (data.songs || []).length;
    S.lib.loaded = true;
    renderLibrary();
  } catch (e) {
    if (seq === S.lib.seq) toast(`曲库读取失败：${e.message}`);
  } finally {
    if (seq === S.lib.seq) S.lib.loading = false;
    if (reset) renderLibrary();
  }
}

function renderLibrary(loading = false) {
  const list = $('#libList');
  if (!list) return;
  list.innerHTML = S.lib.songs.map((s, i) => rowHtml(s, i, { num: i + 1 })).join('');
  $('#libEmpty').hidden = !(S.lib.loaded && !S.lib.songs.length && !S.lib.loading);
  $('#libEmpty').textContent = loading ? '正在载入…' : '没有找到，换个关键词试试。';
  $('#libMeta').textContent = S.lib.loading
    ? '加载中…'
    : `已加载 ${S.lib.songs.length} / ${S.lib.total}`;
  $('#libMore').style.display = S.lib.songs.length >= S.lib.total ? 'none' : '';
  ensureCovers(S.lib.songs, () => renderLibrary());
}

/* ================= 记录 ================= */
function renderLog() {
  const list = $('#logList');
  const chat = $('#chatLog');
  if (!list || !chat) return;
  list.innerHTML = (S.log.hist || []).map(r => rowHtml({
    id: String(r.song_id), name: r.song_name, artist: r.artist,
  }, 0)).join('') || `<li class="q-empty">还没有播出记录</li>`;
  chat.innerHTML = (S.log.msgs || []).map(m => `<div class="bubble ${m.role === 'user' ? 'me' : ''}">
    <small>${m.role === 'user' ? '你' : 'DJ'}</small>${esc(m.content || '')}</div>`).join('')
    || '<div class="q-empty">还没有说过话</div>';
  ensureCovers((S.log.hist || []).map(r => ({ id: String(r.song_id) })), () => renderLog());
}

async function loadLog() {
  try {
    const [hist, msgs] = await Promise.all([
      api('/api/history?limit=80').catch(() => []),
      api('/api/messages?limit=60').catch(() => []),
    ]);
    S.log.hist = Array.isArray(hist) ? hist : [];
    S.log.msgs = Array.isArray(msgs) ? msgs : [];
    renderLog();
  } catch (e) { toast(`记录读取失败：${e.message}`); }
}

/* ================= 设置（热加载） ================= */
const QUALITY = [
  ['jymaster', '超清母带（无损）'],
  ['hires', 'Hi-Res（无损）'],
  ['lossless', '无损 FLAC'],
  ['exhigh', '320K'],
  ['higher', '192K'],
  ['standard', '128K'],
];

async function loadSettings() {
  try {
    const data = await api('/api/settings');
    S.settings = data;
    const eff = data.effective || {};
    const saved = data.saved || {};
    const set = (id, v) => { const el = $(id); if (el) el.value = v ?? ''; };
    const check = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
    const qsel = $('#setQuality');
    if (qsel) {
      qsel.innerHTML = QUALITY.map(([v, label]) => `<option value="${v}">${label}</option>`).join('');
      qsel.value = saved.quality || eff.quality || 'lossless';
    }
    set('#setChatBase', saved.chatBaseUrl || eff.chatBaseUrl || '');
    set('#setChatModel', saved.chatModel || eff.chatModel || '');
    set('#setChatKey', '');
    $('#setChatKey').placeholder = eff.chatApiKey ? `当前 ${eff.chatApiKey}（留空不改）` : '留空则用 .env';
    set('#setTtsBase', saved.ttsBaseUrl || eff.ttsBaseUrl || '');
    set('#setTtsModel', saved.ttsModel || eff.ttsModel || '');
    set('#setTtsVoice', saved.ttsVoice || eff.ttsVoice || '');
    set('#setTtsFormat', saved.ttsFormat || eff.ttsFormat || 'mp3');
    set('#setTtsSpeed', saved.ttsSpeed || eff.ttsSpeed || '');
    set('#setTtsInstr', saved.ttsInstructions || eff.ttsInstructions || '');
    set('#setTtsKey', '');
    $('#setTtsKey').placeholder = eff.ttsApiKey ? `当前 ${eff.ttsApiKey}（留空不改）` : '留空则用 .env';
    set('#setFillMin', saved.autoFillMin || eff.autoFillMin || 4);
    // 开关以服务端为准（真正生效的是服务端设置，不只是本机 localStorage）
    S.speak = eff.speak !== false;
    S.auto = eff.autoFill !== false;
    check('#setSpeak', S.speak);
    check('#setAuto', S.auto);
    check('#autoSwitch', S.auto);
    const minEl = $('#autoMin');
    if (minEl) minEl.textContent = String(eff.autoFillMin || 4);
    set('#setVol', Math.round(S.volume * 100));
    $('#setVolVal').textContent = Math.round(S.volume * 100);
    if (S.stats) {
      $('#setLib').textContent = Number(S.stats.total || 0).toLocaleString('en-US');
      $('#setPlays').textContent = Number(S.stats.plays || 0).toLocaleString('en-US');
    }
    const link = $('#loginLink');
    if (link) {
      try {
        const u = new URL(eff.ncmBaseUrl || `${location.protocol}//${location.hostname}:3001`);
        if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') u.hostname = location.hostname;
        link.href = `${u.origin}/qr-login`;
      } catch { link.href = `${location.protocol}//${location.hostname}:3001/qr-login`; }
    }
  } catch (e) { toast(`设置读取失败：${e.message}`); }
}

async function saveSettingPatch(patch, okMsg) {
  const data = await api('/api/settings', { method: 'POST', body: patch });
  S.settings = data;
  if (okMsg) toast(okMsg);
  return data;
}

async function saveSettings() {
  const patch = {
    quality: $('#setQuality')?.value || '',
    chatBaseUrl: $('#setChatBase')?.value || '',
    chatModel: $('#setChatModel')?.value || '',
    ttsBaseUrl: $('#setTtsBase')?.value || '',
    ttsModel: $('#setTtsModel')?.value || '',
    ttsVoice: $('#setTtsVoice')?.value || '',
    ttsFormat: $('#setTtsFormat')?.value || '',
    ttsSpeed: $('#setTtsSpeed')?.value || '',
    ttsInstructions: $('#setTtsInstr')?.value || '',
    autoFillMin: $('#setFillMin')?.value || '',
    speak: !!$('#setSpeak')?.checked,
    autoFill: !!$('#setAuto')?.checked,
  };
  // 只把有输入的 key 覆盖进去（留空 = 不改 / 用 .env）
  const ck = $('#setChatKey')?.value?.trim();
  const tk = $('#setTtsKey')?.value?.trim();
  if (ck) patch.chatApiKey = ck;
  if (tk) patch.ttsApiKey = tk;

  try {
    await saveSettingPatch(patch);
    toast('设置已保存，立即生效');
    if (ck) $('#setChatKey').value = '';
    if (tk) $('#setTtsKey').value = '';
    loadSettings();
  } catch (e) { toast(`保存失败：${e.message}`); }
}

async function resetSettings() {
  try {
    await api('/api/settings/reset', { method: 'POST', body: {} });
    toast('已恢复 .env 配置');
    loadSettings();
  } catch (e) { toast(`重置失败：${e.message}`); }
}

/* ================= 统计 / 媒体会话 ================= */
async function loadStats() {
  try {
    S.stats = await api('/api/library/stats');
    const st = $('#libStats');
    if (st) {
      st.innerHTML = [
        [S.stats.total, '歌曲'], [S.stats.artists, '艺人'],
        [S.stats.albums, '专辑'], [S.stats.plays, '播放'],
      ].map(([v, k]) => `<div class="stat"><b>${Number(v || 0).toLocaleString('en-US')}</b><span>${k}</span></div>`).join('');
    }
    const chips = $('#artistChips');
    if (chips) {
      chips.innerHTML = (S.stats.topArtists || []).slice(0, 12)
        .map(a => `<button type="button" data-artist="${esc(a.artist)}">${esc(a.artist)}<em>${a.cnt}</em></button>`).join('');
    }
    if (S.page === 'settings') loadSettings();
  } catch {}
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator) || !track) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.name || '', artist: track.artist || '',
      album: track.album || 'Tender Night Radio',
      artwork: coverUrl(track) ? [{ src: coverUrl(track), sizes: '320x320', type: 'image/jpeg' }] : [],
    });
  } catch {}
}

/* ================= 提示 ================= */
let toastTimer;
function toast(msg, ms = 2400) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), ms);
}

/* ================= 事件绑定 ================= */
function bind() {
  // 连接 / 断开直播
  $('#play').addEventListener('click', () => toggleStream());
  $('#coverBtn').addEventListener('click', () => setTab(S.tab === 'queue' ? 'lyrics' : 'queue'));

  // 页签
  $$('.tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#viewToggle').addEventListener('click', () => {
    setTab(S.tab === 'queue' ? 'lyrics' : S.tab === 'lyrics' ? 'dj' : 'queue');
  });
  $$('.q-tabs button').forEach(b => b.addEventListener('click', () => {
    S.qtab = b.dataset.qtab;
    $$('.q-tabs button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    renderQueue();
  }));

  // 筛选
  $('#qFilter').addEventListener('input', (e) => {
    S.qfilter = e.target.value;
    $('#qFilterClear').hidden = !S.qfilter;
    renderQueue();
  });
  $('#qFilterClear').addEventListener('click', () => {
    S.qfilter = ''; $('#qFilter').value = ''; $('#qFilterClear').hidden = true; renderQueue();
  });

  // 队列里点歌 → 只是提示（不能切歌），服务端会按序播
  $('#qList').addEventListener('click', (e) => {
    const row = e.target.closest('.q-row');
    if (!row) return;
    const sel = row.closest('li')?.dataset.selected === 'true';
    if (sel) return;
    toast('电台是直播流，不能点播切歌；可以跟 DJ 说，让它排到下一轮');
  });

  // 再排一批 / 自动续播
  $('#moreBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/recommend', { method: 'POST', body: {} });
      toast((data.items || []).length ? `已让 DJ 补了 ${data.items.length} 首` : '已让 DJ 补了一批');
      refreshState();
    } catch (e) { toast(`补歌失败：${e.message}`); }
  });
  $('#autoSwitch').addEventListener('change', async (e) => {
    const v = e.target.checked;
    const prev = S.auto;
    S.auto = v;
    try {
      await saveSettingPatch({ autoFill: v }, v ? '自动续播已开启' : '自动续播已关闭');
      const sp = $('#setAuto'); if (sp) sp.checked = v;
      loadSettings();
    } catch (err) {
      S.auto = prev; e.target.checked = prev;
      toast(`保存失败：${err.message}`);
    }
  });

  // 音量
  const setVol = (v) => {
    S.volume = clamp(v, 0, 1);
    audio.volume = S.volume;
    ls.set('vol', S.volume);
    const pct = Math.round(S.volume * 100);
    $('#volVal').textContent = `${pct}%`;
    $('#volRange').value = String(S.volume);
    $('#volRange').style.setProperty('--music-progress', `${pct}%`);
    const sv = $('#setVol'); if (sv) sv.value = pct;
    const svv = $('#setVolVal'); if (svv) svv.textContent = pct;
    $('#volIcon').setAttribute('href', S.volume === 0 ? '#i-volume-x' : '#i-volume-2');
    $('#muteBtn').title = S.volume === 0 ? '取消静音' : '静音';
  };
  setVol(S.volume);
  $('#volRange').addEventListener('input', (e) => setVol(Number(e.target.value)));
  $('#muteBtn').addEventListener('click', () => {
    if (S.volume > 0) { S.lastVol = S.volume; setVol(0); } else setVol(S.lastVol || 0.62);
  });

  // 更多菜单
  $('#btnMenu').addEventListener('click', () => {
    S.drawOpen = !S.drawOpen;
    $('#drawer').hidden = !S.drawOpen;
  });
  $('#drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });
  $('#drawerTune').addEventListener('click', async () => {
    closeDrawer();
    toast('正在重新调频…');
    try {
      const data = await api('/api/recommend', { method: 'POST', body: {} });
      if ((data.items || []).length) toast(`已排入 ${data.items.length} 首`);
      refreshState();
    } catch (e) { toast(`失败：${e.message}`); }
  });

  // 抽屉导航
  $$('[data-drawer]').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    openPage(a.getAttribute('href').replace('#/', ''));
  }));
  $$('[data-back]').forEach(b => b.addEventListener('click', () => openPage(null)));

  // 浏览器前进/后退
  window.addEventListener('hashchange', () => {
    const m = location.hash.match(/^#\/(\w+)/);
    openPage(m ? m[1] : null, true);
  });

  // DJ 对话
  $('#askForm').addEventListener('submit', (e) => { e.preventDefault(); sendChat($('#askInput').value); });
  $('#moods').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mood]'); if (!b) return;
    sendChat(`我现在想听「${b.dataset.mood}」一点的感觉，给我排几首。`);
  });

  // 曲库
  let libT;
  $('#libSearch').addEventListener('input', (e) => {
    clearTimeout(libT);
    libT = setTimeout(() => { S.lib.query = e.target.value.trim(); loadLibrary(true); }, 300);
  });
  $('#libMore').addEventListener('click', () => loadLibrary(false));
  $('#artistChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-artist]'); if (!b) return;
    S.lib.query = b.dataset.artist;
    $('#libSearch').value = S.lib.query;
    loadLibrary(true);
  });
  $('#libList').addEventListener('click', (e) => {
    const row = e.target.closest('.q-row'); if (!row) return;
    const id = row.dataset.qid;
    const item = S.lib.songs.find(s => String(s.id) === String(id));
    if (item) { setTab('dj'); sendChat(`想听 ${item.name} - ${item.artist}`); }
  });

  // 记录
  $('#logRefresh').addEventListener('click', loadLog);

  // 设置
  $('#setSave').addEventListener('click', saveSettings);
  $('#setReset').addEventListener('click', resetSettings);
  $('#setRefresh').addEventListener('click', async () => {
    await Promise.all([loadStats(), loadHistory(), refreshState()]);
    toast('数据已刷新');
  });
  $('#setSpeak').addEventListener('change', async (e) => {
    const v = e.target.checked;
    const prev = S.speak;
    S.speak = v;
    try {
      await saveSettingPatch({ speak: v }, v ? 'AI 语音播报已开启' : 'AI 语音播报已关闭');
    } catch (err) {
      S.speak = prev; e.target.checked = prev;
      toast(`保存失败：${err.message}`);
    }
  });
  $('#setAuto').addEventListener('change', async (e) => {
    const v = e.target.checked;
    const prev = S.auto;
    S.auto = v;
    try {
      await saveSettingPatch({ autoFill: v }, v ? '自动续播已开启' : '自动续播已关闭');
      const a = $('#autoSwitch'); if (a) a.checked = v;
    } catch (err) {
      S.auto = prev; e.target.checked = prev;
      toast(`保存失败：${err.message}`);
    }
  });
  $('#setVol').addEventListener('input', (e) => setVol(Number(e.target.value) / 100));

  // 歌词点按（仅提示，不能跳转播放位置）
  $('#lyricsLines').addEventListener('click', (e) => {
    if (e.target.closest('button')) toast('直播流不能跳转播放位置');
  });

  // 键盘
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input,textarea,select')) return;
    if (e.code === 'Space') { e.preventDefault(); toggleStream(); }
    else if (e.key === '1') setTab('queue');
    else if (e.key === '2') setTab('lyrics');
    else if (e.key === '3') setTab('dj');
    else if (e.key === '/') { e.preventDefault(); setTab('dj'); const inp = $('#askInput'); if (inp) inp.focus(); }
    else if (e.key === 'Escape') {
      if (S.drawOpen) closeDrawer();
      else if (S.page) openPage(null);
    }
  });

  // 音频事件
  audio.addEventListener('error', () => {
    if (!S.connected) return;
    clearTimeout(streamRetry);
    streamRetry = setTimeout(() => { if (S.connected) startAudio(); }, 1500);
  });
  audio.addEventListener('ended', () => {
    // 服务端结束了这一段流（例如重启）→ 重新接上
    if (!S.connected) return;
    clearTimeout(streamRetry);
    streamRetry = setTimeout(() => { if (S.connected) startAudio(); }, 500);
  });
  audio.addEventListener('playing', renderConnection);

  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshState(); });
}

/* ================= WebSocket（服务端推流状态） ================= */
let wsRetry = 1000;
function connectWs() {
  let ws;
  try {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}`);
  } catch { setTimeout(connectWs, wsRetry); return; }
  ws.onopen = () => { wsRetry = 1000; };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (!m || !m.type) return;
    if (m.type === 'radio' && m.data) applyState(m.data);
    else if (m.type === 'queue' || m.type === 'recommend' || m.type === 'now-playing' || m.type === 'briefing' || m.type === 'suggest') refreshState();
    else if (m.type === 'vip-expired') toast('部分歌曲只拿到试听片段，登录网易云可解锁完整版');
  };
  ws.onclose = () => { ws = null; setTimeout(connectWs, wsRetry); wsRetry = Math.min(10000, wsRetry + 1000); };
  ws.onerror = () => { try { ws.close(); } catch {} };
}

/* ================= 启动 ================= */
async function boot() {
  S.speak = ls.get('speak', true);
  S.auto = ls.get('auto', true);
  bind();
  setTab(S.tab || 'queue');
  $('#autoSwitch').checked = S.auto;
  setOrder();

  await Promise.all([refreshState(), loadHistory(), loadStats(), loadMessages()]);
  renderDj();

  // 每 1 秒同步服务端的进度（客户端只是"看"，不推进任何东西）
  S.running = true;
  setInterval(async () => {
    if (!S.running) return;
    if (document.hidden) return;
    await refreshState();
    syncLyrics();
  }, 1000);

  connectWs();

  const m = location.hash.match(/^#\/(\w+)/);
  if (m && ['library', 'log', 'settings'].includes(m[1])) openPage(m[1], true);
}

document.addEventListener('DOMContentLoaded', boot);
})();
