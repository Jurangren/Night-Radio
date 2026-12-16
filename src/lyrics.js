// LRC timestamps refer to the original audio, not to the line number of a translation.
function parse(text) {
  const result = [];
  const offset = Number(String(text).match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0);
  for (const line of String(text || '').split('\n')) {
    const stamps = [...line.matchAll(/\[(\d{1,3}):(\d\d)(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const last = stamps[stamps.length-1];
    const content = line.slice(last.index + last[0].length).trim();
    const marker = content.replace(/[\s，。！？!,.、~～【】（）()\[\]：:♪♫-]/g,'');
    if (/^(?:纯音乐(?:请欣赏)?|纯音乐作品请欣赏|此歌曲为纯音乐请欣赏|暂无歌词|无歌词|该歌曲暂无歌词|instrumental|no lyrics)$/i.test(marker)) continue;
    if (!content || /^(作词|作曲|编曲|制作人?|出品|监制|词|曲|混音|母带|吉他|贝斯|鼓|键盘|和声|录音|发行)\s*[:：]/.test(content)) continue;
    for (const [,m,s,f=''] of stamps) {
      const ms = (Number(m)*60+Number(s))*1000 + Number(f.padEnd(3,'0')) - offset;
      result.push({ ms: Math.max(ms,0), text: content });
    }
  }
  return result.sort((a,b) => a.ms-b.ms);
}

function pairLyrics(original, translated) {
  const lines = parse(original);
  const translations = parse(translated);
  // Reserve exact pairs first; a nearby missing line must not steal someone else's text.
  const matches = new Map();
  const used = new Set();
  for (const tolerance of [0, 350]) {
    for (const line of lines) {
      if (matches.has(line)) continue;
      let best, distance = tolerance+1;
      for (const candidate of translations) {
        if (candidate.ms > line.ms+tolerance) break;
        const diff = Math.abs(candidate.ms-line.ms);
        if (diff < distance && !used.has(candidate)) { best = candidate; distance = diff; }
      }
      if (best) { used.add(best); matches.set(line, best.text); }
    }
  }
  return lines.map(line => ({
    t: line.ms/1000, text: line.text,
    translation: matches.get(line) === line.text ? '' : matches.get(line) || '',
  }));
}
module.exports = { pairLyrics };
