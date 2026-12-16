const test = require('node:test');
const assert = require('node:assert/strict');
const voice = require('../src/narration');
const {setImmediate:tick} = require('node:timers/promises');

test('bilingual markup renders original text only, without translating track names in prose',()=>{
  const text = '{晚安。}<おやすみ。>\n{明天见！}<また明日！>';
  assert.deepEqual(voice.parse(text),{text:'晚安。明天见！',japanese:['おやすみ。','また明日！']});
  assert.deepEqual(voice.parse('晚安。<おやすみ。>明天见！＜また明日！＞'),voice.parse(text));
  assert.deepEqual(voice.parse('今天听《夏の風》。'),{text:'今天听《夏の風》。',japanese:[]});
  assert.deepEqual(voice.parse('{晚安。}<おやすみ。>{明天见！}'),{text:'晚安。明天见！',japanese:[]});
  assert.deepEqual(voice.parse('晚安<おやすみ>明天见<また明日>'),{text:'晚安。明天见',japanese:['おやすみ','また明日']});
  assert.deepEqual(voice.parse('听<Utopiosphere>吧，1 < 2 也是正常的。'),{text:'听<Utopiosphere>吧，1 < 2 也是正常的。',japanese:[]});
  assert.deepEqual(voice.parse('晚安。<おやすみ。>多出来'),{text:'晚安。多出来',japanese:[]});
  assert.deepEqual(voice.parse('{晚安。}<おやすみ。>{明天见}'),{text:'晚安。明天见',japanese:[]});
});

test('ordinary speech is split at sentence boundaries before TTS and joined safely in display',()=>{
  assert.deepEqual(voice.split('第一句。第二句！'),['第一句。第二句！']);
  const parts=voice.split('第一句。第二句！'+'长'.repeat(1000));
  assert.equal(parts.length,2);assert.ok(parts[0].startsWith('第一句。第二句！'));
  assert.equal(parts.join(''),'第一句。第二句！'+'长'.repeat(1000));
  assert.ok(parts.every(p=>p.length<=550));
});

test('TTS starts concurrently but maintains original sentence order, with a four-request cap',async()=>{
  const jobs=[];
  const urls = voice.synthesize(['a','b','c','d','e'],text=>new Promise(resolve=>jobs.push(()=>resolve(text+'.mp3'))));
  assert.equal(jobs.length,4);
  jobs[2]();await tick();assert.equal(jobs.length,5);
  for(const index of [4,3,1,0]) jobs[index]();
  assert.deepEqual(await urls,['a.mp3','b.mp3','c.mp3','d.mp3','e.mp3']);
});

test('speech lines stay private in persisted intro and chat records, duplicate play is idempotent',()=>{
  const vm=require('node:vm');const fs=require('node:fs');
  const db = require('better-sqlite3')(':memory:');
  try {
    const module={exports:{}};
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/state'),'utf8'),{
      module, __dirname, require:id=>id==='./paths'?{database:':memory:'}:id==='better-sqlite3'?function(){return db;}:require(id),
    });
    const store=module.exports;
    const play=store.addPlay({id:'9',name:'Rain',artist:'A'});
    const entry=store.addIntro(play,'下雨了。',['雨です。']);
    assert.equal(store.addIntro(play,'duplicate').id,entry.id);
    const reply=store.addMessage('assistant','明天见！',undefined,['また明日！']);
    assert.equal(store.getMessages().length,2);
    assert.equal(store.voiceLines(entry.id)[0],'雨です。');assert.equal(store.voiceLines(reply)[0],'また明日！');
    assert.doesNotMatch(JSON.stringify(store.getMessages()),/雨です|また明日/);
  }finally{db.close();}
});
