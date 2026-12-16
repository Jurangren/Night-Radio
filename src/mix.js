// Keep automatic batches divisible by four: three hearts and one discovery per group.
// A local library row is NOT a heart: sync also imports recent plays and charts.
const ncm = require('./ncm');
const state = require('./state');
const { toSec } = require('./resolve');
const account = require('./account');
const prompts = require('./prompts');
const quiet = require('./quiet');

function normalize(song) {
  if (!song) return null;
  const id = String(song.song_id ?? song.id ?? '');
  const name = song.song_name || song.name;
  if (!/^\d+$/.test(id) || !name || song.noCopyrightRcmd || song.privilege?.st < 0) return null;
  const artist = song.artist || (song.ar || song.artists || []).map(a=>a.name).join(' / ');
  return { id, name, artist, album: song.al?.name || song.album?.name || (typeof song.album === 'string' ? song.album : ''),
    duration: toSec(song.dt || song.duration) };
}

function choose({liked, candidates, personal, exclude, count, known}) {
  const used = new Set(exclude);
  const hearts = [], discoveries = [];
  function add(raw, personalized) {
    const song = normalize(raw);
    if (!song || used.has(song.id)) return;
    if (liked.has(song.id)) hearts.push(song);
    else if (personalized && !known.has(song.id)) discoveries.push({ ...song, discovery:true });
    else return;
    used.add(song.id);
  }
  for (const song of candidates) add(song,false);
  for (const song of personal) add(song,true);
  const groups = Math.min(Math.floor(count/4), Math.floor(hearts.length/3), discoveries.length);
  const songs = [];
  for (let i=0; i<groups; i++) songs.push(...hearts.slice(i*3,i*3+3),discoveries[i]);
  // If either pool has run out, don't invent recommendations or mislabel unknown tracks.
  return songs.length ? songs : (hearts.length ? hearts : discoveries).slice(0,count);
}

async function quietMix({liked,preferred,personal,known,getExcluded,count,frequent}) {
  const excluded=getExcluded();
  const rank = rows=>{
    const unique=new Map();
    for (const raw of rows) {
      const s=normalize(raw);
      if(!s || unique.has(s.id) || excluded.has(s.id)) continue;
      const weight=quiet.score(s,frequent);
      if(weight>=0) unique.set(s.id,{...s,weight});
    }
    return [...unique.values()].sort((a,b)=>b.weight-a.weight);
  };
  const library=state.getRandomFromLibrary(-1,[]);
  const pool=rank([...preferred,...library]);
  const hearts=pool.filter(s=>liked.has(s.id));
  const familiar=hearts.length?hearts:pool;
  const [candidates,...similar]=await Promise.all([
    quiet.instrumentals(familiar,count,ncm),
    ...hearts.slice(0,2).map(s=>ncm.similar(s.id).catch(()=>[])),
  ]);
  if(!candidates.length) return [];
  const fresh=rank([...personal,...similar.flat()]).filter(s=>!liked.has(s.id)&&!known.has(s.id));
  const discoveries=await quiet.instrumentals(fresh,count/4,ncm);
  const mix=choose({liked,candidates,personal:discoveries,known,exclude:getExcluded(),count});
  return mix.length ? mix : candidates.filter(s=>!getExcluded().has(s.id));
}

async function buildMix(preferred, getExcluded, count = 12, at = Date.now()) {
  const [liked,daily,recent,week,allTime]=await Promise.all([
    ncm.likedIds(),ncm.getRecommend(50).catch(()=>[]),account.getRecent(300,4500),
    account.getRecord(1,4500),account.getRecord(0,4500),
  ]);
  const known=state.knownSongIds();
  const frequent=new Set([...week,...allTime].map(s=>s.id));
  for(const id of frequent) known.add(id);
  for(const row of recent) known.add(row.id);
  if (quiet.quietHours(prompts.get('routines'),at)) {
    const calm=await quietMix({liked,preferred,personal:daily,known,getExcluded,count,frequent});
    if(calm.length) return calm;
  }
  const local = state.getRandomFromLibrary(Math.max(80,count*3),[...getExcluded()]);
  const candidates = [...preferred,...local];
  const personal = [...daily];
  const sample = () => choose({liked,candidates,personal,count,known,exclude:getExcluded()});
  const first = sample();
  const tasks = [];
  const denied = getExcluded();
  const seeds = [...liked].filter(id=>!denied.has(id));
  const start = Math.floor(Math.random()*Math.max(1,seeds.length));
  const rotated = seeds.slice(start).concat(seeds.slice(0,start));
  if (first.filter(s=>!s.discovery).length < count*3/4 && seeds.length) {
    tasks.push(ncm.details(rotated.slice(0,count*2)).then(items=>candidates.push(...items)));
  }
  if (first.filter(s=>s.discovery).length < count/4) {
    // Daily recommendations can be exhausted during all-day playback. Branch out from
    // actual favorites, not random popular tracks or the user's unfiltered play history.
    for (const id of rotated.slice(0,3)) tasks.push(ncm.similar(id).then(items=>personal.push(...items)));
  }
  await Promise.allSettled(tasks);
  return sample();
}
module.exports = { choose, buildMix };
