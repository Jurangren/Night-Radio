const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path');
const base=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(base,'pwa/index.html'),'utf8');
const css=fs.readFileSync(path.join(base,'pwa/style.css'),'utf8');
test('top navigation dock is hover-only and the main content has no header height',()=>{
 assert.match(css,/\.head\s*\{[^}]*position:\s*fixed/);assert.match(css,/\.head\s*\{[^}]*height:\s*22px/);assert.match(css,/\.head:hover #dock\s*\{[^}]*opacity:\s*1/);
 assert.ok(!/<a class="brand"|id="fullscreen"|class="vinyl"|id="viewToggle"|id="btnMenu"|id="i-menu"/.test(html));
 assert.doesNotMatch(css,/#dock\s*\{[^}]*flex-direction:\s*column/);
 assert.match(html,/id="favorite"/);assert.match(html,/id="duckEnabled"/);assert.match(html,/id="duckAmount"/);
 assert.match(html,/id="setTtsVol"/);assert.match(html,/id="setVol"/);assert.ok(html.indexOf('id="setTtsVol"')>html.indexOf('id="setVol"'));
 const dj=html.match(/<section class="dj" id="paneDj">([\s\S]*?)<\/section>/)?.[1]||'';
 assert.match(dj,/id="autoVoice"/);assert.match(dj,/id="djLog"/);
 assert.match(html,/id="autoVoice"[^>]*title="自动朗读已开启，点击关闭"/);
 assert.ok(!/<span>自动朗读<\/span>/.test(dj)&&!/<span>\s*DJ 对话\s*<\/span>/.test(dj));
 assert.doesNotMatch(dj,/class="panel-head"[^>]*>[\s\S]{0,220}<h2>/);
 assert.match(css,/\.views #paneLyrics\s*\{[^}]*background:\s*none[^}]*border:\s*none/);
 assert.match(css,/\.views #paneLyrics :is\(h2,#lyricType\)\s*\{\s*display:none/);
 assert.match(css,/\.views\.no-lyrics:not\(\.expanded\)\s*\{[^}]*minmax\(0,0fr\) minmax\(0,2fr\)/);
});
