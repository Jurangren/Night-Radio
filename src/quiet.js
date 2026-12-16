// The preference lives in Settings → 作息与时段, not a second, hidden timer.
const clock = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function quietHours(routines, at = Date.now()) {
  const section = routines.split(/^## 固定安静时段/m)[1]?.split(/^## /m)[0] || '';
  if (!/galgame/i.test(section)) return false;
  const minutes = time => { const [h,m] = time.split(':').map(Number); return h*60+m; };
  const now = minutes(clock.format(at));
  for(const [,a,b] of section.matchAll(/(\d\d?:\d\d)\s*[-–—~～至]\s*(\d\d?:\d\d)/g)) {
    const start=minutes(a), end=minutes(b);
    if (start<=end ? now>=start && now<end : now>=start || now<end) return true;
  }
  return false;
}

// Prefer identified game albums over arbitrary tracks tagged OST (film/TV included).
const game = /Summer Pockets|リトルバスターズ|Little Busters|(?:天|虚|殻)ノ少女|Clover Day|恋×シンアイ彼女|終のステラ|夏ノ雨|初恋1\/1|アマツツミ|WHITE ALBUM\s*2|CLANNAD|魔法使いの夜|トリノライン|サクラノ詩|素晴らしき日々|Rewrite|RIDDLE JOKER|Making\*Lovers|蒼の彼方|千恋\*万花|Galgame|ビジュアルノベル/i;
const brisk = /battle|fight|chase|rock ver|remix|vocal|game size|short ver|opening|ending|feat\.|戦闘|激闘|疾走|対決|衝撃|危機|追跡|決戦|緊迫|恐怖|ボーカル|主題歌/i;
function score(song,frequent) {
  if(!game.test(song.album) || /TVアニメ|劇場版|映画|アニメ版/i.test(song.album) || brisk.test(song.name)) return -1;
  const calm = /piano|acoustic|lullaby|gentle|quiet|night|dream|soft|ピアノ|夜|静|夢|穏|微睡|木陰|休息|眠|凪|夕暮|日常|黄昏|星空|月明|優し|子守唄/i.test(song.name);
  return (calm?5:0)+(frequent.has(song.id)?3:0);
}

const checks = new Map();
async function instrumentals(pool, count, ncm) {
  const result=[];
  // A missing lyric response is not proof of an instrumental. Bound request fan-out.
  for(let i=0;i<Math.min(pool.length,count*2) && result.length<count;i+=4) {
    const batch=pool.slice(i,i+4);
    const ok=await Promise.all(batch.map(async s=>{
      if(checks.has(s.id)) return checks.get(s.id);
      try {
        const {lyric,instrumental}=await ncm.getLyric(s.id);
        const pure=instrumental || /纯音乐[，,\s]*请欣赏/.test(lyric);
        if(checks.size>=500) checks.delete(checks.keys().next().value);
        checks.set(s.id,pure);return pure;
      } catch { return false; }
    }));
    result.push(...batch.filter((_,j)=>ok[j]));
  }
  return result.slice(0,count);
}
module.exports={quietHours,score,instrumentals};
