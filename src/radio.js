// The station timeline is shared. Connecting/disconnecting an individual receiver is local.
const audio = require('./broadcast-audio');
const { planQueue, QueueError } = require('./queue');
const { spawn } = require('child_process');

const state = require('./state');
const ncm = require('./ncm');
const settings = require('./settings');
const claude = require('./claude');
const tts = require('./tts');
const narration = require('./narration');
const { resolveNames, toSec } = require('./resolve');
const { buildMix } = require('./mix');

const TICK_MS = 50;
const PRELOAD_SECONDS = 20;
const AI_TIMEOUT_MS = 20000;     // AI 选歌最多等这么久，超时就用本地曲库 / 每日推荐兜底
const AI_COOLDOWN_MS = 60000;    // AI 刚失败过，一分钟内不再拖慢开播

const MIN_QUEUE = () => Math.max(2, Number(settings.get('autoFillMin', '', 4)) || 4);
const speakEnabled = () => settings.get('speak', '', true) !== false;
const autoFillEnabled = () => settings.get('autoFill', '', true) !== false;

const E = {
  live: false,
  startedAt: Date.now(),
  seg: null,          // Music remains continuous; receivers mix the matching voice track.
  queue: [],          // 待播歌曲
  listeners: 0,
  preview: null,
  cut: 0,
  backoff: 0,
  filling: null,
  advancing: false,
  history: [],        // 已播出的歌（新的在前）
  timer: null,
  aiUntil: 0,         // AI 冷却截止时间
  seq: 0,             // 状态版本号：每次状态变化 +1，客户端据此丢弃旧快照
};

/* ---------------- 工具 ---------------- */

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label || '操作'} 超时（${ms}ms）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function publicItem(it) {
  if (!it) return null;
  return {
    id: String(it.id),
    name: it.name || '',
    artist: it.artist || '',
    album: it.album || '',
    duration: toSec(it.duration),
    ...(it.discovery ? {discovery:true} : {}),
  };
}

// 用 ffprobe 探一下音频真实时长（只在曲目缺少时长时使用，带超时）
function probeDuration(url) {
  return new Promise((resolve) => {
    let out = '', done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    let proc;
    try {
      proc = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', url],
        { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { return finish(0); }
    proc.stdout.on('data', d => { out += d; });
    proc.on('error', () => finish(0));
    proc.on('close', () => finish(Number(String(out).trim()) || 0));
    setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} finish(0); }, 8000);
  });
}

function quality() {
  return settings.get('quality', '', 'lossless');
}

function broadcast(payload) {
  if (typeof global.broadcast === 'function') global.broadcast(payload);
}

function broadcastState() {
  broadcast({ type: 'radio', data: now() });
}

/* ---------------- 队列 ---------------- */

function knownIds() {
  const ids = new Set(E.queue.map(i => String(i.id)));
  if (E.seg?.item) ids.add(String(E.seg.item.id));
  for (const h of E.history.slice(0, 12)) ids.add(String(h.id));
  return ids;
}

function pushItems(items) {
  const seen = knownIds();
  let added = 0;
  for (const raw of items || []) {
    const it = publicItem(raw);
    if (!it || !it.id || !it.name) continue;
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    E.queue.push(it);
    added++;
  }
  return added;
}

// 兜底选歌：本地曲库随机 → 本地为空时用网易云「每日推荐」
async function fallbackItems(count = 8) {
  try {
    const rows = state.getRandomFromLibrary(count + 8, [...knownIds()]);
    if (rows.length) {
      return rows.map(r => ({
        id: String(r.song_id),
        name: r.song_name,
        artist: r.artist,
        album: r.album || '',
        duration: toSec(r.duration),
      }));
    }
  } catch (err) {
    console.warn('[radio] 本地曲库兜底失败：', err.message);
  }
  try {
    const recs = await ncm.getRecommend();
    return (recs || []).filter(r => r && r.id && r.name).map(r => ({
      id: String(r.id),
      name: r.name,
      artist: r.artist || '',
      album: r.album || '',
      duration: toSec(r.duration),
    }));
  } catch (err) {
    console.warn('[radio] 网易云每日推荐兜底失败：', err.message);
    return [];
  }
}

// Re-check exclusions after the asynchronous personalized lookups, before committing.
async function mix(preferred = [], count = 12, at = Date.now()) {
  let items;
  try { items = await buildMix(preferred,knownIds,count,at); }
  catch (err) { console.warn('[radio] 无法核对红心，降级到可用曲库：',err.message); }
  if (items?.length) return items;
  return (await fallbackItems(count)).slice(0,count);
}

async function aiRecommend(recent) {
  const request = (async () => {
    const res = await claude.recommend(recent);
    const items = await resolveNames(res?.play || []);
    return { say: res?.say || '', items };
  })();
  try {
    return await withTimeout(request, AI_TIMEOUT_MS, 'AI 选歌');
  } catch (err) {
    console.warn('[radio] AI 选歌失败，改用本地曲库 / 每日推荐：', err.message);
    E.aiUntil = Date.now() + AI_COOLDOWN_MS;
    return { say: '', items: [] };
  }
}

// Startup, auto-refill and manual recommendations share one queue writer.
async function fill({manual=false, startup=false} = {}) {
  if (E.filling) return E.filling;
  E.filling = (async()=>{
    const wantAI = !startup && (manual || E.listeners > 0) && Date.now() >= E.aiUntil;
    const preferred = wantAI ? (await aiRecommend(state.getRecentPlays(30))).items : [];
    // Plan automatic batches for the time at which they will actually start.
    const remaining = E.seg ? Math.max(0,E.seg.startedAt + E.seg.dur*1000-Date.now()) : 0;
    const queuedMs = E.queue.reduce((sum,item)=>sum+toSec(item.duration)*1000,0);
    const items = await mix(preferred,12,Date.now()+remaining+queuedMs);
    const before = E.queue.length;
    pushItems(items);
    const added = E.queue.slice(before);
    if (added.length) broadcastState();
    return added;
  })();
  try { return await E.filling; } finally { E.filling = null; }
}

// A prefetched note is private to its slot until it actually airs to a listener.
function publishIntro(slot) {
  if (slot !== E.seg || !E.listeners || !slot?.playId || !slot.note || slot.message) return;
  slot.message = state.addIntro(slot.playId,slot.note,slot.japanese);
  broadcastState();
}

function cancelIntro(slot) {
  if (!slot?.introJob) return;
  slot.introJob.abort();
  slot.introJob = null;
}

function prepareIntro(slot) {
  if (!E.live || !E.listeners || !slot || slot.introJob || !claude.introduce) return;
  publishIntro(slot);
  if (slot.intro || (slot.note && !speakEnabled())) return;
  const job = slot.introJob = new AbortController();
  const valid = () => E.live && E.listeners > 0 && slot.introJob === job && (E.preview === slot || E.seg === slot);
  (async()=>{
    if (!slot.note) {
      let note;
      try { note = await claude.introduce(slot.item,AbortSignal.any([job.signal,AbortSignal.timeout(18000)])); }
      catch { /* AI 点评失败时保持静默，不生成占位串词 */ }
      if (!valid()) return;
      // Do not turn an unavailable AI commentary into a fake announcement.
      // A failed/empty result means this song gets no intro or TTS at all.
      if (!note?.text?.trim()) return;
      slot.note = note.text.trim();
      slot.japanese = Array.isArray(note.japanese) ? note.japanese : [];
      publishIntro(slot);
    }
    if (!valid() || !speakEnabled()) return;
    let urls = [];
    const lines = slot.japanese?.length ? slot.japanese : [slot.note];
    try { urls = await narration.synthesize(lines,tts.synthesize,job.signal); }
    catch { if (valid()) console.warn('[radio] 串场合成失败，使用浏览器语音'); }
    if (!valid() || !speakEnabled()) return;
    slot.intro = {text:slot.note, url:urls[0] || '', urls, readyAt:Date.now()};
    if (E.seg === slot) broadcastState();
  })().catch(err=>console.warn('[radio] 串场失败',err.message)).finally(()=>{
    if (slot.introJob === job) slot.introJob = null;
  });
}

function discardPreview() {
  cancelIntro(E.preview);
  if (E.preview?.primed) E.cut++;
  E.preview?.audio?.dispose();
  E.preview = null;
}

// Keep the item in the queue until commit. A slow, obsolete URL must never win a reorder.
function prepareNext() {
  const item = E.queue[0];
  if (E.preview?.item === item) return E.preview;
  discardPreview();
  if (!item) return null;
  const slot = E.preview = { item, kind: 'song', quality: quality() };
  prepareIntro(slot);
  slot.ready = (async () => {
    const url = await ncm.getSongUrl(item.id, slot.quality);
    if (slot !== E.preview) return;
    slot.url = String(url).replace(/^http:/,'https:');
    slot.dur = toSec(item.duration) || await probeDuration(slot.url) || 240;
    if (slot === E.preview) {
      slot.audio = audio.begin(slot.url);
      // Do not announce a cold or manually selected source until it has produced real frames.
      const end = Date.now()+10000;
      while (slot === E.preview && !slot.audio.done && !slot.audio.bytes && Date.now()<end) await sleep(25);
      if (!slot.audio.bytes) slot.error = new Error('音源没有返回数据');
    }
  })().catch(err => { slot.error = err; });
  return slot;
}

function install(seg, cut) {
  if (E.seg?.playId) state.endPlay(E.seg.playId);
  cancelIntro(E.seg);
  E.seg?.audio?.dispose();
  E.seg = seg;
  if (cut) E.cut++;
  if (seg) {
    seg.startedAt = Date.now();
    if (seg.kind === 'song') {
      E.history.unshift(seg.item);
      E.history.length = Math.min(E.history.length,60);
    }
    announce();
    publishIntro(seg);
    prepareIntro(seg);
  } else broadcastState();
}

async function advance(cut = false) {
  if (E.advancing) throw new QueueError('正在切换歌曲，请稍后再试',409);
  E.advancing = true;
  try {
    for (let attempt=0; attempt<4; attempt++) {
      if (!E.queue.length && !cut && autoFillEnabled()) await fill({startup:true});
      if (!E.queue.length) break;
      const slot = prepareNext();
      await slot.ready;
      if (slot !== E.preview || slot.item !== E.queue[0]) continue;
      if (slot.error || slot.audio?.failed) {
        console.warn('[radio] 无法载入音源',slot.item.id);
        discardPreview();
        if (cut) throw new QueueError('音源不可用，当前歌曲继续播放', 502);
        E.queue.shift();
        continue;
      }
      E.preview = null;
      E.queue.shift();
      install(slot,cut);
      if (autoFillEnabled() && E.queue.length < MIN_QUEUE()) fill().catch(console.warn);
      return;
    }
    if (cut) throw new QueueError('没有待播歌曲');
    E.backoff = Date.now()+10000;
    install(null,false);
  } finally { E.advancing = false; }
}

function sweep() {
  if (!E.live || E.advancing) return;
  const seg = E.seg;
  if (seg?.audio?.failed) {
    advance().catch(err => console.warn('[radio] advance', err.message));
    return;
  }
  if (!seg && (Date.now()<E.backoff || (!E.queue.length && (E.filling || !autoFillEnabled())))) return;
  if (seg?.audio?.done && !seg.audio.failed && seg.audio.bytes) {
    // Metadata can be rounded, or the source may be a shortened preview.
    seg.dur = (seg.audio.start || 0) + seg.audio.bytes/audio.RATE;
  }
  const remaining = seg ? seg.dur - (Date.now()-seg.startedAt)/1000 : 0;
  if (remaining <= 0) {
    advance().catch(err => console.warn('[radio] advance',err.message));
  }
  else if (remaining <= PRELOAD_SECONDS) {
    if (E.queue.length) prepareNext();
  }
}

async function control(actions, requests = [], placement = 'next', expectedStart) {
  if (E.advancing || (expectedStart != null && expectedStart !== E.seg?.startedAt)) {
    throw new QueueError('电台已换歌，请确认当前队列后重试',409);
  }
  const old = E.queue;
  const plan = planQueue(E.seg?.item,old,actions,requests.map(publicItem),placement);
  const changedHead = plan.queue[0]?.id !== old[0]?.id;
  if (changedHead) discardPreview();
  E.queue = plan.queue;
  E.backoff = 0;
  if (plan.immediate) {
    const size = plan.queue.length;
    try { await advance(true); }
    catch (err) {
      E.queue = old.concat(E.queue.slice(size));
      discardPreview();
      broadcastState();
      throw err;
    }
  } else {
    if (!E.seg && E.queue.length) await advance();
    else {
      sweep();
      if (autoFillEnabled() && E.queue.length < MIN_QUEUE() && actions.some(a => a.type === 'remove')) {
        fill().catch(console.warn);
      }
      broadcastState();
    }
  }
  return { queued: plan.items.length, radio: now() };
}

function announce() {
  const seg = E.seg;
  if (!seg) return;
  if (seg.kind === 'song' && seg.item) {
    state.setNowPlaying({
      id: seg.item.id,
      name: seg.item.name,
      artist: seg.item.artist,
      album: seg.item.album || '',
      duration: seg.dur,
      playing: true,
    });
    seg.playId = state.addPlay({ ...seg.item, duration:seg.dur });
  }
  broadcastState();
}

/* ---------------- 对外 ---------------- */

function now() {
  const seg = E.seg;
  const base = {
    live: E.live,
    listeners: E.listeners,
    uptime: Math.floor((Date.now() - E.startedAt) / 1000),
    say: seg?.message?.content || '',
    introMessage: seg?.message || null,
    intro: speakEnabled() ? seg?.intro || null : null,
    queue: E.queue.map(publicItem),
    station: E.startedAt,
    cut: E.cut,
    playId: seg?.playId,
    preloaded: E.preview?.audio?.bytes && !E.preview.audio.failed ? E.preview.item.id : null,
    seq: ++E.seq,
    serverTime: Date.now(),
  };
  if (!seg) return { ...base, status: 'idle' };
  const pos = Math.max(0, (Date.now() - seg.startedAt) / 1000);
  return {
    ...base,
    status: 'playing',
    track: publicItem(seg.item),
    position: Math.min(pos, seg.dur),
    duration: seg.dur,
    startedAt: seg.startedAt,
  };
}

// 每个客户端一条独立的连续音频流；中途加入会从当前进度接上（像真的电台）
function join(req, res) {
  res.writeHead(200, {
    'Content-Type': 'audio/mpeg',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  E.listeners++;
  if (E.listeners === 1) {
    prepareIntro(E.seg);
    prepareIntro(E.preview);
  }
  const preview = { slot:null, sent:0, next: () => E.preview };
  const client = { preview, closed: false, servedSeg: null, controller: new AbortController() };
  res.on('close', () => {
    client.closed = true;
    client.controller.abort();
    E.listeners = Math.max(0, E.listeners - 1);
    if (!E.listeners) {
      cancelIntro(E.seg);
      cancelIntro(E.preview);
    }
  });
  pump(client, res).catch(err => {
    console.warn('[radio] pump', err.message);
    try { res.end(); } catch {}
  });
}

async function pump(client, res) {
  while (!client.closed && !res.writableEnded) {
    const seg = E.seg;
    if (!seg || seg === client.servedSeg) { await sleep(30); continue; }
    client.servedSeg = seg;
    try {
      await audio.deliver(seg, res, () => E.seg === seg, client.controller.signal, client.preview);
    } catch (err) {
      if (client.closed) return;
      if (seg === E.seg && !E.advancing) await advance();
    }
  }
}

function enqueue(items) {
  const added = pushItems(items);
  if (added) broadcastState();
  return added;
}

function start() {
  if (E.live) return;
  E.live = true;
  E.startedAt = Date.now();
  E.timer = setInterval(sweep, TICK_MS);
  E.backoff = Date.now()+30000;
  fill({startup:true}).then(items=>{
    E.backoff = 0;
    if (items.length && !E.seg && !E.advancing) return advance();
  }).catch(err=>console.warn('[radio] 启动失败',err.message));
  console.log('[Radio] 电台已开播（服务端自主播放）');
}

function stop() {
  E.live = false;
  if (E.seg?.playId) state.endPlay(E.seg.playId);
  discardPreview();
  cancelIntro(E.seg);
  E.seg?.audio?.dispose();
  if (E.timer) clearInterval(E.timer);
  E.timer = null;
}

// 设置热加载后调用：比如刚打开了语音播报，下一段就可以用上
function refreshPreviewVoice() {
  const slot = E.preview;
  if (!slot) return;
  cancelIntro(slot);
  slot.note = slot.intro = slot.japanese = null;
  prepareIntro(slot);
}
function reload() {
  if (!E.advancing && E.preview && E.preview.quality !== quality()) discardPreview();
  if (speakEnabled()) prepareIntro(E.preview);
  broadcastState();
  if (autoFillEnabled() && E.live && E.queue.length < MIN_QUEUE()) fill().catch(() => {});
}

module.exports = { start, stop, join, now, control, enqueue, fill, mix, advance, reload, refreshPreviewVoice, hasListeners: () => E.listeners > 0, isLive: () => E.live };
