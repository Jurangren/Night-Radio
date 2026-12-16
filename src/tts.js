const { ProxyAgent, fetch } = require('undici');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const openai = require('./openai');

const CACHE_DIR = path.join(__dirname, '../cache/tts');
if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

// 设置每次调用时读取 → 改设置页后立即生效（热加载）
const proxyUrl = () => process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
let _dispatcher = null;
let _dispatcherUrl = '';
function dispatcher() {
  const url = proxyUrl();
  if (!url) return undefined;
  if (_dispatcherUrl !== url) {
    try { _dispatcher = new ProxyAgent(url); _dispatcherUrl = url; } catch { return undefined; }
  }
  return _dispatcher;
}

async function synthesize(text, signal) {
  const model = openai.ttsModel();
  const voice = openai.ttsVoice();
  const format = openai.ttsFormat();
  const speed = openai.ttsSpeed();
  const instructions = openai.ttsInstructions();
  const base = openai.ttsBaseUrl();
  const apiKey = openai.ttsApiKey();

  const hash = crypto.createHash('md5')
    .update(`${model}|${voice}|${format}|${speed ?? ''}|${instructions}|${text}`)
    .digest('hex');
  const filePath = path.join(CACHE_DIR, `${hash}.${format}`);

  if (fs.existsSync(filePath)) {
    return `/tts/${hash}.${format}`;
  }

  const body = {
    model,
    input: text,
    voice,
    response_format: format,
  };
  if (Number.isFinite(speed) && speed > 0) body.speed = speed;
  if (instructions) body.instructions = instructions;

  const opts = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
  };
  const d = dispatcher();
  if (d) opts.dispatcher = d;

  const url = `${base}/audio/speech`;
  const response = await fetch(url, opts);

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`TTS failed (${url}): ${response.status} ${response.statusText}${detail ? ` — ${detail.slice(0, 300)}` : ''}`);
  }

  const buf = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(filePath, buf);
  return `/tts/${hash}.${format}`;
}

module.exports = { synthesize };
