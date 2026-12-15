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
  state: null,           // /api/radio/now
  queued: [],            // 即将播放
  history: [],           // 刚播过
  covers: new Map(),
  coverPending: new Set(),
  volume: clamp(ls.get('vol', 0.62), 0, 1),
  qtab: 'queue',
  qfilter: '',
  tab: ls.get('tab', 'queue'),
  messages: [],
  lyric: [],
  lyricAt: -1,
  lyricFor: '',
  lib: { offset: 0, query: '', total: 0, songs: [], loading: false, on: false },
  stats: null,
  settings: null,
  drawOpen: false,
  page: null,
};

const audio = new Audio();
audio.preload = 'none';
audio.volume = S.volume;

/* ================= 流连接 ================= */
let streamRetry = null;

function connectStream() {
  if (S.connected) return;
  S.connected = true;
  audio.src = '/api/radio/stream?t=' + Date.now();
  audio.play().catch(() => { /* 浏览器策略：下次点击再试 */ });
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
    if (url) { img.src = url; img.style.display = ''; } else { img.removeAttribute('src'); img.style.display = 'none'; }
  }
  if (box) box.classList.toggle('no-art', !url);
  if (fb) fb.style.display = url ? 'none' : '';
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
  if (hurl) halo.src = hurl; else halo.removeAttribute('src');

  document.title = track ? `${track.name} · ${track.artist} — Tender Night Radio` : 'Tender Night Radio · 私人电台';

  // 进度（服务端给出 position / duration）
  const pos = Number(st.position) || 0;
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
  updateMediaSession(track);
  renderQueue();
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
  const total = (S.queued.length || 0) + 1;
  const el = $('#order');
  if (!S.connected) {
    el.innerHTML = '未连接 · 按中间的按钮收听直播';
    return;
  }
  if (st.status === 'talk') { el.innerHTML = '<b>DJ</b> 正在说话 · 之后进入下一首'; return; }
  const idx = 1;
  el.innerHTML = `顺序播出 · <b>${idx}</b> / ${total || 1} · 服务端自主播放`;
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
  const source = isHist ? S.history : [ ...(st.track ? [st.track] : []), ...S.queue ];
  const q = S.qfilter.trim().toLowerCase();
  const rows = source
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => !q || `${item.name} ${item.artist}`.toLowerCase().includes(q));

  // 用 queue 里的顺序编号（第一首是当前在播）
  list.innerHTML = rows.length
    ? rows.map(({ item, i }) => rowHtml(item, i, {
        selected: !isHist && i === 0,
        num: isHist ? null : i + 1,
      })).join('')
    : `<li class="q-empty">${isHist ? '还没有播出记录' : '队列是空的，等一下会让 DJ 补歌'}</li>`;

  $('#qCount').textContent = (st.queue ? st.queue.length : 0) + (st.track ? 1 : 0);
  $('#hCount').textContent = S.history.length;
  setOrder();
  ensureCovers(list);
}

function ensureCovers(root) {
  const ids = [...new Set($$('img[src=""], .q-thumb', root || document)
    .map(el => el.closest('[data-qid]')?.dataset.qid)
    .filter(Boolean))]
    .filter(id => id && !S.covers.has(id) && !S.coverPending.has(id)).slice(0, 60);
  if (!ids.length) return;
  ids.forEach(id => S.coverPending.add(id));
  api(`/api/covers?ids=${encodeURIComponent(ids.join(','))}`)
    .then(data => {
      for (const [id, meta] of Object.entries(data || {})) if (meta) S.covers.set(String(id), meta);
    })
    .catch(() => {})
    .finally(() => {
      ids.forEach(id => S.coverPending.delete(id));
      renderQueue(); renderNow();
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

let lyricLoadingFor = '';
function renderLyricsFor(track) {
  if (!track) { S.lyric = []; renderLyrics(); return; }
  if (lyricLoadingFor === track.id) return;
  lyricLoadingFor = track.id;
  S.lyric = [];
  S.lyricAt = -1;
  renderLyrics('正在载入歌词…');
  api(`/api/lyrics/${encodeURIComponent(track.id)}`)
    .then(d => {
      if (track.id !== lyricLoadingFor) return;
      S.lyric = parseLrc(d.lyric);
      renderLyrics();
    })
    .catch(() => { if (track.id === lyricLoadingFor) renderLyrics('歌词加载失败'); });
}

function renderLyrics(emptyText) {
  const pane = $('#lyricsLines');
  if (!pane) return;
  if (!S.lyric.length) {
    pane.innerHTML = `<div class="lyrics-empty"><svg class="ic"><use href="#i-mic"/></svg><span>${esc(emptyText || '这首歌没有歌词')}</span></div>`;
    return;
  }
  pane.innerHTML = S.lyric.map((l, i) => `<button type="button" data-lt="${l.t}">${esc(l.text)}</button>`).join('');
}

function syncLyrics() {
  if (S.tab !== 'lyrics' || !S.lyric.length) return;
  const st = S.state || {};
  const t = st.status === 'playing' ? (Number(st.position) || 0) : -1;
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
  box.innerHTML = S.messages.length
    ? S.messages.map(m => `<div class="bubble ${m.role === 'user' ? 'me' : ''}">
        <small>${m.role === 'user' ? '你' : 'DJ'}</small>${esc(m.content || '')}</div>`).join('')
    : `<div class="bubble"><small>DJ</small>${esc((S.state?.say) || '电台已就绪。想听什么就说，我把它排进下一轮。')}</div>`;
  box.scrollTop = box.scrollHeight;
}

let chatBusy = false;
async function sendChat(text) {
  text = String(text || '').trim();
  if (!text || chatBusy) return;
  chatBusy = true;
  $('#askInput').value = '';
  S.messages.push({ role: 'user', content: text });
  renderDj();
  try {
    const data = await api('/api/chat', { method: 'POST', body: { message: text } });
    if (data.say) S.messages.push({ role: 'assistant', content: data.say });
    renderDj();
    if ((data.items || []).length) {
      toast(`已排入 ${data.items.length} 首`);
      refreshState();
    }
  } catch (e) {
    S.messages.push({ role: 'assistant', content: `我没听清：${e.message}` });
    renderDj();
  } finally {
    chatBusy = false;
  }
}

/* ================= 时间 / 状态轮询 ================= */
let pollTimer = null;
async function refreshState() {
  try {
    const st = await api('/api/radio/now');
    S.state = st;
    S.queued = st.queue || [];
    renderNow();
    renderDjOnce();
  } catch { /* 服务端暂时不可达 */ }
}

let djSeeded = false;
function renderDjOnce() {
  if (djSeeded) return;
  djSeeded = true;
  renderDj();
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
  S.tab = tab;
  ls.set('tab', tab);
  $$('.tabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
  $('#paneQueue').hidden = tab !== 'queue';
  $('#paneLyrics').hidden = tab !== 'lyrics';
  $('#paneDj').hidden = tab !== 'dj';
  if (tab === 'lyrics') syncLyrics();
  const ic = $('#viewToggleIcon use');
  if (ic) ic.setAttribute('href', tab === 'queue' ? '#i-mic' : tab === 'lyrics' ? '#i-sparkles' : '#i-list-music');
}

function openPage(page) {
  S.page = page;
  for (const p of ['Library', 'Log', 'Settings']) {
    $(`#page${p}`).hidden = page !== p.toLowerCase();
  }
  $('#stage').style.display = page ? 'none' : '';
  if (page === 'library' && !S.lib.on) { S.lib.on = true; loadLibrary(true); }
  if (page === 'log') loadLog();
  if (page === 'settings') loadSettings();
  closeDrawer();
}

function closeDrawer() { S.drawOpen = false; $('#drawer').hidden = true; }

/* ================= 曲库 ================= */
async function loadLibrary(reset) {
  if (S.lib.loading) return;
  S.lib.loading = true;
  if (reset) { S.lib.offset = 0; S.lib.songs = []; S.lib.total = 0; }
  try {
    const q = S.lib.query;
    const data = await api(`/api/library?limit=40&offset=${S.lib.offset}${q ? `&keyword=${encodeURIComponent(q)}` : ''}`);
    const seen = new Set(S.lib.songs.map(s => s.id));
    for (const r of (data.songs || [])) {
      const id = String(r.song_id);
      if (seen.has(id)) continue;
      S.lib.songs.push({ id, name: r.song_name, artist: r.artist, album: r.album || '', duration: r.duration || 0, cover: '' });
    }
    S.lib.total = data.total || S.lib.songs.length;
    S.lib.offset += (data.songs || []).length;
    renderLibrary();
  } catch (e) {
    toast(`曲库读取失败：${e.message}`);
  } finally {
    S.lib.loading = false;
  }
}

function renderLibrary() {
  const list = $('#libList');
  if (!list) return;
  list.innerHTML = S.lib.songs.map((s, i) => rowHtml(s, i, { num: i + 1 })).join('');
  $('#libEmpty').hidden = S.lib.songs.length > 0;
  $('#libMeta').textContent = `已加载 ${S.lib.songs.length} / ${S.lib.total}`;
  $('#libMore').style.display = S.lib.songs.length >= S.lib.total ? 'none' : '';
  ensureCovers(list);
}

/* ================= 记录 ================= */
async function loadLog() {
  try {
    const [hist, msgs] = await Promise.all([
      api('/api/history?limit=80').catch(() => []),
      api('/api/messages?limit=60').catch(() => []),
    ]);
    $('#logList').innerHTML = (hist || []).map(r => rowHtml({
      id: String(r.song_id), name: r.song_name, artist: r.artist,
    })).join('') || `<li class="q-empty">还没有播出记录</li>`;
    $('#chatLog').innerHTML = (msgs || []).map(m => `<div class="bubble ${m.role === 'user' ? 'me' : ''}">
      <small>${m.role === 'user' ? '你' : 'DJ'}</small>${esc(m.content || '')}</div>`).join('')
      || '<div class="q-empty">还没有说过话</div>';
    ensureCovers($('#logList'));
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
    set('#setTtsKey', '');
    set('#setFillMin', saved.autoFillMin || eff.autoFillMin || 4);
    set('#setSpeak', S.speak);
    set('#setAuto', S.auto);
    set('#setVol', Math.round(S.volume * 100));
    $('#setVolVal').textContent = Math.round(S.volume * 100);
    if (S.stats) {
      $('#setLib').textContent = Number(S.stats.total || 0).toLocaleString('en-US');
      $('#setPlays').textContent = Number(S.stats.plays || 0).toLocaleString('en-US');
    }
    const link = $('#loginLink');
    if (link) link.href = `${location.protocol}//${location.hostname}:3001/qr-login`;
  } catch (e) { toast(`设置读取失败：${e.message}`); }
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
  };
  // 只把有输入的 key 覆盖进去（留空 = 不改 / 用 .env）
  const ck = $('#setChatKey')?.value?.trim();
  const tk = $('#setTtsKey')?.value?.trim();
  if (ck) patch.chatApiKey = ck;
  if (tk) patch.ttsApiKey = tk;

  try {
    const data = await api('/api/settings', { method: 'POST', body: patch });
    S.settings = data;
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
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), ms);
}

/* ================= 事件绑定 ================= */
function bind() {
  // 连接 / 断开直播
  $('#play').addEventListener('click', () => { S.speakReady = true; toggleStream(); });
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
    try { await api('/api/recommend', { method: 'POST', body: {} }); toast('已让 DJ 补了一批'); refreshState(); }
    catch (e) { toast(`补歌失败：${e.message}`); }
  });
  $('#autoSwitch').addEventListener('change', (e) => {
    S.auto = e.target.checked;
    ls.set('auto', S.auto);
    const sp = $('#setAuto'); if (sp) sp.checked = S.auto;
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
    try { await api('/api/recommend', { method: 'POST', body: {} }); refreshState(); }
    catch (e) { toast(`失败：${e.message}`); }
  });

  // 抽屉导航
  $$('[data-drawer]').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    openPage(a.getAttribute('href').replace('#/', ''));
  }));
  $$('[data-back]').forEach(b => b.addEventListener('click', () => openPage(null)));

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
    if (item) sendChat(`想听 ${item.name} - ${item.artist}`);
  });

  // 记录
  $('#logRefresh').addEventListener('click', loadLog);

  // 设置
  $('#setSave').addEventListener('click', saveSettings);
  $('#setReset').addEventListener('click', resetSettings);
  $('#setRefresh').addEventListener('click', async () => {
    await Promise.all([loadStats(), loadHistory()]);
    toast('数据已刷新');
  });
  $('#setSpeak').addEventListener('change', (e) => { S.speak = e.target.checked; ls.set('speak', S.speak); });
  $('#setAuto').addEventListener('change', (e) => { S.auto = e.target.checked; ls.set('auto', S.auto); const a = $('#autoSwitch'); if (a) a.checked = S.auto; });
  $('#setVol').addEventListener('input', (e) => setVol(Number(e.target.value) / 100));

  // 歌词点按（仅提示，不能跳转播放位置）
  $('#lyricsLines').addEventListener('click', (e) => {
    if (e.target.closest('button')) toast('直播流不能跳转播放位置');
  });

  // 键盘
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input,textarea,select')) return;
    if (e.code === 'Space') { e.preventDefault(); S.speakReady = true; toggleStream(); }
    else if (e.key === '1') setTab('queue');
    else if (e.key === '2') setTab('lyrics');
    else if (e.key === '3') setTab('dj');
    else if (e.key === 'Escape') {
      if (S.drawOpen) closeDrawer();
      else if (S.page) openPage(null);
    }
  });

  // 音频事件
  audio.addEventListener('error', () => {
    if (!S.connected) return;
    clearTimeout(streamRetry);
    streamRetry = setTimeout(() => {
      if (!S.connected) return;
      audio.src = '/api/radio/stream?t=' + Date.now();
      audio.play().catch(() => {});
    }, 1500);
  });
  audio.addEventListener('playing', renderConnection);
  audio.addEventListener('pause', () => { if (S.connected) renderConnection(); });
}

/* ================= 启动 ================= */
async function boot() {
  S.speak = ls.get('speak', true);
  S.auto = ls.get('auto', true);
  bind();
  setTab(S.tab || 'queue');
  $('#autoSwitch').checked = S.auto;

  await Promise.all([refreshState(), loadHistory(), loadStats()]);
  renderDj();

  // 每 1 秒同步服务端的进度（客户端只是"看"，不推进任何东西）
  pollTimer = setInterval(async () => {
    await refreshState();
    syncLyrics();
    if (S.state && S.state.status === 'playing') {
      const id = String(S.state.track?.id || '');
      if (id && S.history[0] && String(S.history[0].id) !== id) {
        // 换歌后刷新最近播出
        clearTimeout(window.__histT);
        window.__histT = setTimeout(loadHistory, 1200);
      }
    }
  }, 1000);

  // WebSocket：服务端推流状态
  try {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'radio' && m.data) {
        S.state = m.data;
        S.queued = m.data.queue || [];
        renderNow();
      }
    };
    ws.onclose = () => setTimeout(() => location.reload(), 30000);
  } catch {}
}

document.addEventListener('DOMContentLoaded', boot);
})();
