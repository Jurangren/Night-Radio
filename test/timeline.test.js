const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

// Only the station API is exercised. No credentials, model calls or persistent playback data.
test('daily timeline includes all plays in local time even past the recent-history limit', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  try {
    const api = {};
    vm.runInNewContext(readFileSync(require.resolve('../src/state'),'utf8'), {
      module:api, __dirname:__dirname, require:id => id==='./paths'?{database:':memory:'}:id==='better-sqlite3' ? function(){ return db; } : require(id),
    });
    const insert = db.prepare('INSERT INTO plays (song_id,played_at) VALUES (?,?)');
    const midnight = new Date(2026,11,16).getTime()/1000;
    insert.run('before',midnight-1);
    for (let i=0;i<345;i++) insert.run('replay',midnight+i);
    insert.run('last',midnight+86399);insert.run('after',midnight+86400);
    const rows=api.exports.playsOn('2026-12-16');
    assert.equal(rows.length,346);
    assert.equal(rows[0].time,'00:00:00');assert.equal(rows.at(-1).time,'23:59:59');
    assert.equal(api.exports.playsOn('2026-02-30'),null);
    assert.equal(api.exports.playsOn('2026-12-13').length,0);
  } finally {db.close()}
});
