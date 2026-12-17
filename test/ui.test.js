const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path');
const base=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(base,'pwa/index.html'),'utf8');
const css=fs.readFileSync(path.join(base,'pwa/style.css'),'utf8');
test('top navigation dock is hover-only and the main content has no header height',()=>{
 assert.match(css,/\.head\s*\{[^}]*position:\s*fixed/);assert.match(css,/\.head\s*\{[^}]*height:\s*22px/);assert.match(css,/\.head:hover #dock\s*\{[^}]*opacity:\s*1/);
 assert.ok(!/<a class="brand"|id="fullscreen"|class="vinyl"|id="viewToggle"|id="btnMenu"|id="i-menu"/.test(html));
 assert.doesNotMatch(css,/#dock\s*\{[^}]*flex-direction:\s*column/);
 assert.match(html,/id="favorite"/);assert.match(html,/id="duckEnabled"/);assert.match(html,/id="duckAmount"/);
 assert.match(html,/id="setTtsVol" min="0" max="300" step="1" value="100"/);assert.match(html,/id="setVol" min="0" max="100"/);assert.ok(html.indexOf('id="setTtsVol"')>html.indexOf('id="setVol"'));
 const dj=html.match(/<section class="dj" id="paneDj">([\s\S]*?)<\/section>/)?.[1]||'';
 assert.match(dj,/id="autoVoice"/);assert.match(dj,/id="djLog"/);
 assert.match(html,/id="autoVoice"[^>]*title="自动朗读已开启，点击关闭"/);
 assert.ok(!/<span>自动朗读<\/span>/.test(dj)&&!/<span>\s*DJ 对话\s*<\/span>/.test(dj));
 assert.doesNotMatch(dj,/class="panel-head"[^>]*>[\s\S]{0,220}<h2>/);
 assert.match(css,/\.views #paneLyrics\s*\{[^}]*background:\s*none[^}]*border:\s*none/);
 assert.match(css,/\.views #paneLyrics :is\(h2,#lyricType\)\s*\{\s*display:none/);
 assert.match(css,/\.views\.no-lyrics:not\(\.expanded\)\s*\{[^}]*minmax\(0,0fr\) minmax\(0,2fr\)/);
});

test('all three panels can expand and restore without a visible heading',()=>{
 const vm = require('node:vm');
 const source = fs.readFileSync(path.join(base,'pwa/app.js'),'utf8');
 const panels = ['paneQueue','paneLyrics','paneDj'].map(id=>{
   const label = html.split(`id="${id}"`)[1].match(/class="enlarge"[^>]*aria-label="([^"]+)"/)[1];
   const btn = {dataset:{},label,getAttribute(k){return this[k];},setAttribute(k,v){this[k]=v;},'aria-label':label};
   return {id,btn};
 });
 const stage={dataset:{}}, cover={setAttribute(){}}, views={classList:{toggle(k,v){views[k]=v;}}};
 const context={phone:{matches:false},S:{focus:'',lyric:[{}]},$$:()=>panels,icon:x=>x,enter(){},syncLyrics(){},matchMedia:()=>({matches:false}),
   $:(k,p)=>({'.enlarge':p?.btn,'.views':views,'#stage':stage,'#coverBtn':cover})[k]};
 vm.runInNewContext(source.slice(source.indexOf('function focusPanel('),source.indexOf('function updateNav(')),context);
 for (const panel of panels) {
   context.focusPanel(panel.id);
   assert.equal(views.expanded,true);
   assert.deepEqual(panels.filter(p=>!p.hidden),[panel]);
   assert.equal(panel.btn['aria-expanded'],'true');
   context.focusPanel(panel.id);
   assert.equal(views.expanded,false);
   assert.ok(panels.every(p=>!p.hidden && p.btn['aria-label']===p.btn.label));
 }
});

test('automatic song boundaries resync the live receiver and media controls stay local',()=>{
 const app=fs.readFileSync(path.join(base,'pwa/app.js'),'utf8');
 assert.match(app,/S\.state\.startedAt !== st\.startedAt/);
 assert.match(app,/String\(S\.state\.track\?\.id \|\| ''\) !== String\(st\.track\?\.id \|\| ''\)/);
 assert.match(app,/if \(trackChanged \|\| broadcastChanged\) receiver\.retune\(\)/);
 assert.doesNotMatch(app,/previoustrack:\(\)=>editQueue\('previous'\)/);
 assert.doesNotMatch(app,/nexttrack:\(\)=>editQueue\('skip'\)/);
 assert.match(app,/session\.setActionHandler\(action,null\)/);
});

test('receiver leaves the live stream unrequested until explicitly connected',()=>{
 const receiver=fs.readFileSync(path.join(base,'pwa/receiver.js'),'utf8');
 assert.match(receiver,/stream\.preload = 'none'/);
 assert.match(receiver,/if \(state === 'on' && !force\) return/);
 assert.match(receiver,/stream\.src = '\/api\/radio\/stream\?t=' \+ Date\.now\(\)/);
});

test('repeated broadcasts retain individual start times and track lengths',()=>{
 const vm=require('node:vm');
 const source=fs.readFileSync(path.join(base,'pwa/app.js'),'utf8');
 const context={icon:()=>'',coverUrl:()=>'',esc:String,fmt:String};
 vm.runInNewContext(source.slice(source.indexOf('function historyItem('),source.indexOf('function renderQueue(')),context);
 const row={song_id:1,song_name:'A',length_sec:203};
 for (const played_at of [1700010000,1700020000]) {
   const item=context.historyItem({...row,played_at});
   const rendered=context.rowHtml(item,0);
   assert.ok(rendered.includes(`datetime="${new Date(played_at*1000).toISOString()}"`));
   assert.match(rendered,/class="q-duration"[^>]*>203<\/span>/);
   assert.match(rendered,/\d\d:\d\d:\d\d<\/time>/);
 }
 assert.equal(context.playTime(undefined),'');
});

test('queue estimates follow broadcast time, not search results or local listening position',()=>{
 const vm=require('node:vm');
 const source=fs.readFileSync(path.join(base,'pwa/app.js'),'utf8');
 const start=new Date(2026,11,17,23,58,0).getTime();
 const state={track:{id:'live',duration:200},duration:120.5,startedAt:start,position:77};
 const queued=[{id:'a',name:'First',duration:135},{id:'b',name:'Last',duration:185}];
 const S={state,queued,qfilter:'',qtab:'queue',history:[],covers:new Map()};
 const list={},context={S,changingQueue:false,$:id=>id==='#qList'?list:{},ensureCovers(){},icon:()=>'',coverUrl:()=>'',esc:String,fmt:String};
 vm.runInNewContext(source.slice(source.indexOf('function historyItem('),source.indexOf('function ensureCovers(')),context);
 const times=()=>[...list.innerHTML.matchAll(/datetime="([^"]+)"/g)].map(m=>Date.parse(m[1])-start);
 context.renderQueue();
 assert.deepEqual(times(),[0,120500,255500]);
 assert.equal(list.innerHTML.match(/>约 /g).length,2);
 assert.ok(list.innerHTML.includes('00:00:00'));
 S.qfilter='last';context.renderQueue();assert.deepEqual(times(),[255500]);
 queued[0].duration=0;context.renderQueue();assert.deepEqual(times(),[360500]);
 S.covers.set('a',{duration:128});context.renderQueue();assert.deepEqual(times(),[248500]);
 queued.reverse();context.renderQueue();assert.deepEqual(times(),[120500]);
 assert.ok(queued.every(item=>!('estimatedAt' in item)));
 S.state={};context.renderQueue();assert.deepEqual(times(),[]);assert.match(list.innerHTML,/待开播/);
});

test('mobile stylesheet is versioned in the offline shell and phone controls reuse existing panels',()=>{
 const href=html.match(/id="phoneStyle"[^>]+href="([^"]+)"/)[1];
 assert.ok(fs.readFileSync(path.join(base,'pwa/sw.js'),'utf8').includes(`'${href}'`));
 const phoneCss=fs.readFileSync(path.join(base,'pwa',href.split('?')[0]),'utf8');
 assert.match(phoneCss,/safe-area-inset-bottom/);
 const controls=html.match(/<nav[^>]*id="panelNav"[^>]*>([\s\S]*?)<\/nav>/)[1];
 const ids=[...controls.matchAll(/aria-controls="(\w+)"/g)].map(m=>m[1]);
 assert.deepEqual(ids,['paneLyrics','paneDj','paneQueue']);
 for(const id of [...ids,'play','qList','lyricsLines','askForm','drawer']) assert.equal(html.split(`id="${id}"`).length,2);
});

test('phone panel changes keep the compact receiver, active control and latest conversation in sync',()=>{
 const vm=require('node:vm');
 const source=fs.readFileSync(path.join(base,'pwa/app.js'),'utf8');
 const buttons=['paneLyrics','paneDj','paneQueue'].map(id=>({getAttribute:()=>id,setAttribute(k,v){this[k]=v;}}));
 const state={focus:'paneDj'},log={scrollHeight:521,scrollTop:0};
 const context={S:state,receiver:{toggleTimer(){}},closeDrawer(){},$$:()=>buttons,$:()=>log,motion:{matches:true}};
 vm.runInNewContext(source.slice(source.indexOf('function syncPhonePanel('),source.indexOf('function updateNav(')),context);
 context.syncPhonePanel();
 assert.deepEqual(buttons.map(b=>b['aria-expanded']),['false','true','false']);
 assert.equal(log.scrollTop,521);
 state.readingHistory=true;log.scrollTop=57;context.syncPhonePanel();assert.equal(log.scrollTop,57);
 state.focus='';context.syncPhonePanel();assert.ok(buttons.every(b=>b['aria-expanded']==='false'));
});
