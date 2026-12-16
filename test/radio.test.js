const assert = require('node:assert/strict');
const test = require('node:test');
const { planQueue } = require('../src/queue');
const { pairLyrics } = require('../src/lyrics');
const [current,...q] = ['a','b','c','d'].map(id => ({id,name:id}));
const ids = result => result.queue.map(s=>s.id).join('');
test('move to next, move by position, swap and remove operate on stable song IDs', () => {
  assert.equal(ids(planQueue(current,q,[{type:'next',id:'d'}])), 'dbc');
  assert.equal(ids(planQueue(current,q,[{type:'move',id:'b',position:3},{type:'swap',id:'c',otherId:'d'},{type:'remove',id:'c'}])), 'db');
  assert.equal(ids(planQueue(current,q,[],[q[1],q[1],current,{id:'f',name:'f'}])), 'cfbd');
  assert.equal(ids(planQueue(current,q,[],[q[1],{id:'f',name:'f'}],'append')), 'bcdf');
});
test('no partial updates, stale reference, illegal action, empty skip or double skip', () => {
  for (const action of [{type:'remove',id:'a'}, {type:'move',id:'c',position:0}, {type:'invalid'}, {type:'next',id:'x'}]) {
    assert.throws(()=>planQueue(current,q,[{type:'remove',id:'b'},action]));
  }
  assert.equal(ids({queue:q}),'bcd');
  assert.throws(()=>planQueue(current,[],[{type:'skip'}]));
  assert.throws(()=>planQueue(current,q,[{type:'skip'},{type:'skip'}]));
  assert.equal(planQueue(current,q,[{type:'now',id:'c'}]).immediate,true);
  assert.equal(planQueue(current,q,[{type:'next',id:'c'}]).immediate,false);
});
test('a missing translation does not shift later lines, and repeated sections work', () => {
  const rows = pairLyrics('[00:00.00]作词：A\n[00:01.2]a\n[00:01.45]b\n[00:02][00:05]c','[00:01.450]乙\n[00:02.02][00:05]丙');
  assert.deepEqual(rows.map(r=>r.translation), ['', '乙','丙','丙']);
  assert.deepEqual(rows.map(r=>r.t), [1.2,1.45,2,5]);
  assert.equal(pairLyrics('[00:01]untranslated','')[0].translation,'');
});
