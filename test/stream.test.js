const test = require('node:test');
const assert = require('node:assert/strict');
const { deliver, RATE } = require('../src/broadcast-audio');

// Keep these tests independent from the network, database, real audio and station clock.
function segment(value, frames) {
  const data = Buffer.alloc(frames*576, value);
  const chunks = [0, 587, 2000].map((offset,index,offsets) => ({
    offset, chunk:data.subarray(offset,offsets[index+1]),
  }));
  return { startedAt:Date.now(), dur:data.length/RATE, audio:{ done:true, bytes:data.length, chunks } };
}

test('receiver primes across the boundary without dropping or repeating bytes', async () => {
  const a = segment(1, 10), b = segment(2, 90);
  const received = [];
  const res = { write(data) { received.push(data); return true; } };
  const preview = { next:()=>b, slot:null, sent:0 };
  const ctrl = new AbortController();
  await deliver(a,res,()=>!b.primed,ctrl.signal,preview);
  assert.ok(preview.sent>0 && preview.sent<b.audio.bytes);
  assert.equal(preview.slot,b);
  const sent = preview.sent;
  preview.next = ()=>null;
  b.startedAt = Date.now();
  let remaining = 4;
  await deliver(b,res,()=>remaining-->0,ctrl.signal,preview);
  const result = Buffer.concat(received);
  assert.ok(result.length>a.audio.bytes+sent);
  assert.ok(result.subarray(0,a.audio.bytes).every(n=>n===1));
  assert.ok(result.subarray(a.audio.bytes).every(n=>n===2));
  assert.ok(result.length <= a.audio.bytes + RATE * 1.75);
});

test('a listener joining late receives the current frame rather than the track start',async()=>{
  const seg = segment(3,160);
  seg.startedAt -= 1200;
  seg.audio.chunks[2].chunk.fill(0,0,50*576-2000);
  const ctrl = new AbortController();
  let first;
  await deliver(seg,{ write(data) { first=data[0]; ctrl.abort(); return true; } },()=>true,ctrl.signal,{next:()=>null});
  assert.equal(first,3);
});
