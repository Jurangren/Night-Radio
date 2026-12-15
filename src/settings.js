// 运行时设置中心：前端设置页改这里，立即生效（热加载），并跨进程共享。
// 存成 runtime.json，主服务与 ncm-server 都读同一份；不重启即可切换音质 / 模型 / TTS 等。
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../runtime.json');

const DEFAULTS = {
  // 音质：jymaster(超清母带) → hires → lossless(无损) → exhigh(320k) → higher(192k) → standard(128k)
  quality: 'lossless',
  // 对话模型
  chatBaseUrl: '',
  chatApiKey: '',
  chatModel: '',
  // TTS
  ttsBaseUrl: '',
  ttsApiKey: '',
  ttsModel: '',
  ttsVoice: '',
  ttsFormat: '',
  ttsSpeed: '',
  ttsInstructions: '',
  // 电台
  autoFillMin: 4,
  autoFill: true,   // 队列快空时自动补货
  speak: true,      // DJ 播报前是否用 TTS 念出来
};

// 前端只允许改这些
const EDITABLE = Object.keys(DEFAULTS);

let _cache = null;

function read() {
  if (_cache) return _cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    _cache = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  } catch {
    _cache = { ...DEFAULTS };
  }
  return _cache;
}

function write(cfg) {
  _cache = cfg;
  try { fs.writeFileSync(FILE, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) {
    console.warn('[settings] 写入失败：', e.message);
  }
}

function all() {
  const cfg = read();
  // 空串表示「用 .env 里配置的值」，方便设置页展示
  const out = {};
  for (const k of EDITABLE) out[k] = cfg[k];
  return out;
}

// 取设置值，空值回退到环境变量 / 默认
function get(key, envFallback, def = '') {
  const cfg = read();
  const v = cfg[key];
  if (v !== undefined && v !== null && String(v).trim() !== '') return typeof v === 'string' ? v.trim() : v;
  const env = envFallback ? (process.env[envFallback] || '').trim() : '';
  return env || def;
}

function set(patch = {}) {
  const cfg = { ...read() };
  for (const k of Object.keys(patch)) {
    if (!EDITABLE.includes(k)) continue;
    const v = patch[k];
    cfg[k] = typeof v === 'string' ? v.trim() : v;
  }
  write(cfg);
  return all();
}

function reload() {
  _cache = null;
  return read();
}

module.exports = { all, get, set, reload, EDITABLE, DEFAULTS, FILE };
