// 统一读取配置：聊天与 TTS 是两套独立的 OpenAI 风格端点（base URL / key / model 都分开）。
// 优先级：设置页（runtime.json）> .env > 默认值。改设置页立即生效（热加载，无需重启）。
const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

let settings = null;
try { settings = require('./settings'); } catch { /* 单独 require 时容错 */ }

function trim(v) {
  return (v || '').trim();
}

function normalizeBase(url) {
  return trim(url).replace(/\/+$/, '');
}

function pick(key, envNames, def = '') {
  if (settings) {
    const v = settings.get(key, '');
    if (trim(String(v || ''))) return trim(String(v));
  }
  for (const name of envNames) {
    const v = trim(process.env[name]);
    if (v) return v;
  }
  return def;
}

// ── 对话 / 选歌 ──
function apiKey() {
  return pick('chatApiKey', ['OPENAI_CHAT_API_KEY', 'OPENAI_API_KEY']);
}

function baseUrl() {
  return normalizeBase(pick('chatBaseUrl', ['OPENAI_CHAT_BASE_URL', 'OPENAI_BASE_URL'])) || DEFAULT_BASE_URL;
}

function chatModel() {
  return pick('chatModel', ['OPENAI_CHAT_MODEL'], 'gpt-4o-mini');
}

// ── 语音合成（独立端点）──
function ttsApiKey() {
  return pick('ttsApiKey', ['OPENAI_TTS_API_KEY', 'OPENAI_API_KEY']);
}

function ttsBaseUrl() {
  return normalizeBase(pick('ttsBaseUrl', ['OPENAI_TTS_BASE_URL', 'OPENAI_BASE_URL'])) || DEFAULT_BASE_URL;
}

function ttsModel() {
  return pick('ttsModel', ['OPENAI_TTS_MODEL'], 'gpt-4o-mini-tts');
}

function ttsVoice() {
  return pick('ttsVoice', ['OPENAI_TTS_VOICE'], 'alloy');
}

function ttsFormat() {
  return pick('ttsFormat', ['OPENAI_TTS_FORMAT'], 'mp3').toLowerCase();
}

function ttsSpeed() {
  const raw = pick('ttsSpeed', ['OPENAI_TTS_SPEED'], '');
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function ttsInstructions() {
  return pick('ttsInstructions', ['OPENAI_TTS_INSTRUCTIONS'], '');
}

// 某些模型（o 系列 / gpt-5 系列）不接受非默认 temperature
function supportsTemperature(model) {
  return !/^(o\d|gpt-5|gpt-4\.1)/i.test(String(model || ''));
}

module.exports = {
  apiKey, baseUrl, chatModel,
  ttsApiKey, ttsBaseUrl, ttsModel, ttsVoice, ttsFormat, ttsSpeed, ttsInstructions,
  supportsTemperature,
};
