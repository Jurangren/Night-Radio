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
  const receiver = context.createReceiver({$,volume:()=>.8,toast(){},ls:{get:(k,d)=>d,set(){}},api:async()=>({audio:'/test'})});
  receiver.toggle();
  advance(400);
  assert.ok(media[0].volume>0 && media[0].volume<.8);
  advance(500);
  assert.equal(media[0].volume,.8);
  const button = node();button.closest=()=>({});$('.message').textContent='测试';
  await receiver.speak(button,true);
  assert.equal(button.dataset.voice,'speaking');
  advance(200);
  assert.ok(media[0].volume>.2 && media[0].volume<.8);
  advance(300);
  assert.ok(media[0].volume<.2);
  media[1].onended();
  advance(420);
  assert.ok(media[0].volume>.2 && media[0].volume<.8);
  advance(600);
  assert.equal(media[0].volume,.8);
  $('#duckAmount').value='50';$('#duckAmount').dispatchEvent(new Event('input'));
  await receiver.speak(button,true); advance(500);assert.equal(media[0].volume,.4);
  $('#duckEnabled').checked=false;$('#duckEnabled').dispatchEvent(new Event('change'));
  advance(1000);assert.equal(media[0].volume,.8);
  media[2].onended();
  const snap={station:1,startedAt:time,serverTime:time,intro:{url:'/test.mp3',text:'测试',readyAt:time}};
  receiver.syncIntro(snap);receiver.syncIntro(snap);
  assert.equal(media.length,4);advance(600);assert.equal(media[0].volume,.8);
  receiver.syncIntro({...snap,startedAt:time});
  assert.equal(media.length,5);assert.equal(media[3].paused,true);
  media[4].onended();
  assert.equal(media[0].volume,.8);
  $('#timerMode').value='delay'; $('#timerValue').valueAsNumber=2;
  $('#customTimer').dispatchEvent(new Event('submit'));
  advance(119000);assert.equal($('#play').dataset.link,'on');
  advance(1000);assert.equal($('#play').dataset.link,'leaving');
  advance(700);assert.equal($('#play').dataset.link,'off');
  assert.equal(media[0].volume,0);assert.equal(media[0].paused,true);
});

test('retune reconnects an active listener at the next server boundary',async()=>{
 const elements=new Map(),media=[];
 const node=()=>{const el=new EventTarget();return Object.assign(el,{dataset:{},setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];}});};
 const $=s=>{if(!elements.has(s))elements.set(s,node());return elements.get(s);};
 class Audio extends EventTarget{
  constructor(){super();media.push(this);this.paused=true;this.playCount=0;}
  async play(){this.playCount++;this.paused=false;this.dispatchEvent(new Event('playing'));this.onplaying?.();}
  pause(){this.paused=true;} load(){} removeAttribute(k){if(k==='src')this.src='';}
 }
 const context={Audio,document:node(),AbortController,Date,performance:{now:()=>Date.now()},setInterval:()=>1,clearInterval(){},clearTimeout};
 vm.runInNewContext(fs.readFileSync(require.resolve('../pwa/receiver'),'utf8'),context);
 const receiver=context.createReceiver({$,volume:()=>.8,toast(){},ls:{get:(k,d)=>d,set(){}}});
 receiver.connect(); await Promise.resolve();
 assert.equal(media.length,1);assert.equal(media[0].playCount,1);assert.match(media[0].src,/^\/api\/radio\/stream\?t=/);
 receiver.retune(); await Promise.resolve();
 assert.equal(media[0].playCount,2,'retune must restart the same live stream element');
 receiver.disconnect();
});

test('TTS has an independent volume layered on master; music and ducking are unchanged',async()=>{
  let time=0;const timers=new Set(),elements=new Map(),media=[];
  const node=()=>{const el=new EventTarget();return Object.assign(el,{dataset:{},setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];}});};
  const $=s=>{if(!elements.has(s))elements.set(s,node());return elements.get(s);};
  class Audio extends EventTarget{constructor(){super();media.push(this);}async play(){this.dispatchEvent(new Event('playing'));this.onplaying?.();}pause(){}load(){}removeAttribute(){}}
  const context={Audio,document:node(),AbortController,Date:class extends Date{static now(){return time;}},performance:{now:()=>time},
    setInterval:cb=>{timers.add(cb);return cb;},clearInterval:cb=>timers.delete(cb),clearTimeout};
  const advance=ms=>{time+=ms;for(const fn of [...timers])fn();};
  vm.runInNewContext(fs.readFileSync(require.resolve('../pwa/receiver'),'utf8'),context);
  let total=.8,speech=.5;
  const receiver=context.createReceiver({$,volume:()=>total,voiceVolume:()=>total*speech,toast(){},
    ls:{get:(k,d)=>k==='duckAmount'?50:d,set(){}},api:async()=>({audio:'/test'})});
  receiver.toggle();advance(1500);
  assert.equal(media[0].volume,.8);
  const btn=node();btn.closest=()=>({});$('.message').textContent='测试';
  await receiver.speak(btn,true);
  advance(550);
  const ducked=.4;
  assert.ok(Math.abs(media[1].volume-.4)<1e-9);
  assert.ok(Math.abs(media[0].volume-ducked)<.01);
  speech=0;receiver.mix();assert.equal(media[1].volume,0);
  assert.ok(Math.abs(media[0].volume-ducked)<.01);
  total=1;speech=1;receiver.mix();assert.equal(media[1].volume,1);
  assert.ok(Math.abs(media[0].volume-.5)<.01);
  total=.8;speech=.35;receiver.mix();assert.ok(Math.abs(media[1].volume-.28)<1e-9);assert.ok(Math.abs(media[0].volume-ducked)<.01);
  speech=3;receiver.mix();assert.equal(media[1].volume,1,'native fallback must never exceed 1');
  const sources=[];
  const gain={value:1,setTargetAtTime(value){this.value=value;},cancelScheduledValues(){}};
  context.AudioContext=class {
    state='running';currentTime=0;
    createGain(){return {gain,connect(){}};}
    createMediaElementSource(audio){
      const node={audio,connect(){},disconnect(){this.detached=true;}};
      sources.push(node);return node;
    }
  };
  receiver.mix();
  assert.equal(sources[0].audio,media[1]);assert.equal(gain.value,total*3);
  assert.equal(media[0].volume,ducked);
  speech=0;receiver.mix();advance(1000);
  assert.equal(gain.value,0);assert.equal(media[0].volume,total,'silent TTS releases ducking');
  speech=3;receiver.mix();advance(500);
  assert.equal(gain.value,total*3);assert.equal(media[0].volume,ducked);
  media[1].onended();assert.ok(sources[0].detached);
  receiver.syncIntro({station:1,startedAt:time,serverTime:time,intro:{urls:['/first','/second'],readyAt:time}});
  assert.equal(sources[1].audio,media[2]);assert.equal(gain.value,total*3);
  media[2].onended();assert.equal(media[2].src,'/second');assert.equal(sources.length,2);
  total=0;receiver.mix();assert.equal(media[0].volume,0);assert.equal(gain.value,0);
  media[2].onended();assert.ok(sources[1].detached);
});

test('a pending reply does not interrupt chat or intro until its playing event', async () => {
  const media = [], nodes = new Map(), requests = [];
  const node = () => Object.assign(new EventTarget(), {
    dataset:{}, setAttribute(k,v){this[k]=v;}, getAttribute(k){return this[k];}, closest(){return this;},
  });
  function $(selector) {
    if (!nodes.has(selector)) nodes.set(selector,node());
    return nodes.get(selector);
  }
  class Audio extends EventTarget {
    constructor(){super(); media.push(this);}
    async play(){this.paused=false; this.dispatchEvent(new Event('playing'));}
    pause(){this.paused=true;}
    load(){}
    removeAttribute(){}
  }
  const context={Audio,document:node(),AbortController,Date,performance,queueMicrotask,
    setInterval:()=>1,clearInterval(){},clearTimeout};
  vm.runInNewContext(fs.readFileSync(require.resolve('../pwa/receiver'),'utf8'),context);
  const receiver=context.createReceiver({$,volume:()=>.8,toast(){},ls:{get:(k,d)=>d,set(){}},
    api:(_,opts)=>new Promise((resolve,reject)=>requests.push({resolve,reject,signal:opts.signal}))});
  const first=node(), second=node(), third=node();
  $('.message').textContent='测试';
  receiver.connect();
  const now=Date.now();
  receiver.syncIntro({station:1,startedAt:now,serverTime:now,intro:{url:'/intro',readyAt:now}});
  media[1].onplaying();
  const a=receiver.speak(first,true);
  requests[0].resolve({urls:['/one','/two']});await a;
  assert.equal(media[1].paused,false,'play() alone cannot stop the intro');
  media[2].onplaying();assert.equal(media[1].paused,true);
  const b=receiver.speak(second,true);
  assert.equal(first.dataset.voice,'speaking');
  await media[2].onended();media[2].onplaying();
  assert.equal(media[2].src,'/two','old Japanese sentences continue while waiting');
  requests[1].reject(Error('offline'));await b;
  assert.equal(second.dataset.voice,'idle');assert.equal(media[2].paused,false);
  const c=receiver.speak(second,true);
  const d=receiver.speak(third,true);
  assert.equal(requests[2].signal.aborted,true);
  requests[2].resolve({audio:'/late'});await c;
  assert.equal(media[4].paused,true);
  requests[3].resolve({audio:'/next'});await d;
  assert.equal(media[2].paused,false);assert.equal(media[5].volume,0);
  media[5].onplaying();
  assert.equal(media[2].paused,true);assert.equal(first.dataset.voice,'idle');
  assert.equal(media[5].volume,.8);assert.equal(third.dataset.voice,'speaking');
  await receiver.speak(third);assert.equal(media[5].paused,true);
});
