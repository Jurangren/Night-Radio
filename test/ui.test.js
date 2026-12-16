const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path');
const base=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(base,'pwa/index.html'),'utf8');
const css=fs.readFileSync(path.join(base,'pwa/style.css'),'utf8');
test('top navigation dock is hover-only and the main content has no header height',()=>{
 assert.match(css,/\.head\s*\{[^}]*position:\s*fixed/);assert.match(css,/\.head\s*\{[^}]*height:\s*22px/);assert.match(css,/\.head:hover #dock\s*\{[^}]*opacity:\s*1/);
 assert.ok(!/<a class="brand"|id="fullscreen"|class="vinyl"|id="viewToggle"/.test(html));
 assert.match(html,/id="favorite"/);assert.match(html,/id="duckEnabled"/);assert.match(html,/id="duckAmount"/);
 assert.match(css,/\.views\.expanded #paneLyrics\s*\{[^}]*background:\s*none[^}]*border:\s*none/);
 assert.match(css,/\.views\.no-lyrics:not\(\.expanded\)\s*\{[^}]*minmax\(0,0fr\) minmax\(0,2fr\)/);
});
