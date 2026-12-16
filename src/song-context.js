// A single in-flight lookup per song is shared by the lyric panel, the DJ and preloading.
const ncm = require('./ncm');
const { pairLyrics } = require('./lyrics');
const music = require('NeteaseCloudMusicApi');
const cache = new Map();
function memo(key, task) {
  const hit = cache.get(key);
  if (hit?.until > Date.now()) return hit.request;
  if (cache.size >= 120) cache.delete(cache.keys().next().value);
  const entry = { until: Date.now()+3600000 };
  entry.request = task().catch(error => { entry.until = Date.now()+15000; throw error; });
  cache.set(key,entry);
  return entry.request;
}

function bounded(request, ms, fallback) {
  let timer;
  return Promise.race([request.catch(()=>fallback),new Promise(resolve=>{
    timer = setTimeout(()=>resolve(fallback), ms);
  })]).finally(()=>clearTimeout(timer));
}

function lyrics(id) {
  return memo('lrc:'+id, async()=>{
    const {lyric,translation} = await ncm.getLyric(id);
    return { lyric, translation, lines:pairLyrics(lyric,translation) };
  });
}

function facts(id) {
  return memo('about:'+id,async()=>{
    if (!/^\d+$/.test(String(id))) return {};
    const [detail, wiki] = await Promise.all([
      bounded(music.song_detail({ids:String(id)}),1800,null),
      bounded(music.song_wiki_summary({id}),1800,null),
    ]);
    const song = detail?.body?.songs?.[0];
    const data = {};
    if (song?.alia?.length) data.别名 = song.alia.slice(0,3);
    if (song?.tns?.length) data.译名 = song.tns.slice(0,3);
    if (song?.al?.name) data.专辑名 = song.al.name;
    const basics = wiki?.body?.data?.blocks?.find(b=>b.code==='SONG_PLAY_ABOUT_SONG_BASIC');
    for (const field of basics?.creatives || []) {
      const label = field.uiElement?.mainTitle?.title;
      if (!['曲风','推荐标签','语种','BPM','作词','作曲','编曲','影视节目','关联作品','游戏','角色歌','歌曲故事','歌曲介绍'].includes(label)) continue;
      const values = field.resources?.map(r=>r.uiElement?.mainTitle?.title).filter(Boolean).slice(0,5);
      if (values?.length) data[label] = values;
    }
    if (song?.al?.id) {
      const response = await bounded(music.album({id:song.al.id}),1600,null);
      const album = response?.body?.album;
      if (album?.publishTime > 0) data.专辑发行年 = new Date(album.publishTime).getFullYear();
      const summary = String(album?.briefDesc || album?.description || '').replace(/\s+/g,' ').trim();
      if (summary) data.专辑简介 = summary.slice(0,600);
    }
    return data;
  });
}

// Fetch only the text, not usernames, avatars, replies or account identifiers.
async function hotComments(id) {
  if (!/^\d+$/.test(String(id))) return [];
  return memo('hot:'+id,async()=>{
    const r = await music.comment_hot({type:0,id:String(id),limit:10,offset:0});
    return (r.body?.hotComments || []).slice(0,10).map(row=>String(row.content || '')
      .replace(/https?:\/\/\S+|@[\w\u4e00-\u9fff-]+/g,'').replace(/\s+/g,' ').trim().slice(0,450)).filter(Boolean);
  });
}

async function describe(track, position) {
  if (!track?.id) return {状态:'暂无在播歌曲'};
  const [lrc,background,comments] = await Promise.all([
    bounded(lyrics(track.id),2600,null), bounded(facts(track.id),3600,{}),
    bounded(hotComments(track.id),2500,[]),
  ]);
  const result = {歌名:track.name,歌手:track.artist,专辑:track.album,网易云资料:background,热评线索:comments};
  const lines = lrc?.lines || [];
  if (Number.isFinite(position)) {
    result.播放秒数 = Math.floor(position);
    const current = lines.findLast(l=>l.t<=position);
    result.当前歌词 = current?.text || '无';
    if (current?.translation) result.当前译文 = current.translation;
  }
  result.歌词 = lines.length ? lines.map(l=>l.text+(l.translation?' / '+l.translation:'')).join('\n').slice(0,9000)
    : lrc ? '无可用歌词或纯音乐' : '歌词暂不可用';
  return result;
}
module.exports = { lyrics, describe };
