const settings = require('./settings');
const prompts = require('./prompts');
const enabled = () => settings.get('japaneseVoice','',false) === true;
const format = () => `${prompts.get('bilingual')}\n只在回复正文中交替输出 {第一句中文}<对应的日文>{第二句中文}<对应的日文>，保留句末标点，最多 8 对，无其他文字。如果用 JSON 或工具，只有 say 字符串用此格式，play 和 actions 不翻译。`;

// Join the visible Chinese halves without gluing two unpunctuated sentences together.
function joinDisplay(parts) {
  return parts.reduce((out, part) => {
    if (!out) return part;
    return out + (/[。！？!?…~～」』）)\]】.，,；;：:]$/u.test(out) ? '' : '。') + part;
  }, '');
}

function parse(input) {
  const raw = String(input || '').trim();
  const text = raw.replaceAll('＜','<').replaceAll('＞','>').replaceAll('｛','{').replaceAll('｝','}');
  const matches = [...text.matchAll(/<([^<>]*)>/gu)];
  // A plain title or comparison is not protocol. Some gateways only omit Chinese braces.
  const kana = /[\u3041-\u3096\u30a1-\u30fa\u30fc]/u;
  if (!matches.length && !/[{}]/u.test(text)) return {text:raw,japanese:[]};
  if (!/[{}]/u.test(text) && !matches.some(match => kana.test(match[1]))) return {text:raw,japanese:[]};
  const display = [], japanese = [];
  let offset = 0, complete = true;
  const clean = part=>part.replace(/[{}]/g,'').trim();
  for (const match of matches) {
    const zh = clean(text.slice(offset,match.index));
    const ja = match[1].trim();
    if (!zh || !kana.test(ja) || ja.length > 600) complete = false;
    if (zh) display.push(zh);
    if (ja) japanese.push(ja);
    offset = match.index+match[0].length;
  }
  const rest = text.slice(offset);
  const tail = clean(rest.replace(/<[^<>]*$/u,''));
  if (tail) { display.push(tail); complete = false; }
  if (!display.length && text.includes('<')) return {text:raw,japanese:[]};
  return {text:joinDisplay(display),japanese:complete && japanese.length<=8 ? japanese : []};
}

// Long messages fall back to ordinary speech only after Japanese lookup fails.
// Prefer sentence boundaries so a chunk never ends halfway through a sentence.
function split(input, limit = 550) {
  const value = String(input || '').trim();
  const out = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(value.length, start + limit);
    if (end < value.length) {
      const piece = value.slice(start, end);
      const cut = Math.max(...['。','！','？','!','?','\n','.','；',';'].map(ch => piece.lastIndexOf(ch)));
      if (cut >= Math.floor(limit * .55)) end = start + cut + 1;
    }
    const part = value.slice(start, end).trim();
    if (part) out.push(part);
    start = end;
  }
  return out;
}

// The provider can finish in any order, but callers always get sentence order.
async function synthesize(lines, synth, signal) {
  const urls = new Array(lines.length);
  let next = 0;
  async function worker() {
    while (next < lines.length) {
      signal?.throwIfAborted();
      const i = next++;
      urls[i] = await synth(lines[i],signal);
    }
  }
  await Promise.all(Array.from({length:Math.min(4,lines.length)},worker));
  return urls;
}
module.exports = {enabled,format,parse,split,synthesize};
