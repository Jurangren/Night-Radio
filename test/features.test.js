const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const base=path.join(__dirname,'..'),read=n=>fs.readFileSync(path.join(base,n),'utf8');
test('each model request includes the current lyric and real song context',async()=>{
 const captures=[];
 const openai={apiKey:()=>'fake',baseUrl:()=>'http://test',chatModel:()=>'fake-model',supportsTemperature:()=>true};
 const stubs={
  './prompts':require('../src/prompts'), './narration':require('../src/narration'),
  './state':{getLibraryStats:()=>({total:0}),getRecentPlays:()=>[],getMessages:()=>[]},
  './weather':{getCurrent:async()=>{throw Error('no key')}}, './account':{buildProfile:async()=>null},
  './song-context':{describe:async()=>({歌名:'X',当前歌词:'沙沙声的雨夜'})}, './openai':openai,
  axios:{post:async(_url,body)=>{captures.push(body);return{data:{choices:[{message:{content:JSON.stringify({say:'好',play:[]})}}]}}}},
  'https-proxy-agent':{HttpsProxyAgent:function(){}},
 };
 const ctx={require:id=>stubs[id]||require(id),module:{exports:{}},__dirname:path.join(base,'src'),process,setTimeout,clearTimeout,console,structuredClone};
 vm.runInNewContext(read('src/claude.js'),ctx);
 ctx.module.exports.setSongProvider(()=>({track:{id:'123',name:'X'},position:33}));
 await ctx.module.exports.think('hello');
 assert.ok(captures.length>0);
 for(const b of captures) assert.ok(b.messages[0].content.includes('沙沙声的雨夜'));
 assert.ok(read('src/radio.js').includes('prepareIntro(slot)'));
 assert.ok(read('server.js').includes("setSongProvider(radio.now)"));
});
test('messages keep second timestamps; favorites call authenticated NetEase action and verify',()=>{
 assert.ok(read('src/state.js').includes('SELECT role, content, created_at, intro_play_id'));
 assert.ok(read('ncm-server/app.js').includes('like:String(liked)'));
 assert.ok(read('src/ncm.js').includes('actual === liked'));
 assert.ok(read('pwa/app.js').includes("toLocaleTimeString('zh-CN'"));
 const nav=read('pwa/index.html');
 assert.ok(nav.indexOf('id="volRange"')>nav.indexOf('id="dock"') && nav.indexOf('id="volRange"')<nav.indexOf('</header>'));
});
test('day axis offers a hover time cursor, zoom spans and explicit estimated endings',()=>{
 const axis=read('pwa/timeline.js'),h=read('pwa/index.html');
 assert.ok(axis.includes('rail.onpointermove')&&axis.includes('rail.onclick')&&axis.includes('estimated:'));
 assert.ok(axis.includes('Math.sign(delta)*span/10'));
 assert.ok(h.includes('id="rail"')&&h.includes('data-hours="6"')&&h.includes('id="hoverTime"'));
});
