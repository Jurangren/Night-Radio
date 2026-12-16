// Keep automatic batches divisible by four: three hearts and one discovery per group.
// A local library row is NOT a heart: sync also imports recent plays and charts.
const ncm = require('./ncm');
const state = require('./state');
const { toSec } = require('./resolve');

function normalize(song) {
  if (!song) return null;
  const id = String(song.song_id ?? song.id ?? '');
  const name = song.song_name || song.name;
  if (!/^\d+$/.test(id) || !name || song.noCopyrightRcmd || song.privilege?.st < 0) return null;
  const artist = song.artist || (song.ar || song.artists || []).map(a=>a.name).join(' / ');
  return { id, name, artist, album: song.al?.name || song.album?.name || (typeof song.album === 'string' ? song.album : ''),
    duration: toSec(song.dt || song.duration) };
}

function choose({liked, candidates, personal, exclude, count, recent}) {
  const used = new Set(exclude);
  const hearts = [], discoveries = [];
  function add(raw, personalized) {
    const song = normalize(raw);
    if (!song || used.has(song.id)) return;
    if (liked.has(song.id)) hearts.push(song);
    else if (personalized) discoveries.push({ ...song, discovery:true });
    else return;
    used.add(song.id);
  }
  for (const song of candidates) add(song,false);
  for (const song of personal) add(song,true);
  // Prefer fresh recommendations over previously aired tracks, retaining provider ranking.
  discoveries.sort((a,b)=>Number(recent.has(a.id))-Number(recent.has(b.id)));
  const groups = Math.min(Math.floor(count/4), Math.floor(hearts.length/3), discoveries.length);
  const songs = [];
  for (let i=0; i<groups; i++) songs.push(...hearts.slice(i*3,i*3+3),discoveries[i]);
  // If either pool has run out, don't invent recommendations or mislabel unknown tracks.
  return songs.length ? songs : (hearts.length ? hearts : discoveries).slice(0,count);
}

async function buildMix(preferred, getExcluded, count = 12) {
  const [liked, daily] = await Promise.all([ncm.likedIds(), ncm.getRecommend(50).catch(()=>[])]);
  const recent = new Set(state.getRecentPlays(100).map(p=>String(p.song_id)));
  const local = state.getRandomFromLibrary(Math.max(80,count*3),[...getExcluded()]);
  const candidates = [...preferred,...local];
  const personal = [...daily];
  const sample = () => choose({liked,candidates,personal,count,recent,exclude:getExcluded()});
  const first = sample();
  const tasks = [];
  const denied = getExcluded();
  const seeds = [...liked].filter(id=>!denied.has(id));
  const start = Math.floor(Math.random()*Math.max(1,seeds.length));
  const rotated = seeds.slice(start).concat(seeds.slice(0,start));
  if (first.filter(s=>!s.discovery).length < count*3/4 && seeds.length) {
    tasks.push(ncm.details(rotated.slice(0,count*2)).then(items=>candidates.push(...items)));
  }
  if (first.filter(s=>s.discovery && !recent.has(s.id)).length < count/4) {
    // Daily recommendations can be exhausted during all-day playback. Branch out from
    // actual favorites, not random popular tracks or the user's unfiltered play history.
    for (const id of rotated.slice(0,3)) tasks.push(ncm.similar(id).then(items=>personal.push(...items)));
  }
  await Promise.allSettled(tasks);
  return sample();
}
module.exports = { choose, buildMix };
