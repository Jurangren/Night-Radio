const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');

const API_KEY = process.env.OPENWEATHER_API_KEY;
const CITY = process.env.OPENWEATHER_CITY || 'Shanghai';
const LANG = process.env.OPENWEATHER_LANG || 'zh_cn';

const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
const proxyAgent = proxyUrl ? new HttpsProxyAgent(proxyUrl) : undefined;
const axiosOpts = proxyAgent ? { httpsAgent: proxyAgent, proxy: false } : {};

let _cache = null;
let _cacheTime = 0;
const CACHE_TTL = 30 * 60 * 1000; // 30 分钟

function hasRealKey() {
  const k = String(API_KEY || '').trim();
  return !!k && !/^your[_-]/i.test(k) && k !== 'your_openweather_api_key';
}

async function getCurrent() {
  if (_cache && Date.now() - _cacheTime < CACHE_TTL) return _cache;
  if (!hasRealKey()) throw new Error('OPENWEATHER_API_KEY 未配置');

  const { data } = await axios.get('https://api.openweathermap.org/data/2.5/weather', {
    params: { q: CITY, appid: API_KEY, units: 'metric', lang: LANG },
    timeout: 5000,
    ...axiosOpts,
  });

  _cache = {
    city: data.name,
    temp: Math.round(data.main.temp),
    feels_like: Math.round(data.main.feels_like),
    description: data.weather[0].description,
    icon: data.weather[0].icon,
    humidity: data.main.humidity,
    wind: data.wind.speed,
  };
  _cacheTime = Date.now();
  return _cache;
}

module.exports = { getCurrent };
