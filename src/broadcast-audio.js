// Uniform MPEG-1 Layer III: 192 kbit/s, 48 kHz stereo = 576 bytes per 24 ms frame.
// No ID3/Xing between songs: a receiver stays on one continuous audio/mpeg response.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const FRAME = 576;
const RATE = 24000;
const LIMIT = 64 * 1024 * 1024;
const frameAt = seconds => Math.floor(Math.max(0, seconds)*RATE/FRAME)*FRAME;

function begin(source, offset = 0, maxBytes = LIMIT) {
  const proc = spawn('ffmpeg', ['-hide_banner','-loglevel','error',
    ...(/^https?:/.test(source) ? ['-rw_timeout','12000000'] : []),
    '-ss', String(offset), '-i', source, '-vn', '-map_metadata','-1',
    '-ar','48000','-ac','2','-acodec','libmp3lame','-b:a','192k',
    '-write_xing','0','-id3v2_version','0','-f','mp3','pipe:1'],
    { stdio: ['ignore','pipe','ignore'], windowsHide: true });
  const chunks = [];
  const stream = {
    chunks, bytes: 0, done: false, failed: false,
    dispose() {
      stream.done = true;
      if (proc.exitCode == null && !proc.killed) proc.kill();
      proc.stdout.destroy();
      chunks.length = 0;
    },
  };
  proc.on('error', () => { stream.failed = stream.done = true; });
  proc.stdout.on('error', () => { stream.failed = stream.done = true; });
  proc.stdout.on('data', chunk => {
    if (stream.done) return;
    chunks.push({ offset: stream.bytes, chunk });
    stream.bytes += chunk.length;
    if (stream.bytes > maxBytes) { stream.failed = true; stream.dispose(); }
  });
  proc.on('close', code => {
    if (!stream.done) stream.failed = code !== 0 || stream.bytes < FRAME;
    stream.done = true;
  });
  return stream;
}

// Serve exactly the same buffered audio to every listener. Late joins seek on frame boundaries.
async function deliver(seg, res, active, signal, preview) {
  const elapsed = () => (Date.now()-seg.startedAt)/1000;
  // Continue from the exact byte already delivered by the previous segment's look-ahead.
  const primed = preview.slot === seg;
  const offset = primed ? preview.sent/RATE : (elapsed() < .15 ? 0 : elapsed());
  preview.slot = null;
  preview.sent = 0;
  let audio = seg.audio;
  if (!audio || audio.failed) {
    audio = begin(seg.url || seg.file, offset);
    audio.start = offset;
    seg.audio = audio;
  }
  let cursor = primed ? Math.round(offset * RATE) : frameAt(offset - (audio.start || 0));
  let index = 0;
  while (active() && !signal.aborted) {
    if (audio.failed) throw new Error('音频解码失败');
    const limit = frameAt(Math.min(seg.dur, elapsed() + 1.5) - (audio.start || 0));
    while (index < audio.chunks.length) {
      const {offset: start,chunk} = audio.chunks[index];
      if (start+chunk.length > cursor) break;
      index++;
    }
    if ((index === audio.chunks.length && audio.done) || cursor >= frameAt(seg.dur - (audio.start || 0))) {
      // Chrome needs data beyond the boundary before it consumes the last buffered second.
      // Never commit the shared station clock early, just prime this response.
      const next = preview.next();
      const ahead = frameAt(elapsed() + 1.5 - seg.dur);
      if (ahead && next?.audio && !next.audio.failed && next.audio.bytes > preview.sent) {
        if (preview.slot && preview.slot !== next) return;
        preview.slot = next;
        for (const {offset:start,chunk} of next.audio.chunks) {
          if (preview.sent >= ahead || !active()) break;
          if (start+chunk.length <= preview.sent) continue;
          const part = chunk.subarray(preview.sent-start,ahead-start);
          next.primed = true;
          preview.sent += part.length;
          if (!res.write(part)) await once(res,'drain',{signal});
        }
      }
      await delay(25);
      continue;
    }
    if (cursor >= limit || index === audio.chunks.length) { await delay(30); continue; }
    const {offset: start,chunk} = audio.chunks[index];
    const part = chunk.subarray(cursor-start,limit-start);
    cursor += part.length;
    if (!res.write(part)) await once(res, 'drain', {signal});
  }
}
module.exports = { begin, deliver, RATE };
