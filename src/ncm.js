const axios = require('axios');
const state = require('./state');

const BASE = process.env.NCM_API_BASE || 'http://localhost:3001';

// 先在本地曲库搜索，再联 NCM 补充
async function search(keyword, limit = 5) {
  // 1. 先搜本地曲库
  const local = state.searchLibrary(keyword, limit, 0);
  if (local.total > 0) {
    return local.songs.map(s => ({
      id: String(s.song_id),
      name: s.song_name,
      artist: s.artist,
      album: s.album,
      duration: s.duration || '',
      source: 'library',
    }));
  }

  // 2. 本地没有，走 NCM 搜索
  try {
    const { data } = await axios.get(`${BASE}/search`, {
      params: { keywords: keyword, limit, type: 1 }
    });
    const songs = data.result?.songs || [];
    return songs.map(s => ({
      id: String(s.id),
      name: s.name,
      artist: s.artist || s.artists?.map(a => a.name).join(' / ') || (s.ar || []).map(a => a.name).join(' / ') || '',
      album: s.album?.name || s.album || s.al?.name || '',
      duration: s.duration || s.dt || '',
      source: 'ncm',
    }));
  } catch (err) {
    console.error('[NCM search]', err.message);
    return [];
  }
}

// 在本地曲库中精确查找
function lookupLocal(keyword) {
  const result = state.searchLibrary(keyword, 10, 0);
  return result.songs.map(s => ({
    id: String(s.song_id),
    name: s.song_name,
    artist: s.artist,
    album: s.album,
    duration: s.duration || '',
    source: 'library',
  }));
}

// level 默认 lossless（无损），代理层会从高到低逐级回退到可用音质
async function getSongUrl(songId, level = 'lossless') {
  const { data } = await axios.get(`${BASE}/song/url/v1`, {
    params: { id: songId, level }, timeout: 12000,
  });
  const item = data.data?.[0];
  if (!item?.url) throw new Error(`无法获取歌曲链接：${songId}`);
  return item.url;
}

async function getLyric(songId) {
  const { data } = await axios.get(`${BASE}/lyric`, { params: { id: songId } });
  return { lyric: data.lrc?.lyric || '', translation: data.tlyric?.lyric || '' };
}

async function getRecommend() {
  const { data } = await axios.get(`${BASE}/recommend/songs`);
  const songs = data.data?.dailySongs || [];
  return songs.slice(0, 10).map(s => ({
    id: String(s.id),
    name: s.name,
    artist: s.ar?.map(a => a.name).join(' / ') || '',
    album: s.al?.name || '',
    duration: s.dt ? Math.round(s.dt / 1000) : 0,
  }));
}

module.exports = { search, getSongUrl, getLyric, getRecommend, lookupLocal };
