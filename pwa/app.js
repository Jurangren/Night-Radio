/* Tender Night Radio · station, queue, lyrics, DJ and listening history */
(() => {
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
function paintRange(el) {
  const fraction = (el.valueAsNumber - Number(el.min)) / (Number(el.max) - Number(el.min));
  el.style.setProperty('--music-progress', `${clamp(fraction, 0, 1) * 100}%`);
  el.setAttribute('aria-valuetext', `${el.value}%`);
}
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
  state: null,           // /api/radio/now 快照
  stateAt: 0,            // 收到快照时的本地时间（用于插值进度）
  queued: [],            // 即将播放（st.queue 的副本）
  history: [],           // 刚播过
  covers: new Map(),
  coverPending: new Set(),
  coverMiss: new Map(),  // id -> 失败时间（60s 内不重复请求）
  volume: clamp(ls.get('vol', 0.62), 0, 1),
  ttsVolume: clamp(ls.get('ttsVol', 1), 0, 3),
  qtab: 'queue',
  qfilter: '',
  focus: '',
  messages: [],
  historyStart: 0,
  chatBusy: false,
  lyric: [],
  lyricAt: -1,
  lyricFor: '',
  lyricRequested: false,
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
};

const receiver = createReceiver({ $, api, ls, toast, volume: () => S.volume, voiceVolume: () => S.volume * S.ttsVolume });
const icon = name => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/* ================= 渲染：当前播放 ================= */
function coverUrl(item) {
  if (!item) return '';
  return item.cover || (S.covers.get(String(item.id))?.cover) || '';
}

// Keep the last decoded artwork in place until its replacement can be painted.
let coverGeneration = 0, fallbackTimer;
function revealCover(image) {
  const current = $('#cover');
  const jacket = current.parentElement;
  const animate = !motion.matches && jacket.offsetWidth && !current.hidden;
  jacket.querySelector('.cover-exit')?.remove();
  if (!animate) {
    current.replaceWith(image);
  } else {
    current.removeAttribute('id');
    current.className = 'cover-exit';
    current.after(image);
    current.onanimationend = () => current.remove();
    image.className = 'cover-enter';
    const sheen = $('.cover-sheen',jacket);
    sheen.animate([
      {transform:'translateX(-95%)',opacity:0},
      {opacity:.6,offset:.35},
      {transform:'translateX(95%)',opacity:0},
    ], {duration:980,easing:'cubic-bezier(.22,.61,.36,1)'});
  }
}
async function loadCover(url, version) {
  clearTimeout(fallbackTimer);
  const fallback = () => {
    if (version !== coverGeneration) return;
    const empty = new Image();
    empty.id='cover'; empty.alt=''; empty.hidden=true;
    revealCover(empty);
  };
  if (!url) {
    fallbackTimer = setTimeout(fallback,2400);
    return;
  }
  if ($('#cover').dataset.art === url) return;
  const image = new Image();
  image.id='cover'; image.alt=''; image.draggable=false; image.dataset.art=url;
  const large = url.replace('?param=320y320','?param=800y800');
  for (const src of new Set([large,url])) {
    image.src = src;
    try { await image.decode(); }
    catch { if (version !== coverGeneration) return; continue; }
    if (version === coverGeneration) revealCover(image);
    return;
  }
  fallback();
}
function paintCover() {
  const track = S.state?.track;
  const url = coverUrl(track);
  const media = JSON.stringify([track?.id, url]);
  if (media !== S.mediaFor) {
    S.mediaFor = media;
    loadCover(url, ++coverGeneration);
    updateMediaSession(track);
  }
}

// Decorative peaks; only the fill is time-based. This is a live, read-only timeline.
function drawTimeline() {
  const peaks = [];
  for (let i = 0; i < 96; i++) {
    const envelope = .65 + .2 * Math.sin(i*.39) + .15 * Math.sin(i*.19);
    const height = 3 + Math.abs(Math.sin(i*32.9) * Math.cos(i*1.27)) * 34 * envelope;
    peaks.push(`<rect x="${i*4}" y="${20-height/2}" width="2.45" height="${height}" rx="1.2"/>`);
  }
  $('#seek').innerHTML = `<svg viewBox="0 0 382 40" preserveAspectRatio="none" aria-hidden="true"><defs><g id="peaks">${peaks.join('')}</g><clipPath id="elapsed"><rect id="fill" width="0" height="40"/></clipPath></defs><use href="#peaks" fill="currentColor"/><use href="#peaks" fill="var(--accent)" clip-path="url(#elapsed)"/></svg>`;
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
  const artist = isTalk ? 'Tender Night Radio · DJ 播报' : (track ? track.artist || '' : '服务端正在准备下一首');
  const album = isTalk ? '' : (track?.album || '').trim();

  $('#title').textContent = title;
  $('#title').title = isTalk ? st.text : title;
  $('#artist').textContent = artist;
  $('#artist').title = artist;
  const albumName = $('#album');
  // Do not reset the listener's horizontal scroll on each station snapshot.
  if (albumName.textContent !== album) {
    albumName.textContent = album;
    albumName.scrollLeft = 0;
    $('#albumLine').title = album ? `专辑：${album}` : '';
    $('#albumLine').hidden = !album;
  }
  $('#context').textContent = isTalk ? 'DJ ON AIR' : track ? 'ON AIR' : 'STANDBY';
  paintCover();
  document.title = track ? `${track.name} · ${track.artist} — Tender Night Radio` : 'Tender Night Radio · 私人电台';

  // 进度（服务端给出 position / duration，本地插值）
  const pos = currentPosition();
  const dur = Number(st.duration) || 0;
  const ratio = dur ? clamp(pos / dur, 0, 1) : 0;
  $('#fill').setAttribute('width', String(382 * ratio));
  $('#seek').setAttribute('aria-valuenow', String(Math.round(100 * ratio)));
  $('#seek').setAttribute('aria-valuetext', `${fmt(pos)} / ${fmt(dur)}`);
  $('#cur').textContent = fmt(pos);
  $('#dur').textContent = dur ? fmt(dur) : '–:––';
  renderLyricsFor(track);
  renderQueue();
  if (dur && dur-pos <= 20 && S.queued[0]) {
    const next = S.queued[0];
    loadLines(String(next.id)).catch(() => {});
    if (coverUrl(next)) {
      const src = coverUrl(next).replace('?param=320y320','?param=800y800');
      if (preArt.getAttribute('src') !== src) preArt.src = src;
    }
  }
  // 筛选或查看历史时，当前曲目可能不在列表中。
  ensureCovers(track ? [track] : []);
}

const preArt = new Image();
const lyricsCache = new Map();
function loadLines(id) {
  const cached = lyricsCache.get(id);
  if (cached && cached.expires > Date.now()) return cached.request;
  if (lyricsCache.size >= 6) lyricsCache.delete(lyricsCache.keys().next().value);
  const entry = {expires:Infinity};
  entry.request = api(`/api/lyrics/${encodeURIComponent(id)}`).then(data => data.lines || [])
    .catch(err => { entry.expires = Date.now()+5000; throw err; });
  lyricsCache.set(id,entry);
  return entry.request;
}

/* ================= 队列 / 最近播出 ================= */
function historyItem(row) {
  return {
    id: String(row.song_id), name: row.song_name, artist: row.artist,
    duration: Number(row.length_sec) || 0, startedAt: Number(row.played_at) * 1000,
  };
}

function trackLength(item) {
  return Number(item.duration) || Number(S.covers.get(String(item.id))?.duration) || 0;
}

function scheduledQueue(st, queue) {
  if (!st.track) return queue;
  const current = {...st.track, startedAt:st.startedAt, duration:st.duration || st.track.duration};
  const rows = [current];
  // Use the station clock, not the receiver's connection time. Match the radio's
  // four-minute fallback until the song metadata supplies a better duration.
  let next = Number(st.startedAt) || NaN;
  for (const song of queue) {
    next += Math.round((trackLength(rows.at(-1)) || 240) * 1000);
    rows.push({...song, estimatedAt:next});
  }
  return rows;
}

function playTime(ms, estimated = false) {
  if (!ms || !Number.isFinite(ms)) return '';
  const date = new Date(ms), now = new Date();
  const clock = date.toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const prefix = date.toDateString() === now.toDateString() ? '' : date.toLocaleDateString('zh-CN',{
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',month:'2-digit',day:'2-digit',
  }) + ' ';
  const label = estimated ? '预计开始播放' : '开始播放';
  const full = `${label} · ${date.toLocaleString('zh-CN',{hour12:false})}`;
  return `<time class="q-start" datetime="${date.toISOString()}" title="${full}" aria-label="${full}">${estimated ? '约 ' : icon('clock')}${prefix}${clock}</time>`;
}

function rowHtml(item, i, { selected = false, num = null, editable = false } = {}) {
  const url = coverUrl(item);
  const hint = selected ? '正在播出' : '设为下一首';
  const length = trackLength(item);
  const start = editable && !selected
    ? playTime(item.estimatedAt, true) || '<span class="q-start">待开播</span>'
    : playTime(item.startedAt);
  return `<li ${selected ? 'data-selected="true"' : ''}>
    <button type="button" class="q-row" ${selected ? 'aria-current="true"' : ''} data-qid="${esc(item.id || '')}" title="${hint} · ${esc(item.name || '')}">
      <span class="q-num">${selected ? '<span class="bars"><i></i><i></i><i></i><i></i></span>' : String(num ?? i+1).padStart(2,'0')}</span>
      <span class="q-thumb">${url ? `<img src="${esc(url)}" alt="" loading="lazy">` : '<svg class="ic"><use href="#i-disc"/></svg>'}</span>
      <span class="q-copy"><strong>${esc(item.name || '—')}</strong><small>${item.discovery ? '<span class="discovery">新发现</span>' : ''}${esc(item.artist || '—')}</small></span>
      <span class="q-timing"><span class="q-duration" title="歌曲时长">${length ? fmt(length) : '–:––'}</span>${start}</span>
    </button>
    ${editable && !selected ? `<button class="jump" data-now="${esc(item.id)}" title="立即切到这首" aria-label="立即切到 ${esc(item.name)}">${icon('skip')}</button>` : ''}
  </li>`;
}

function renderQueue() {
  const st = S.state || {};
  const list = $('#qList');
  if (!list) return;
  const isHist = S.qtab === 'history';
  const queue = Array.isArray(S.queued) ? S.queued : [];
  // Schedule before filtering: hidden tracks still occupy airtime.
  const source = isHist ? S.history : scheduledQueue(st, queue);
  $('#nextTrack').disabled = $('#skip').disabled = !queue.length || changingQueue;
  const hint = st.preloaded === queue[0]?.id && queue.length ? '下一首已就绪' : '点选歌曲，设为下一首';
  if ($('#queueHint').textContent !== hint) $('#queueHint').textContent = hint;
  const q = S.qfilter.trim().toLowerCase();
  const rows = source
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => !q || `${item.name} ${item.artist}`.toLowerCase().includes(q));

  // 内容签名没变就不重写 DOM（否则每秒轮询会打断滚动与点击）
  const sig = (isHist ? 'h|' : 'q|') + q + '|' + rows.map(({ item, i }) =>
    [item.id, item.name, item.artist, item.duration, item.startedAt, item.estimatedAt, item.discovery, i === 0 && st.track && !isHist ? 1 : 0, isHist ? '' : i + 1].join('~')
  ).join('|');
  if (sig !== S.queueSig) {
    S.queueSig = sig;
    const scrollTop = list.scrollTop;
    list.innerHTML = rows.length
      ? rows.map(({ item, i }) => rowHtml(item, i, {
          selected: !isHist && !!st.track && i === 0,
          num: isHist ? null : i + 1, editable: !isHist,
        })).join('')
      : `<li class="q-empty">${q ? '没有匹配的歌曲或歌手' : isHist ? '还没有播出记录' : '暂无歌曲，可以让 DJ 再排一批'}</li>`;
    list.scrollTop = scrollTop;
  }

  $('#qCount').textContent = String(queue.length + (st.track ? 1 : 0));
  $('#hCount').textContent = String(S.history.length);
  ensureCovers(source);
}

function ensureCovers(items) {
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
      // A single request can supply the sleeve, queue, library and history.
      paintCover();
      const changed = new Set(ids.filter(id => S.covers.has(id)));
      for (const row of $$('[data-qid]')) {
        const id = row.dataset.qid;
        if (!changed.has(id)) continue;
        const meta = S.covers.get(id);
        const img = new Image();
        img.loading = 'lazy'; img.alt = ''; img.src = meta.cover;
        $('.q-thumb', row).replaceChildren(img);
        const duration = $('.q-duration', row);
        if (meta.duration && duration.textContent === '–:––') duration.textContent = fmt(meta.duration);
      }
      if (S.queued.some(it => !it.duration && changed.has(String(it.id)))) renderQueue();
      if (ids.length === 60) ensureCovers(items);
    });
}

/* ================= 歌词 ================= */
let lyricVersion = 0;
function renderLyricsFor(track) {
  const id = track ? String(track.id) : '';
  if (S.lyricFor !== id) {
    ++lyricVersion;
    S.lyricFor = id;
    S.lyric = [];
    S.lyricAt = -1;
    S.lyricRequested = false;
    S.lyricRetryAt = 0;
  } else if (S.lyricRequested || Date.now() < S.lyricRetryAt) return;
  if (!id) {
    const text = S.state?.text || '等待下一首歌';
    if ($('#lyricsLines').textContent !== text) renderLyrics(text);
    return;
  }
  const version = lyricVersion;
  S.lyricRequested = true;
  $('#lyricsLines').replaceChildren();
  loadLines(id)
    .then(lines => {
      if (version !== lyricVersion) return;
      S.lyric = lines.filter(l=> !/^(纯音乐(请欣赏)?|暂无歌词|无歌词|instrumental)$/i.test(l.text.replace(/[，。！,!.\s]/g,'')));
      renderLyrics();
      syncLyrics();
    })
    .catch(() => {
      if (version !== lyricVersion) return;
      S.lyricRequested = false;
      S.lyricRetryAt = Date.now() + 30000;
      renderLyrics('歌词加载失败');
    });
}

function renderLyrics(emptyText) {
  const pane = $('#lyricsLines');
  if (!pane) return;
  $('#lyricType').textContent = S.lyric.some(l=>l.translation) ? '原文 / 中文' : '';
  const views = $('.views');
  const empty = !S.lyric.length;
  if (empty && S.focus === 'paneLyrics') focusPanel(phone.matches ? 'paneDj' : 'paneLyrics');
  views.classList.toggle('no-lyrics',empty);
  $('#paneLyrics').inert = empty;
  $('#panelNav [aria-controls="paneLyrics"]').hidden = empty;
  $('#coverBtn').title = empty ? '暂无歌词' : '切换歌词';
  if (!S.lyric.length) {
    pane.innerHTML = `<div class="lyrics-empty"><svg class="ic"><use href="#i-mic"/></svg><span>${esc(emptyText || '这首歌没有歌词')}</span></div>`;
    return;
  }
  pane.innerHTML = S.lyric.map(l => `<button type="button" data-lt="${l.t}"><span>${esc(l.text)}</span>${l.translation ? `<small>${esc(l.translation)}</small>` : ''}</button>`).join('');
  pane.scrollTop = 0;
  S.lyricAt = -1;
}

function syncLyrics() {
  if (S.page || !S.lyric.length || !$('#lyricsLines').clientHeight) return;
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
function bubble(m) {
  const mine = m.role === 'user';
  const label = m.intro_play_id ? `<div class="broadcast-label">${icon('radio')}<span>开场点评 · ${esc(m.song_name)}</span></div>` : '';
  const date = new Date((m.created_at || Date.now()/1000)*1000);
  const time = m.busy ? '' : `<time datetime="${date.toISOString()}" title="${date.toLocaleString('zh-CN')}">${date.toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time>`;
  const avatar = `<button class="avatar" type="button" data-message-id="${esc(m.id || '')}" data-voice="idle" title="朗读这条回复" aria-label="朗读这条回复">${icon('volume-2')}</button>`;
  return `<div class="bubble${mine ? ' me' : label ? ' on-air' : ''}">${mine || m.busy ? '' : avatar}<div class="message-wrap">${label}<div class="message">${esc(String(m.content || '').trim())}</div>${time}</div></div>`;
}

function renderDj() {
  const box = $('#djLog');
  // Reuse the live controls when the chat is redrawn, including while waiting for the DJ.
  const controls = $$('[data-voice]:not([data-voice="idle"])',box);
  const parts = S.messages.slice(S.historyStart).map(bubble);
  if (S.historyStart) {
    parts.unshift('<button class="earlier" type="button"><svg class="ic" aria-hidden="true"><use href="#i-chevron-down"/></svg>查看更早的对话</button>');
  }
  if (!parts.length) parts.push(bubble({ content: '想听什么？告诉我一首歌，或选一种心情。' }));
  if (S.chatBusy) parts.push(bubble({ content: '正在想…',busy:true }));
  box.innerHTML = parts.join('');
  for (const btn of controls) {
    const replacement = $$('[data-message-id]',box).find(el=>el.dataset.messageId === btn.dataset.messageId &&
      (btn.dataset.messageId || el.nextElementSibling.textContent === btn.nextElementSibling.textContent));
    replacement?.replaceWith(btn);
  }
  $('#askForm button').disabled = S.chatBusy;
  $$('#moods button').forEach(b => { b.disabled = S.chatBusy; });
  // Show the start of a long reply, not a disconnected fragment at its end.
  const last = box.lastElementChild;
  const top = last.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  const bottom = box.scrollHeight - box.clientHeight;
  const previous = last.previousElementSibling;
  const pairTop = previous?.classList.contains('me') ? previous.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop : top;
  box.scrollTop = bottom < pairTop ? bottom : Math.max(0,pairTop - 12);
}

async function sendChat(text) {
  text = String(text || '').trim();
  if (!text || S.chatBusy) return;
  receiver.prepareVoice();
  S.chatBusy = true;
  let replyId;
  const input = $('#askInput');
  if (input && input.value.trim() === text) input.value = '';
  const outgoing = {role:'user',content:text,created_at:Date.now()/1000};
  S.messages.push(outgoing);
  renderDj();
  try {
    const data = await api('/api/chat', { method: 'POST', body: { message: text } });
    if (data.say) replyId = data.messageId;
    const items = Array.isArray(data.items) ? data.items : [];
    outgoing.created_at = data.sentAt || outgoing.created_at;
    if (data.say) S.messages.push({id:data.messageId, role: 'assistant', content: data.say, created_at:data.repliedAt || Date.now()/1000 });
    else if (items.length) S.messages.push({ role: 'assistant', created_at:Date.now()/1000, content: `已经把 ${items.length} 首排进下一轮了。` });
    if (data.radio) applyState(data.radio);
    const count = data.queued ?? items.length;
    if (data.actions?.length) toast('DJ 已调整电台队列');
    else if (items.length) toast(count ? `已排入 ${count} 首` : '没有新增歌曲');
    await refreshState();
  } catch (e) {
    S.messages.push({ role: 'assistant', created_at:Date.now()/1000, content: `我没听清：${e.message}` });
  } finally {
    S.chatBusy = false;
    renderDj();
    if (replyId) receiver.speak($$('#djLog [data-message-id]').find(btn=>btn.dataset.messageId === String(replyId)),true);
  }
}

function receiveIntro(message) {
  if (!message?.intro_play_id || S.messages.some(m=>m.intro_play_id===message.intro_play_id)) return;
  const box = $('#djLog');
  const follow = !S.readingHistory || box.scrollHeight - box.scrollTop - box.clientHeight < 65;
  const first = !S.messages.length;
  S.messages.push(message);
  // Keep existing replay controls and any pending chat request alive.
  if (first) renderDj();
  else {
    const waiting = S.chatBusy && box.lastElementChild;
    if (waiting) waiting.insertAdjacentHTML('beforebegin',bubble(message));
    else box.insertAdjacentHTML('beforeend',bubble(message));
    if (follow) box.scrollTo({top:box.scrollHeight,behavior:motion.matches?'instant':'smooth'});
  }
  if (S.page === 'log') loadLog();
}

async function loadMessages() {
  try {
    const rows = await api('/api/messages?limit=40');
    if (!S.chatBusy && S.messages.every(m=>m.intro_play_id) && Array.isArray(rows)) {
      const seen = new Set(rows.map(m=>m.intro_play_id));
      S.messages = rows.concat(S.messages.filter(m=>!seen.has(m.intro_play_id)));
      const lastUser = S.messages.findLastIndex(m=>m.role==='user');
      S.historyStart = Math.max(0,lastUser,S.messages.length-8);
    }
  } catch {}
}

/* ================= 时间 / 状态同步 ================= */
let pollBusy = false;

function applyState(st) {
  if (!st || typeof st !== 'object') return;
  const t = Number(st.serverTime) || 0;
  // 单调守卫：轮询响应与 WS 推送可能乱序到达，旧快照不允许覆盖新快照
  if (S.state && t && t < S.state.serverTime) return;
  if (S.state && st.station === S.state.station && st.seq <= S.state.seq) return;
  // A live stream has no seekable timeline. Reconnect on every broadcast
  // boundary so a slow client drops stale buffered audio and joins at the
  // server's current song/position. station/cut alone misses automatic turns.
  const trackChanged = S.state && (
    S.state.startedAt !== st.startedAt || String(S.state.track?.id || '') !== String(st.track?.id || '')
  );
  const broadcastChanged = S.state && (
    S.state.station !== st.station || S.state.cut !== st.cut
  );
  if (trackChanged || broadcastChanged) receiver.retune();
  const introKey = JSON.stringify(st.intro);
  S.state = st;
  if (introKey !== S.introKey) { S.introKey = introKey; receiver.syncIntro(st); }
  updatePosition(st);
  if (favorite.id !== st.track?.id) refreshFavorite();
  receiveIntro(st.introMessage);
  S.stateAt = Date.now();
  S.queued = Array.isArray(st.queue) ? st.queue : [];
  const trackId = st.status === 'playing' && st.track ? String(st.track.id) : '';
  if (trackId && st.startedAt !== S.lastTrackId) {
    if (S.lastTrackId && !motion.matches) {
      for (const [i,el] of [$('#title'),$('#artist'),$('#albumLine')].entries()) {
        el.animate([{opacity:0,transform:'translateY(9px)'},{opacity:1,transform:'none'}],
          {duration:460,delay:i*65,fill:'backwards',easing:'ease-out'});
      }
    }
    S.lastTrackId = st.startedAt;
    scheduleHistoryReload();
    if (S.page === 'timeline' && $('#day').value === localDay()) loadTimeline();
    if (S.page === 'log') loadLog();
    if (S.page === 'settings' || S.page === 'library') loadStats();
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
    S.history = (rows || []).map(historyItem);
    renderQueue();
  } catch {}
}

/* ================= 视图切换 ================= */
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const phone = matchMedia($('#phoneStyle').media);
function enter(el, direction = 1) {
  if (motion.matches || !el.animate) return;
  el.animate([{opacity:0,transform:`translateY(9px) translateX(${direction*16}px)`},{opacity:1,transform:'none'}],
    {duration:310,easing:'cubic-bezier(.2,.7,.25,1)'});
}

function focusPanel(id) {
  if (id === 'paneLyrics' && S.focus !== id && !S.lyric.length) { toast('当前歌曲没有可显示的歌词'); return; }
  const oldFocus=S.focus;
  S.focus = id === S.focus ? '' : id;
  for (const el of $$('.views > section')) {
    const full = S.focus === el.id;
    el.hidden = !!S.focus && !full;
    const btn = $('.enlarge',el);
    btn.innerHTML = icon(full ? 'shrink' : 'expand');
    btn.dataset.expandLabel ??= btn.getAttribute('aria-label');
    btn.title = full ? '返回总览' : btn.dataset.expandLabel;
    btn.setAttribute('aria-expanded',String(full));
    btn.setAttribute('aria-label',btn.title);
    if (full) {
      const order=['paneLyrics','paneDj','paneQueue'];
      enter(el,phone.matches ? Math.sign(order.indexOf(id)-order.indexOf(oldFocus)) : 1);
    }
  }
  $('.views').classList.toggle('expanded', !!S.focus);
  $('#stage').dataset.focus = S.focus;
  $('#coverBtn').setAttribute('aria-pressed',String(S.focus === 'paneLyrics'));
  S.lyricAt = -1;
  syncLyrics();
  if (phone.matches) syncPhonePanel();
}

function syncPhonePanel() {
  receiver.toggleTimer(false);
  closeDrawer();
  for (const b of $$('#panelNav button')) {
    b.setAttribute('aria-expanded',String(b.getAttribute('aria-controls') === S.focus));
  }
  if (S.focus === 'paneDj' && !S.readingHistory) {
    const log = $('#djLog');
    log.scrollTop = log.scrollHeight;
  }
  if (!S.focus && !motion.matches) enter($('.player'));
}

function updateNav() {
  const a = $('.nav [aria-current]');
  if (!a || !a.offsetWidth) return;
  $('#drawer').style.setProperty('--from', `${a.offsetLeft}px`);
  $('#drawer').style.setProperty('--size', `${a.offsetWidth}px`);
}

function openPage(page, fromHash = false) {
  if (page && !['library', 'timeline', 'log', 'settings'].includes(page)) page = null;
  page = page || null;
  const old = S.page;
  S.page = page;
  if (phone.matches && page && S.focus) focusPanel(S.focus);
  receiver.toggleTimer(false);
  for (const p of ['Library', 'Timeline', 'Log', 'Settings']) {
    const el = $(`#page${p}`);
    if (el) el.hidden = page !== p.toLowerCase();
  }
  $('#stage').hidden = !!page;
  $$('.nav a').forEach(a => {
    if (a.hash === '#/' + (page || '')) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  updateNav();
  if (!page) { S.lyricAt = -1; syncLyrics(); }
  if (old !== page) {
    const order = [null,'library','timeline','log','settings'];
    enter(page ? $('.page:not([hidden])') : $('#stage'),Math.sign(order.indexOf(page)-order.indexOf(old)));
    window.scrollTo(0,0);
  }
  if (page === 'timeline') loadTimeline();
  if (!fromHash) {
    const h = page ? '#/' + page : '#/';
    if (location.hash !== h) { try { history.replaceState(null, '', h); } catch { location.hash = h; } }
  }
  if (old !== page && (page === 'settings' || page === 'library')) loadStats();
  if (page === 'library') { if (!S.lib.on) { S.lib.on = true; loadLibrary(true); } }
  if (page === 'log') loadLog();
  if (page === 'settings') loadSettings();
  closeDrawer();
}

function closeDrawer() {
  S.drawOpen = false;
  $('.head').classList.remove('open');
  $('#edgeGrip').setAttribute('aria-expanded', 'false');
}

/* ================= 曲库 ================= */
async function loadLibrary(reset) {
  for (const chip of $$('#artistChips button')) {
    chip.setAttribute('aria-pressed',String(S.lib.query === chip.dataset.artist));
  }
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
  } catch (e) {
    if (seq === S.lib.seq) toast(`曲库读取失败：${e.message}`);
  } finally {
    if (seq === S.lib.seq) { S.lib.loading = false; renderLibrary(); }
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
  ensureCovers(S.lib.songs);
}

/* ================= 记录 ================= */
function renderLog() {
  const list = $('#logList');
  const chat = $('#chatLog');
  if (!list || !chat) return;
  list.innerHTML = (S.log.hist || []).map((row,i)=>rowHtml(historyItem(row),i)).join('') || `<li class="q-empty">还没有播出记录</li>`;
  chat.innerHTML = S.log.msgs.map(bubble).join('')
    || '<div class="q-empty">还没有说过话</div>';
  ensureCovers((S.log.hist || []).map(r => ({ id: String(r.song_id) })));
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

function bindPrompts() {
  const dialog = $('#promptDialog'), text = $('#promptText'), status = $('#promptStatus');
  const types = $('#promptTypes'), submit = $('#savePrompt');
  let entries = [], current, busy = false;
  const discard = () => !current || current.text === text.value || confirm('放弃这次未保存的修改？');
  function previewRules(row) {
    if (row.voiceRules !== undefined) return row.voiceRules;
    // A running v19 station already appends this format, but only returns the editable prose.
    if (!S.settings?.effective?.japaneseVoice) return '';
    const format = '只在回复正文中交替输出 {第一句中文}<对应的日文>{第二句中文}<对应的日文>，保留句末标点，最多 8 对，无其他文字。如果用 JSON 或工具，只有 say 字符串用此格式，play 和 actions 不翻译。';
    if (row.id === 'bilingual') return format;
    if (!['intro','persona','chat','queue','morning','hourly'].includes(row.id)) return '';
    return `${entries.find(r=>r.id==='bilingual').text}\n${format}`;
  }
  function choose(id) {
    current = entries.find(row=>row.id===id);
    $('#promptName').textContent = current.name;
    $('#phonePrompt').value = id;
    text.value = current.text;
    const rules = $('#promptVoiceRules');
    const preview = previewRules(current);
    rules.hidden = !preview;
    $('#promptVoiceText').textContent = preview;
    $('#promptVoiceText').scrollTop = 0;
    $('.prompt-editor').scrollTop = 0;
    $('#promptVoiceEdit').hidden = current.id === 'bilingual';
    status.textContent = current.text === current.defaultText ? '使用默认提示词' : '使用自定义提示词';
    for (const btn of types.children) {
      const row = entries.find(r=>r.id===btn.dataset.type);
      btn.setAttribute('aria-pressed',String(row === current));
      btn.classList.toggle('modified',row.text !== row.defaultText);
    }
  }
  $('#openPrompts').onclick = async e=>{
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await settingsQueue;
      entries = await api('/api/prompts');
      if (entries[0].voiceRules === undefined) S.settings = await api('/api/settings');
      $('#phonePrompt').replaceChildren(...entries.map(row=>new Option(row.name,row.id)));
      types.innerHTML = entries.map(row=>`<button type="button" data-type="${esc(row.id)}">${esc(row.name)}</button>`).join('');
      choose(entries[0].id);
      dialog.showModal();
    } catch (error) { toast('无法打开提示词：'+error.message); }
    finally { btn.disabled = false; }
  };
  $('#promptVoiceEdit').onclick = ()=>{
    if (!busy && discard()) {
      choose('bilingual');
      $('[data-type="bilingual"]',types).scrollIntoView({block:'nearest',inline:'nearest'});
      text.focus();
    }
  };
  $('#phonePrompt').onchange = e=>{
    if (!busy && discard()) choose(e.target.value);
    else e.target.value = current.id;
  };
  types.onclick = e=>{
    const id = e.target.closest('[data-type]')?.dataset.type;
    if (id && !busy && current.id!==id && discard()) choose(id);
  };
  dialog.oncancel = e=>{ if (busy || !discard()) e.preventDefault(); };
  $('#closePrompts').onclick = ()=>{ if (!busy && discard()) dialog.close(); };
  text.oninput = ()=>{ status.textContent = `${text.value.length} / 12000 · 尚未保存`; };
  $('#defaultPrompt').onclick = ()=>{
    if (busy) return;
    text.value = current.defaultText;
    status.textContent = '已载入默认内容，点击保存后生效';
  };
  $('#promptForm').onsubmit = async e=>{
    e.preventDefault();
    if (busy) return;
    busy = $('#phonePrompt').disabled = submit.disabled = text.readOnly = true;
    try {
      entries = await api('/api/prompts/'+current.id,{method:'PUT',body:{text:text.value}});
      choose(current.id);
      status.textContent = '已保存，下次生成时生效';
    } catch (error) { status.textContent = '保存失败：'+error.message; }
    finally { busy = $('#phonePrompt').disabled = submit.disabled = text.readOnly = false; }
  };
}

let settingsRevision = 0, settingsQueue = Promise.resolve(), settingsLoad = 0;

async function loadSettings() {
  const load = ++settingsLoad;
  // Never let an earlier GET overwrite a switch that was saved just after the page opened.
  await settingsQueue;
  const revision = settingsRevision;
  try {
    const data = await api('/api/settings');
    if (revision !== settingsRevision || settingsLoad !== load) return;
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
    check('#setJapanese', eff.japaneseVoice);
    check('#setAuto', S.auto);
    check('#autoSwitch', S.auto);
    const minEl = $('#autoMin');
    if (minEl) minEl.textContent = String(eff.autoFillMin || 4);
    set('#setVol', Math.round(S.volume * 100));
    $('#setVolVal').textContent = `${Math.round(S.volume * 100)}%`;
    set('#setTtsVol', Math.round(S.ttsVolume * 100));
    $('#setTtsVolVal').textContent = `${Math.round(S.ttsVolume * 100)}%`;
    paintRange($('#setVol')); paintRange($('#setTtsVol'));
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
  // Serialize POSTs and reloads so responses cannot arrive out of order (e.g. toggling Japanese then Save).
  const run = async () => {
    const data = await api('/api/settings', { method: 'POST', body: patch });
    settingsRevision++;
    S.settings = data;
    if (okMsg) toast(okMsg);
    return data;
  };
  const pending = settingsQueue.then(run, run);
  settingsQueue = pending.catch(() => {});
  return pending;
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
    japaneseVoice: $('#setJapanese').checked,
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
    let resetting = true;
    while (resetting) {
      resetting = false;
      const p = settingsQueue.then(async () => {
        const data = await api('/api/settings/reset', { method: 'POST', body: {} });
        settingsRevision++; S.settings = data;
      });
      settingsQueue = p.catch(() => {});
      await p;
    }
    toast('已恢复 .env 配置');
    await loadSettings();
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
        .map(a => `<button type="button" aria-pressed="${S.lib.query === a.artist}" data-artist="${esc(a.artist)}">${esc(a.artist)}<em>${a.cnt}</em></button>`).join('');
    }
    $('#setLib').textContent = S.stats.total.toLocaleString();
    $('#setPlays').textContent = S.stats.plays.toLocaleString();
  } catch {}
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;
  if (!track) { navigator.mediaSession.metadata = null; return; }
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.name || '', artist: track.artist || '',
      album: track.album || 'Tender Night Radio',
      artwork: coverUrl(track) ? [320, 800].map(size=>({
        src:coverUrl(track).replace('320y320',`${size}y${size}`),sizes:`${size}x${size}`,
      })) : [{src:'/assets/icon-512.png',sizes:'512x512',type:'image/png'}],
    });
  } catch {}
}

function updatePosition(st) {
  const session = navigator.mediaSession;
  if (!session?.setPositionState) return;
  try {
    if (st.duration > 0) session.setPositionState({duration:st.duration,position:clamp(st.position || 0,0,st.duration),playbackRate:1});
    else session.setPositionState();
  } catch { /* A live stream may not expose a seek bar on this OS. */ }
}
function bindMedia() {
  const session = navigator.mediaSession;
  if (!session) return;
  // This is a listener, not the DJ console. Media-session pause/play only
  // controls this client's connection; never let OS transport buttons alter
  // the shared station queue or seek a live stream.
  const handlers = {
    play:receiver.connect, pause:receiver.disconnect, stop:receiver.disconnect,
  };
  for (const [action,handler] of Object.entries(handlers)) {
    try { session.setActionHandler(action,handler); } catch { /* optional action */ }
  }
  for (const action of ['previoustrack','nexttrack','seekto','seekbackward','seekforward']) {
    try { session.setActionHandler(action,null); } catch { /* optional action */ }
  }
}

const favorite = {id:null,seq:0,liked:null,writing:false};
function showFavorite(liked) {
  const btn = $('#favorite');
  favorite.liked = liked;
  btn.disabled = !favorite.id || favorite.writing;
  btn.title = liked == null ? '重新读取网易云收藏' : liked ? '取消网易云收藏' : '收藏到网易云';
  btn.setAttribute('aria-label',btn.title);
  if (liked == null) btn.removeAttribute('aria-pressed');
  else btn.setAttribute('aria-pressed',String(liked));
}
async function refreshFavorite(write = false) {
  const id = S.state?.track?.id;
  if (favorite.id !== id) {
    favorite.id = id;
    favorite.writing = false;
    showFavorite(null);
  }
  if (!id || favorite.writing) return;
  const seq = ++favorite.seq;
  const target = !favorite.liked;
  favorite.writing = write;
  $('#favorite').disabled = write || favorite.liked == null;
  try {
    const data = await api(`/api/favorite/${encodeURIComponent(id)}`,write ? {method:'POST',body:{liked:target}} : {});
    if (seq !== favorite.seq || id !== favorite.id) return;
    favorite.writing = false;
    showFavorite(data.liked);
    if (write) toast(data.liked ? '已收藏到网易云' : '已取消网易云收藏');
  } catch (err) {
    if (seq !== favorite.seq || id !== favorite.id) return;
    favorite.writing = false;
    showFavorite(null);
    if (write) toast(err.message);
  }
}
function bindFavorite() {
  $('#favorite').onclick = ()=>refreshFavorite(favorite.liked != null);
  setInterval(()=>{ if (!document.hidden) refreshFavorite(); },30000);
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) refreshFavorite(); });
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

let changingQueue = false;
async function editQueue(type,id) {
  if (changingQueue) return;
  changingQueue = true;
  $('#nextTrack').disabled = $('#prevTrack').disabled = $('#skip').disabled = true;
  try {
    const data = await api('/api/radio/control', {method:'POST',body:{type,id,startedAt:S.state?.startedAt}});
    applyState(data.radio);
    if (type === 'skip' || type === 'now' || type === 'previous') toast(`已切至《${data.radio.track?.name}》`);
    else if (data.queued === 0 && type === 'request') toast('这首歌正在播出');
    else {
      toast(`下一首 · ${data.radio.queue[0]?.name || '已更新'}`);
      if (S.qtab === 'queue' && !S.qfilter) $('#qList').scrollTop = 0;
    }
  } catch (e) { toast(e.message); refreshState(); }
  finally { changingQueue = false; $('#prevTrack').disabled = false; $('#nextTrack').disabled = $('#skip').disabled = !S.queued.length; }
}

const {localDay, loadTimeline, bindTimeline} = createTimeline({$, api, esc});

function bindSleeve() {
  const sleeve = $('#coverBtn');
  let pending;
  function reset() {
    cancelAnimationFrame(pending);
    sleeve.removeAttribute('style');
    sleeve.classList.remove('tilted');
  }
  sleeve.addEventListener('pointermove', e => {
    if (motion.matches || e.pointerType === 'touch') return;
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(()=>{
      const r = sleeve.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = clamp((e.clientX-r.left)/r.width,0,1) - .5;
      const y = clamp((e.clientY-r.top)/r.height,0,1) - .5;
      sleeve.classList.add('tilted');
      sleeve.style.setProperty('--tilt',`rotateX(${-y*25}deg) rotateY(${x*26}deg) translateZ(13px)`);
      sleeve.style.setProperty('--light',`${(x+.5)*100}% ${(y+.5)*100}%`);
      sleeve.style.setProperty('--shade',`${-x*30}px ${24-y*30}px`);
    });
  });
  sleeve.addEventListener('pointerleave',reset);
  sleeve.addEventListener('pointercancel',reset);
  window.addEventListener('blur',reset);
}

// One audio receiver and one copy of each panel on both layouts.
function bindPhone() {
  const trigger = $('#edgeGrip');
  function layout() {
    trigger.setAttribute('aria-label', phone.matches ? '调节总音量' : '导航与音量');
    if (phone.matches) syncPhonePanel();
    else closeDrawer();
    keyboardSize();
  }
  function keyboardSize() {
    const viewport = window.visualViewport;
    const editing = phone.matches && document.activeElement?.matches('input:not([type=range],[type=checkbox]),textarea');
    const keyboard = editing && viewport && viewport.scale === 1 &&
      (viewport.height < window.innerHeight-90 || viewport.height < 525);
    const root = document.documentElement;
    const changed = root.classList.contains('typing') !== !!keyboard;
    root.classList.toggle('typing', !!keyboard);
    if (keyboard) root.style.setProperty('--visible-h',`${viewport.height}px`);
    else root.style.removeProperty('--visible-h');
    if (changed && S.focus === 'paneDj' && !S.readingHistory) {
      requestAnimationFrame(()=>{ const log=$('#djLog'); log.scrollTop=log.scrollHeight; });
    }
  }
  window.visualViewport?.addEventListener('resize',keyboardSize);
  document.addEventListener('focusin',keyboardSize);
  document.addEventListener('focusout',()=>requestAnimationFrame(keyboardSize));
  phone.addEventListener('change',layout);
  layout();
  $('#panelNav').onclick = e=>{
    const button = e.target.closest('button');
    if (button) focusPanel(button.getAttribute('aria-controls'));
  };
  $('#backToPlayer').onclick = ()=>focusPanel(S.focus);
  // Leave vertical scrolling, text input and the mood strip to the browser.
  let swipe;
  const views = $('.views');
  views.addEventListener('pointerdown',e=>{
    swipe = phone.matches && e.isPrimary && e.pointerType === 'touch' &&
      e.target.closest('#lyricsLines,#qList,#djLog') && {x:e.clientX,y:e.clientY,id:e.pointerId};
  });
  views.addEventListener('pointercancel',()=>{swipe=null;});
  views.addEventListener('pointerup',e=>{
    const start=swipe;
    swipe=null;
    if (!start || start.id!==e.pointerId || !phone.matches) return;
    const dx = e.clientX-start.x;
    if (Math.abs(dx)<65 || Math.abs(dx)<Math.abs(e.clientY-start.y)*1.6) return;
    const panels=$$('#panelNav button:not([hidden])').map(b=>b.getAttribute('aria-controls'));
    const next=panels[panels.indexOf(S.focus)+Math.sign(-dx)];
    if (next) focusPanel(next);
  });
  $('.nav a[href="#/"]').addEventListener('click',()=>{
    if (phone.matches && S.focus) focusPanel(S.focus);
  });
  $('#prevTrack').onclick=()=>editQueue('previous');
  $('#nextTrack').onclick=()=>editQueue('skip');
  $('#logTabs').onclick=e=>{
    const b=e.target.closest('button');
    if(!b) return;
    for(const el of $$('#logTabs button')) el.setAttribute('aria-pressed',String(el===b));
    const log=$('#'+b.getAttribute('aria-controls'));
    enter(log,log.id==='chatLog'?1:-1);
  };
}

/* ================= 事件绑定 ================= */
function bind() {
  bindPhone();
  bindSleeve();
  bindTimeline();
  bindPrompts();
  window.addEventListener('resize', updateNav);
  new ResizeObserver(() => { S.lyricAt = -1; syncLyrics(); }).observe($('#lyricsLines'));
  $('#coverBtn').onclick = () => focusPanel('paneLyrics');
  $$('.enlarge').forEach(btn => btn.onclick = () => focusPanel(btn.closest('section').id));
  bindMedia();
  bindFavorite();
  new ResizeObserver(updateNav).observe($('#drawer'));

  document.addEventListener('error', e => {
    if (e.target.matches?.('.q-thumb img')) {
      e.target.parentElement.innerHTML = '<svg class="ic"><use href="#i-disc"/></svg>';
    }
  }, true);

  // 页签
  $$('.q-tabs button').forEach(b => b.addEventListener('click', () => {
    S.qtab = b.dataset.qtab;
    $('#qList').scrollTop = 0;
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

  $('#skip').onclick = () => editQueue('skip');
  $('#qList').addEventListener('click', e => {
    const jump = e.target.closest('[data-now]');
    if (jump) return editQueue('now',jump.dataset.now);
    const row = e.target.closest('[data-qid]');
    if (!row || row.hasAttribute('aria-current')) return;
    editQueue(S.qtab === 'history' ? 'request' : 'next',row.dataset.qid);
  });
  $('#logList').onclick = e => {
    const row = e.target.closest('[data-qid]');
    if (row) editQueue('request',row.dataset.qid);
  };

  // 再排一批 / 自动续播
  $('#moreBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    $('span', btn).textContent = '选歌中…';
    try {
      const data = await api('/api/recommend', { method: 'POST', body: {} });
      if (data.radio) applyState(data.radio);
      const n = data.queued ?? data.items?.length;
      toast(n ? `已排入 ${n} 首${data.discoveries ? ` · 其中 ${data.discoveries} 首新发现` : ''}` : '已更新队列');
      refreshState();
    } catch (e) { toast(`补歌失败：${e.message}`); }
    finally { btn.disabled = false; $('span', btn).textContent = '再排一批'; }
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
    receiver.mix();
    ls.set('vol', S.volume);
    const pct = Math.round(S.volume * 100);
    $('#volVal').textContent = `${pct}%`;
    $('#volRange').value = String(S.volume);
    $('#volRange').style.setProperty('--music-progress', `${pct}%`);
    $('#setVol').value = pct;
    paintRange($('#setVol'));
    const svv = $('#setVolVal'); if (svv) svv.textContent = `${pct}%`;
    const volumeIcon = S.volume === 0 ? '#i-volume-x' : '#i-volume-2';
    $('#volIcon').setAttribute('href', volumeIcon);
    $('#edgeGrip use').setAttribute('href', volumeIcon);
    $('#muteBtn').title = S.volume === 0 ? '取消静音' : '静音';
    $('#muteBtn').setAttribute('aria-label', $('#muteBtn').title);
  };
  setVol(S.volume);
  // TTS is relative to master. Keeping this separate lets DJ speech stay audible in quiet music.
  const setTtsVol = (v) => {
    S.ttsVolume = clamp(v, 0, 3);
    ls.set('ttsVol', S.ttsVolume);
    receiver.mix();
    const pct = Math.round(S.ttsVolume * 100);
    const range = $('#setTtsVol'); if (!range) return;
    range.value = pct; paintRange(range);
    $('#setTtsVolVal').textContent = `${pct}%`;
  };
  setTtsVol(S.ttsVolume);
  $('#setTtsVol').addEventListener('input', (e) => {
    setTtsVol(e.target.valueAsNumber / 100);
    receiver.prepareVoice();
  });
  $('#volRange').addEventListener('input', (e) => setVol(Number(e.target.value)));
  $('#muteBtn').addEventListener('click', () => {
    if (S.volume > 0) { S.lastVol = S.volume; setVol(0); } else setVol(S.lastVol || 0.62);
  });

  // Desktop navigation / phone volume
  $('#edgeGrip').addEventListener('click', e => {
    if (!phone.matches && e.pointerType === 'mouse') return;
    receiver.toggleTimer(false);
    S.drawOpen = !S.drawOpen;
    $('.head').classList.toggle('open', S.drawOpen);
    $('#edgeGrip').setAttribute('aria-expanded', String(S.drawOpen));
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.timer')) receiver.toggleTimer(false);
    if (!e.target.closest('.head') || e.target.closest('.nav a')) closeDrawer();
  });
  $$('[data-back]').forEach(b => b.addEventListener('click', () => openPage(null)));

  // 浏览器前进/后退
  window.addEventListener('hashchange', () => {
    const m = location.hash.match(/^#\/(\w+)/);
    openPage(m ? m[1] : null, true);
  });

  // DJ 对话
  $('#djLog').addEventListener('click', e => {
    if (!e.target.closest('.earlier')) return;
    const box = e.currentTarget;
    const distance = box.scrollHeight - box.scrollTop;
    S.historyStart = 0;
    S.readingHistory = true;
    renderDj();
    box.scrollTop = box.scrollHeight - distance - box.clientHeight / 2;
  });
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
    S.lib.query = S.lib.query === b.dataset.artist ? '' : b.dataset.artist;
    $('#libSearch').value = S.lib.query;
    loadLibrary(true);
  });
  $('#libList').addEventListener('click', (e) => {
    const row = e.target.closest('.q-row'); if (!row) return;
    const id = row.dataset.qid;
    const item = S.lib.songs.find(s => String(s.id) === String(id));
    if (item) editQueue('request',id);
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
  $('#setJapanese').addEventListener('change', async e=>{
    const control = e.currentTarget;
    const wanted = control.checked;
    control.disabled = true;
    try {
      const saved = await saveSettingPatch({japaneseVoice:wanted},wanted ? '已开启中文显示、日语配音' : '已恢复原文朗读');
      // A stale backend silently ignores new fields and echoes false. Tell the truth instead of pretending to save.
      if (saved?.effective?.japaneseVoice !== wanted) throw new Error('后台未生效：请确认已重启电台服务后重试');
      control.checked = wanted;
    } catch(error) { control.checked = !wanted; toast(error.message); }
    finally { control.disabled = false; }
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
    // Native dialog handles its own Escape (including unsaved-prompt confirmation).
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      if (!$('#sleepOptions').hidden) receiver.toggleTimer(false);
      else if (S.drawOpen) closeDrawer();
      else if (S.page) openPage(null);
      else if (S.focus) focusPanel(S.focus);
      return;
    }
    if (S.page || e.target.matches('input,textarea,select') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space' && !e.target.closest('button,a')) { e.preventDefault(); receiver.toggle(); }
    else if (e.key === '1') focusPanel('paneQueue');
    else if (e.key === '2') focusPanel('paneLyrics');
    else if (e.key === '3') focusPanel('paneDj');
    else if (e.key === '/') { e.preventDefault(); if (S.focus && S.focus !== 'paneDj') focusPanel('paneDj'); const inp = $('#askInput'); if (inp) inp.focus(); }
  });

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
    else if (m.type === 'favorite' && m.data?.id === S.state?.track?.id) showFavorite(m.data.liked);
    else if (m.type === 'vip-expired') toast('部分歌曲只拿到试听片段，登录网易云可解锁完整版');
  };
  ws.onclose = () => { ws = null; setTimeout(connectWs, wsRetry); wsRetry = Math.min(10000, wsRetry + 1000); };
  ws.onerror = () => { try { ws.close(); } catch {} };
}

/* ================= 启动 ================= */
function boot() {
  drawTimeline();
  bind();
  $('#autoSwitch').checked = S.auto;

  const m = location.hash.match(/^#\/(\w+)/);
  openPage(m?.[1], true);
  if (S.page !== 'settings') loadSettings();
  loadMessages().then(renderDj);
  if (S.page !== 'settings' && S.page !== 'library') loadStats();
  loadHistory();
  refreshState();

  // 每 1 秒同步服务端的进度（客户端只是"看"，不推进任何东西）
  setInterval(async () => {
    if (document.hidden) return;
    await refreshState();
    syncLyrics();
  }, 1000);

  connectWs();
}

document.addEventListener('DOMContentLoaded', boot);
})();
