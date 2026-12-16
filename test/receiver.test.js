const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('timer fades out the receiver; DJ speech ducks rather than disconnects it', async () => {
  let time = 1000;
  const timers = new Set(), media = [], elements = new Map();
  function node() {
    const el = new EventTarget();
    return Object.assign(el, {dataset:{},setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];},click(){this.dispatchEvent(new Event('click'));}});
  }
  function $(selector) {
    if (!elements.has(selector)) elements.set(selector,node());
    return elements.get(selector);
  }
  class Audio extends EventTarget {
    constructor(){ super();media.push(this); }
    async play() { this.dispatchEvent(new Event('playing')); this.onplaying?.(); }
    pause() { this.paused=true; }
    load() {}
    removeAttribute() {}
  }
  const context = {
    Audio, document:node(), AbortController,
    Date:class extends Date {static now(){return time;}}, performance:{now:()=>time},
    setInterval:cb=>{timers.add(cb);return cb;},clearInterval:cb=>timers.delete(cb),clearTimeout,
  };
  const advance = ms => {time+=ms;for (const fn of [...timers]) fn();};
  vm.runInNewContext(fs.readFileSync(require.resolve('../pwa/receiver'),'utf8'),context);
  const receiver = context.createReceiver({$,volume:()=>.8,toast(){},ls:{get:()=>true,set(){}},api:async()=>({audio:'/test'})});
  receiver.toggle();
  advance(400);
  assert.ok(media[0].volume>0 && media[0].volume<.8);
  advance(500);
  assert.equal(media[0].volume,.8);
  const button = node();button.closest=()=>({});$('.message').textContent='测试';
  await receiver.speak(button,true);
  assert.equal(button.dataset.voice,'speaking');
  assert.ok(media[0].volume<.2);
  media[1].onended();
  assert.equal(media[0].volume,.8);
  $('#timerMode').value='delay'; $('#timerValue').valueAsNumber=2;
  $('#customTimer').dispatchEvent(new Event('submit'));
  advance(119000);assert.equal($('#play').dataset.link,'on');
  advance(1000);assert.equal($('#play').dataset.link,'leaving');
  advance(700);assert.equal($('#play').dataset.link,'off');
  assert.equal(media[0].volume,0);assert.equal(media[0].paused,true);
});
