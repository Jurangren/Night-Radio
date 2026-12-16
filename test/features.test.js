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

test('spoken prompt previews match intro, interactive and scheduled requests; turning off removes the rules',async()=>{
  const overrides = {chat:'自定义聊天',intro:'自定义点评',bilingual:'日语用短句。'};
  let active = true;
  const requests = [];
  function load(file,stubs) {
    const module={exports:{}};
    vm.runInNewContext(read('src/'+file+'.js'),{module,__dirname:path.join(base,'src'),process,console,structuredClone,
      require:id=>stubs[id] || require(id)});
    return module.exports;
  }
  const prompts=load('prompts',{'./settings':{get:k=>k==='japaneseVoice'?active:overrides}});
  const narration=load('narration',{'./prompts':prompts});
  const dj=load('claude',{
    './prompts':prompts,'./narration':narration,'./state':{getMessages:()=>[],getLibraryStats:()=>({total:0})},
    './weather':{getCurrent:async()=>null},'./account':{buildProfile:async()=>null},'./song-context':{describe:async track=>({热评线索:Array.from({length:10},(_,i)=>`${track.id} 的热评 ${i+1}`)})},
    './openai':{apiKey:()=>'fake',baseUrl:()=>'http://test',chatModel:()=>'test',supportsTemperature:()=>true},
    'https-proxy-agent':{HttpsProxyAgent:function(){}},axios:{post:async(_,payload)=>{
      requests.push(payload);
      const say=active?'{晚安。}<おやすみ。>':'晚安。';
      const content=payload.tools?JSON.stringify({say,play:[]}):say;
      return {data:{choices:[{message:{content}}]}};
    }},
  });
  dj.setSongProvider(()=>({track:{id:'current'}}));
  for (active of [true,false]) {
    const rows=prompts.list();
    const rules=rows.find(r=>r.id==='intro').voiceRules;
    assert.equal(!!rules,active);
    if(active) assert.ok(rules.includes(overrides.bilingual) && rules.includes('{第一句中文}<对应日文>'));
    for(const row of rows){
      if(['chat','persona','queue','morning','hourly'].includes(row.id))assert.equal(row.voiceRules,rules);
      if(['mood','routines','taste','recommend','comments'].includes(row.id))assert.equal(row.voiceRules,'');
    }
    assert.equal(prompts.get('intro'),overrides.intro);
    requests.length=0;
    const intro=await dj.introduce({id:'1'});
    const chat=await dj.think('你好',{queue:[]});
    const regular=await dj.think('请播报');
    assert.equal(requests.length,3);
    for (const result of [intro,chat,regular]) {
      assert.equal(result.say ?? result.text,'晚安。');
      assert.equal(result.japanese.length,active?1:0);
    }
    for(const req of requests){
      const system=req.messages[0].content;
      const clues=req.messages.find(m=>m.content.startsWith('仅供参考的'));
      assert.equal(clues.role,'user');
      const comments=JSON.parse(clues.content.split('：')[1]);
      assert.equal(comments.length,10);
      assert.equal(comments[9],`${req.tools?'current':'1'} 的热评 10`);
      if (active) assert.equal(system.split(rules).length,2);
      else assert.doesNotMatch(JSON.stringify(req),/日语用短句|<日文>|<对应日文>/);
      if(req.tools)assert.equal(req.tools[0].function.parameters.properties.say.description.includes('{中文}<日文>'),active);
    }
  }
});
