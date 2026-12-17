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
  const {choose}=load('mix',{'./ncm':{},'./state':{},'./resolve':{toSec:Number},'./account':{},'./prompts':{},'./quiet':{}});
  const liked=new Set(songs.slice(0,12).map(s=>s.id));
  const result=choose({liked,candidates:songs,personal:[songs[2],...songs.slice(13),songs[13]],
    exclude:new Set(['1','15']),known:new Set(['14']),count:12});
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

test('failed AI commentary stays silent instead of creating a placeholder intro',async()=>{
  const notes=[],spoken=[],calls=[];let resolveText;
  const radio=load('radio',{
    './broadcast-audio':{begin:()=>({bytes:1,dispose(){}}),deliver:async()=>new Promise(()=>{})},
    './state':{setNowPlaying(){},addPlay:s=>s.id,endPlay(){},addIntro(id,content){notes.push({id,content});return {intro_play_id:id,content};}},
    './queue':{},'./ncm':{getSongUrl:async()=>'/mock'},'./settings':{get:(k,_,v)=>v},
    './claude':{introduce:(track,signal)=>{calls.push(track.id);return new Promise(r=>{resolveText=r;});}},
    './tts':{synthesize:async text=>{spoken.push(text);return '/voice';}},'./resolve':{toSec:Number},
    './narration':require('../src/narration'), './mix':{buildMix:async()=>songs},
  });
  function join(){const res=new EventEmitter();res.writeHead=()=>{};radio.join({},res);return ()=>res.emit('close');}
  radio.start();await tick();const close=join();assert.equal(calls.length,1);
  resolveText(null);await tick();await tick();
  assert.deepEqual(notes,[]);assert.deepEqual(spoken,[]);assert.equal(radio.now().introMessage,null);
  close();radio.stop();
});

test('take only top ten hot comment texts, not names, profiles or links',async()=>{
  const raw=Array.from({length:14},(_,i)=>({content:`线索${i} https://example.org`,user:{nickname:'private'}}));
  const music={comment_hot:async({limit,type})=>{assert.equal(limit,10);assert.equal(type,0);return {body:{hotComments:raw}};},song_detail:async()=>({}),song_wiki_summary:async()=>({})};
  const ctx=load('song-context',{'./ncm':{getLyric:async()=>({})},'./lyrics':{pairLyrics:()=>[]},NeteaseCloudMusicApi:music});
  const info=await ctx.describe({id:'1'},5);
  assert.equal(info.热评线索.length,10);assert.equal(info.热评线索.at(-1),'线索9');
  assert.doesNotMatch(JSON.stringify(info),/private|example.org/);
});

test('discovery slots exclude history even when daily recommendations are exhausted',async()=>{
  const liked=new Set(songs.slice(0,12).map(s=>s.id));
  const {buildMix}=load('mix',{
    './ncm':{likedIds:async()=>liked,getRecommend:async()=>songs.slice(12,17),similar:async()=>songs.slice(17)},
    './state':{knownSongIds:()=>new Set(['13','14']),getRandomFromLibrary:()=>songs.slice(0,12)},
    './account':{getRecent:async()=>[songs[14]],getRecord:async type=>[songs[15+type]]},
    './resolve':{toSec:Number},'./prompts':{get:()=>''},'./quiet':require('../src/quiet'),
  });
  const result=await buildMix([],()=>new Set());
  assert.equal(result.length,12);
  assert.deepEqual(Array.from(result.filter(s=>s.discovery),s=>s.id),['18','19','20']);
  assert.ok(result.every((s,i)=>liked.has(s.id)===(i%4!==3)));
});

test('quiet time uses editable Beijing intervals, verified instrumentals and familiar albums',async()=>{
  const quiet=require('../src/quiet');
  const rules='## 固定安静时段\n00:00–08:00、13:00–14:15，Galgame 纯音乐';
  for(const [hm,on] of Object.entries({'00:00':true,'07:59':true,'08:00':false,'12:59':false,'13:00':true,'14:14':true,'14:15':false,'23:59':false})) {
    assert.equal(quiet.quietHours(rules,Date.parse(`2026-12-16T${hm}:00+08:00`)),on,hm);
  }
  assert.equal(quiet.quietHours('',Date.parse('2026-12-16T13:00:00+08:00')),false);
  const album='CLANNAD Original Soundtrack', frequent=new Set(['10']);
  assert.ok(quiet.score({id:'10',name:'Piano',album},frequent)>quiet.score({id:'11',name:'Piano',album},frequent));
  assert.equal(quiet.score({name:'Battle Theme',album},frequent),-1);
  assert.equal(quiet.score({name:'Piano',album:'TVアニメ CLANNAD'},frequent),-1);
  const result=await quiet.instrumentals(songs.slice(0,4),4,{getLyric:async id=>{
    if(id==='4')throw Error('timeout');
    return {lyric:id==='1'?'[00:00]纯音乐，请欣赏':id==='2'?'这是歌词':''};
  }});
  assert.deepEqual(result.map(s=>s.id),['1']);
});

test('work and scene credits and translated track name survive NetEase metadata parsing',async()=>{
  const music={comment_hot:async()=>({}),song_detail:async()=>({body:{songs:[{tns:['译名'],alia:['场景曲']}]}}),
    song_wiki_summary:async()=>({body:{data:{blocks:[{code:'SONG_PLAY_ABOUT_SONG_BASIC',creatives:[{
      uiElement:{mainTitle:{title:'影视节目'}},resources:[{uiElement:{mainTitle:{title:'游戏《示例》场景音乐'}}}],
    }]}]}}})};
  const ctx=load('song-context',{'./ncm':{getLyric:async()=>({})},'./lyrics':{pairLyrics:()=>[]},NeteaseCloudMusicApi:music});
  const info=(await ctx.describe({id:'11'})).网易云资料;
  assert.equal(info.影视节目[0],'游戏《示例》场景音乐');assert.equal(info.译名[0],'译名');
});
