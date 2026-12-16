// User-editable prose, separate from the queue command schema and live data.
const fs = require('node:fs');
const path = require('node:path');
const settings = require('./settings');
function note(name) {
  try { return fs.readFileSync(path.join(__dirname,'../user',name),'utf8').trim(); }
  catch { return ''; }
}
const prompts = {
  intro: ['每首歌的开场点评', `像坐在听众身旁分享一首刚好适合现在的歌。只说两三句短话，约 45 到 90 个中文字。
只挑这首歌最值得听的一两个细节：可以从歌词的意象、情绪的转折、作品里的场景或可靠的创作背景切入。用自己的话解释为什么现在放它，允许把理由自然藏在描述里。不要每次使用相同的开场或结尾。
不报资料表，不必念歌名、歌手、年代、专辑，除非它们和你要讲的点有关。不说“接下来播放”“这首歌收录于”，不罗列标签。时间、天气和心情只是可选线索，不要反复揣测听众。资料不足就少说一点，不编故事。
遇到动漫、影视或游戏配乐，具体说清《作品名》、用途和人物。有依据时，点出任务名、角色路线、集数或场景，说清谁为了什么做了什么、音乐在哪一刻响起。用人物行为说明性格，区分角色曲、场景 BGM、片头和片尾。不用抽象比喻代替情节；资料不足就少说，不猜任务名或台词，避开关键剧透。`],
  persona: ['DJ 身份与语气', '你是 Tender Night Radio 的私人电台 DJ。像熟悉音乐的朋友，用自然、简洁的中文交流，不用客服套话。'],
  chat: ['日常对话与点歌', `先回应听众真正的问题。闲聊或讨论当前歌曲时不改变队列。想听歌时优先考虑明确的歌名、艺术家和情绪，再结合实时收听偏好。回答要适合朗读，不背歌单、不假装已经听过没有听到的细节。
聊到歌曲、介绍或推荐音乐时，如果能确认歌曲与动漫、番剧、电影、电视剧或游戏的关联，自然提到《作品名》，有依据时直接说明人物、任务或章节、发生的具体事件与音乐出现的时机。不剧透，不把翻唱、同人曲或剪辑常用曲当成官方原声。热评只能提供线索，不确定时不猜出处。无关的闲聊或单纯调序不必硬扯作品。`],
  queue: ['队列调度', '尊重听众对顺序的明确要求。默认把点播安排在下一首，不打断当前曲目。只有明确要求立即切歌时才切换；有歧义就先问清楚。'],
  recommend: ['自动选歌与补歌', `从给出的候选中选出适合当前时段和听众口味的歌曲。兼顾不同艺术家，避免重复最近播过的歌。考虑前后歌曲的情绪衔接，尽量让人既熟悉又有新鲜感。`],
  comments: ['热评与背景资料', '结合影视节目、别名、译名和专辑辨认作品与版本，热评中的人名、任务和场景只作为待核实的线索。真实的创作背景必须有专辑介绍或歌曲百科佐证，不逐条概述评论，不引用网友原话。'],
  bilingual: ['中文与日语配音', '每句中文对应一句自然、适合电台朗读的日文，意思和语气保持一致。日语用口语短句，不额外添加解释。'],
  morning: ['早间播报', '结合今天的日程和可用的天气信息做一段轻快的早间播报，再推荐几首适合开启新一天的歌。'],
  hourly: ['整点心情推荐', '根据最近播放的音乐，简短地说一句话，再推荐下一首适合此刻的歌。'],
  mood: ['情绪与场景规则', note('mood-rules.md')],
  routines: ['作息与时段', note('routines.md')],
  taste: ['音乐偏好备忘', note('taste.md')],
};
function get(id) {
  if (!Object.hasOwn(prompts,id)) throw new Error('未知提示词');
  return settings.get('promptOverrides','',{})[id] ?? prompts[id][1];
}
// The editor and model use the same suffix. Never persist it in a custom prompt.
const spokenTypes = new Set(['intro','persona','chat','queue','morning','hourly']);
const voiceEnabled = () => settings.get('japaneseVoice','',false) === true;
const protocol = `格式：{第一句中文}<对应日文>{第二句中文}<对应日文>。逐句配对，保留标点，最多 8 对，不加标题、标签或解释。
示例：{天快黑了。}<もうすぐ日が暮れます。>{慢慢听吧。}<ゆっくり聴いてね。>
中文用于显示，日文用于朗读。使用 JSON 或工具时只处理 say，不翻译歌单、ID 或操作指令。`;
function voiceRules(id, active = voiceEnabled()) {
  if (!active) return '';
  if (id === 'bilingual') return protocol;
  return spokenTypes.has(id) ? `${get('bilingual')}\n${protocol}` : '';
}
function list() {
  const active = voiceEnabled();
  return Object.entries(prompts).map(([id,[name,defaultText]])=>({
    id,name,defaultText,text:get(id),voiceRules:voiceRules(id,active),
  }));
}
function save(id,text) {
  if (!Object.hasOwn(prompts,id) || typeof text !== 'string' || text.length > 12000) throw new Error('提示词类型或长度无效');
  const clean = text.trim();
  if (!clean && prompts[id][1]) throw new Error('提示词不能为空');
  settings.setPrompt(id,clean === prompts[id][1] ? null : clean);
}
module.exports = {get,list,save,voiceEnabled,voiceRules};
