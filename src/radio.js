// The station timeline is shared. Connecting/disconnecting an individual receiver is local.
const audio = require('./broadcast-audio');
const { planQueue, QueueError } = require('./queue');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const state = require('./state');
const ncm = require('./ncm');
const settings = require('./settings');
const claude = require('./claude');
const tts = require('./tts');
const { resolveNames, toSec } = require('./resolve');

const CACHE_DIR = path.join(__dirname, '../cache/tts');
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
  seg: null,          // 当前播出的片段 { kind:'say'|'song', item, dur, startedAt, url, text, file }
  queue: [],          // 待播歌曲
  listeners: 0,
  preview: null,
  cut: 0,
  backoff: 0,
  introVersion: 0,
  pendingSay: null,   // 下一段优先播出的 DJ 播报
  filling: false,
  advancing: false,
  lastSay: '',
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
  };
}

// 从 mp3 帧头估算时长（TTS 输出是 CBR，够用）
function mp3Duration(file) {
  try {
    const buf = fs.readFileSync(file);
    let i = 0;
    // 跳过 ID3v2
    if (buf.length > 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
      i = 10 + ((buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9]);
    }
    for (; i + 4 < buf.length; i++) {
      if (buf[i] !== 0xff) continue;
      const b1 = buf[i + 1];
      if ((b1 & 0xe0) !== 0xe0) continue;
      const version = (b1 >> 3) & 0x03;   // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
      const layer = (b1 >> 1) & 0x03;
      if (layer !== 1) continue;          // 只看 Layer III
      const b2 = buf[i + 2];
      const brIdx = (b2 >> 4) & 0x0f;
      const srIdx = (b2 >> 2) & 0x03;
      const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
      const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
      const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
      const bitrate = (version === 3 ? BR1 : BR2)[brIdx] || 0;
      const rate = (SR[version] || SR[2])[srIdx];
      if (!bitrate || !rate) continue;
      const seconds = (buf.length * 8) / (bitrate * 1000);
      if (Number.isFinite(seconds) && seconds > 0.2 && seconds < 900) return seconds;
      break;
    }
  } catch { /* 忽略 */ }
  return 0;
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

// 供路由层调用：AI 不可用时也能往队列里补一批
async function fallbackBatch(count = 10) {
  const items = await fallbackItems(count);
  const before = E.queue.length;
  pushItems(items.slice(0,count));
  const added = E.queue.slice(before);
  if (added.length) broadcastState();
  return added;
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

async function fill(opts = {}) {
  if (E.filling) return 0;
  E.filling = true;
  const intro = E.introVersion;
  try {
    const recent = state.getRecentPlays(20).map(p => ({ song_name: p.song_name, artist: p.artist }));
    let added = 0;
    let say = '';

    // 队列还很充足时不调用 AI，避免每批都白等网关超时；开播时的第一批强制问一次
    const wantAI = Date.now() >= E.aiUntil && (opts.forceAI || E.queue.length < Math.max(8, MIN_QUEUE() * 2));
    if (wantAI) {
      const ai = await aiRecommend(recent);
      if (ai.say) { E.lastSay = ai.say; say = ai.say; }
      if (ai.items.length) added = pushItems(ai.items);
    } else if (Date.now() < E.aiUntil) {
      const paused = Math.ceil((E.aiUntil - Date.now()) / 1000);
      console.warn(`[radio] AI 网关刚失败过，${paused}s 内跳过 AI，直接用本地曲库补货`);
    }
    // AI 不够 / 失败 / 冷却中 → 本地曲库或每日推荐补足
    if (added < Math.max(5, MIN_QUEUE())) {
      added += pushItems(await fallbackItems(Math.max(10, MIN_QUEUE() * 2)));
    }
    // 播报准备成下个片段的开场白（可在设置里关掉）
    if (say && added && intro === E.introVersion && speakEnabled() && !E.pendingSay) {
      prepareSay(say).catch(() => {});
    }
    if (added) broadcastState();
    return added;
  } finally {
    E.filling = false;
  }
}

async function prepareSay(text) {
  if (!text || !speakEnabled()) return;
  const version = E.introVersion;
  try {
    const url = await tts.synthesize(text);       // → /tts/xxx.mp3
    const file = path.join(CACHE_DIR, path.basename(url));
    const dur = mp3Duration(file);
    if (dur > 1 && version === E.introVersion && speakEnabled()) {
      if (E.preview?.primed) return;
      E.pendingSay = { kind:'say', text, file, dur };
      broadcast({ type: 'say-ready', data: { text, dur } });
    }
  } catch (err) {
    console.warn('[radio] 播报合成失败：', err.message);
  }
}

/* ---------------- 时间线 ---------------- */

function discardIntro() {
  E.introVersion++;
  if (E.pendingSay?.primed) E.cut++;
  E.pendingSay?.audio?.dispose();
  E.pendingSay = null;
}

function discardPreview() {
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
  } else broadcastState();
}

async function advance(cut = false) {
  if (E.advancing) throw new QueueError('正在切换歌曲，请稍后再试',409);
  E.advancing = true;
  try {
    if (!cut && E.pendingSay && speakEnabled()) {
      const s = E.pendingSay;
      E.pendingSay = null;
      s.audio ??= audio.begin(s.file);
      install(s,false);
      return;
    }
    for (let attempt=0; attempt<4; attempt++) {
      if (!E.queue.length && !cut && autoFillEnabled()) pushItems(await fallbackItems(10));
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
  if (remaining <= 0) advance().catch(err => console.warn('[radio] advance',err.message));
  else if (remaining <= PRELOAD_SECONDS) {
    if (E.pendingSay) E.pendingSay.audio ??= audio.begin(E.pendingSay.file);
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
  if (changedHead || plan.immediate || (plan.items.length && placement !== 'append') || actions.some(a => a.type === 'next')) {
    discardIntro();
    if (changedHead) discardPreview();
  }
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
    state.addPlay({ id: seg.item.id, name: seg.item.name, artist: seg.item.artist });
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
    say: E.lastSay,
    queue: E.queue.map(publicItem),
    station: E.startedAt,
    cut: E.cut,
    preloaded: E.preview?.audio?.bytes && !E.preview.audio.failed ? E.preview.item.id : null,
    seq: ++E.seq,
    serverTime: Date.now(),
  };
  if (!seg) return { ...base, status: 'idle' };
  const pos = Math.max(0, (Date.now() - seg.startedAt) / 1000);
  if (seg.kind === 'say') {
    return { ...base, status: 'talk', text: seg.text, position: Math.min(pos, seg.dur), duration: seg.dur, startedAt: seg.startedAt };
  }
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
  const preview = { slot:null, sent:0, next: () => E.pendingSay || E.preview };
  const client = { preview, closed: false, servedSeg: null, controller: new AbortController() };
  res.on('close', () => {
    client.closed = true;
    client.controller.abort();
    E.listeners = Math.max(0, E.listeners - 1);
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
  // 先使用本地曲库或每日推荐开播，不等 AI；
  // 然后后台再问一次 AI，让 DJ 的选歌和播报词进入下一段。
  (async () => {
    const quick = pushItems(await fallbackItems(10));
    E.backoff = 0;
    if (quick) advance().catch(err => console.warn('[radio] 开播失败', err.message));
    // 后台请求 AI（可能要点时间）：成功后写 E.lastSay / E.pendingSay 并补货
    fill({ forceAI: true }).catch(err => console.warn('[radio] 后台问 AI 失败', err.message));
  })().catch(err => console.warn('[radio] 启动失败', err.message));
  console.log('[Radio] 电台已开播（服务端自主播放）');
}

function stop() {
  E.live = false;
  discardIntro();
  discardPreview();
  E.seg?.audio?.dispose();
  if (E.timer) clearInterval(E.timer);
  E.timer = null;
}

// 设置热加载后调用：比如刚打开了语音播报，下一段就可以用上
function reload() {
  if (!speakEnabled()) discardIntro();
  if (!E.advancing && E.preview && E.preview.quality !== quality()) discardPreview();
  if (autoFillEnabled() && E.live && E.queue.length < MIN_QUEUE()) fill().catch(() => {});
}

module.exports = { start, stop, join, now, control, enqueue, fill, fallbackBatch, advance, reload, isLive: () => E.live };
