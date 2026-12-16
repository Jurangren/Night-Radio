const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: tick } = require('node:timers/promises');
const { EventEmitter } = require('node:events');
const songs = Array.from({length:20},(_,i)=>({id:String(i+1),name:`Song ${i+1}`,duration:120}));
function load(name, stubs, extra={}) {
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve(`../src/${name}`),'utf8'),{
    module, require:id => stubs[id] || require(id), console, setTimeout,clearTimeout,
    setInterval:()=>1,clearInterval(){}, global:{}, AbortController,AbortSignal, ...extra,
  });
  return module.exports;
}

test('discovery is one in four, verified against hearts and never drawn from arbitrary unliked library rows',()=>{
  const {choose}=load('mix',{'./ncm':{},'./state':{},'./resolve':{toSec:Number}});
  const liked=new Set(songs.slice(0,12).map(s=>s.id));
  const result=choose({liked,candidates:songs,personal:[songs[2],...songs.slice(13),songs[13]],
    exclude:new Set(['1','15']),recent:new Set(['14']),count:12});
  assert.equal(result.length,12);
  assert.equal(new Set(result.map(s=>s.id)).size,12);
  result.forEach((s,i)=>{
    assert.equal(!liked.has(s.id),i%4===3);
    assert.equal(!!s.discovery,!liked.has(s.id));
    assert.ok(!['1','13','14','15'].includes(s.id));
  });
});

test('only audio listeners trigger notes; one message per play and no stale preview after disconnect',async()=>{
  const notes=[], calls=[], spoken=[];
  let resolveText;
  const radio=load('radio',{
    './broadcast-audio':{begin:()=>({bytes:1,dispose(){}}),deliver:async(s,r,active,signal)=>new Promise(resolve=>signal.addEventListener('abort',resolve))},
    './state':{setNowPlaying(){},addPlay:s=>s.id,endPlay(){},addIntro(id,content){notes.push(id);return {intro_play_id:id,content};}},
    './queue':{},'./ncm':{getSongUrl:async()=>'/mock'},'./settings':{get:(k,_,v)=>v},
    './claude':{introduce:(track,signal)=>{calls.push({id:track.id,signal});return new Promise(r=>{resolveText=r;});}},
    './tts':{synthesize:async t=>{spoken.push(t);return '/voice';}},'./resolve':{toSec:Number},
    './narration':require('../src/narration'), './mix':{buildMix:async()=>songs},
  });
  function join(){const res = new EventEmitter();res.writeHead=()=>{};radio.join({},res);return ()=>res.emit('close');}
  radio.start();await tick();
  assert.equal(radio.now().track.id,'1');assert.equal(calls.length,0);
  await radio.advance();assert.equal(calls.length,0);
  const out=join(),out2=join();assert.equal(calls.length,1);
  resolveText({text:'a',japanese:[]});await tick();assert.deepEqual(notes,['2']);assert.deepEqual(spoken,['a']);
  assert.equal(radio.now().introMessage.content,'a');
  out();out2();const again=join();assert.equal(calls.length,1);
  await radio.advance();assert.equal(calls.length,2);again();assert.equal(calls[1].signal.aborted,true);
  resolveText('late');await tick();assert.equal(radio.now().introMessage,null);assert.equal(spoken.length,1);
  await radio.advance();assert.equal(radio.now().track.id,'4');assert.equal(calls.length,2);
  radio.stop();
});

test('take only top ten hot comment texts, not names, profiles or links',async()=>{
  const raw=Array.from({length:14},(_,i)=>({content:`线索${i} https://example.org`,user:{nickname:'private'}}));
  const music={comment_hot:async({limit,type})=>{assert.equal(limit,10);assert.equal(type,0);return {body:{hotComments:raw}};},song_detail:async()=>({}),song_wiki_summary:async()=>({})};
  const ctx=load('song-context',{'./ncm':{getLyric:async()=>({})},'./lyrics':{pairLyrics:()=>[]},NeteaseCloudMusicApi:music});
  const info=await ctx.describe({id:'1'},5);
  assert.equal(info.热评线索.length,10);assert.equal(info.热评线索.at(-1),'线索9');
  assert.doesNotMatch(JSON.stringify(info),/private|example.org/);
});
