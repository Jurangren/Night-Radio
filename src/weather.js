const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');

const API_KEY = process.env.OPENWEATHER_API_KEY;
const CITY = process.env.OPENWEATHER_CITY || 'Huizhou,CN';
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

const huizhou = /^(?:huizhou(?:,cn)?|惠州市?)$/i.test(CITY.trim());

// The public observation for Huizhou, Guangdong. Do not substitute forecasts for measurements.
async function localObservation() {
  const response = await axios.get('https://www.nmc.cn/rest/weather', {
    params: { stationid: 'VDZzQ' }, timeout: 3500, ...axiosOpts,
  });
  const real = response.data?.data?.real;
  const w = real?.weather;
  const published = Date.parse(String(real?.publish_time).replace(' ', 'T') + '+08:00');
  if (real?.station?.province !== '广东省' || real.station.city !== '惠州' ||
      !Number.isFinite(published) || Math.abs(Date.now()-published)>3*3600000 ||
      !Number.isFinite(w?.temperature) || Math.abs(w.temperature)>70) {
    throw new Error('惠州气象站暂无可用实况');
  }
  const info = [w.info,real.wind?.direct].filter(v=>v && v !== '-' && v !== '9999');
  return {
    city:'惠州市', temp:Math.round(w.temperature),
    description:info.join('，') || '天气现象暂无记录',
    feels_like:Number.isFinite(w.feelst) && Math.abs(w.feelst)<90 ? Math.round(w.feelst) : null,
    humidity:Number.isFinite(w.humidity) && w.humidity>=0 && w.humidity<=100 ? w.humidity : null,
    wind:Number.isFinite(real.wind?.speed) && real.wind.speed>=0 && real.wind.speed<120 ? real.wind.speed : null,
    observedAt:real.publish_time, source:'中央气象台',
  };
}

async function openWeather() {
  if (!hasRealKey()) throw new Error('OPENWEATHER_API_KEY 未配置');

  const { data } = await axios.get('https://api.openweathermap.org/data/2.5/weather', {
    params: { q: CITY, appid: API_KEY, units: 'metric', lang: LANG },
    timeout: 5000,
    ...axiosOpts,
  });

  return {
    city: huizhou ? '惠州市' : data.name,
    temp: Math.round(data.main.temp),
    feels_like: Math.round(data.main.feels_like),
    description: data.weather[0].description,
    icon: data.weather[0].icon,
    humidity: data.main.humidity,
    wind: data.wind.speed,
  };
}

let pending;
async function getCurrent() {
  if (_cache && Date.now() - _cacheTime < CACHE_TTL) return _cache;
  if (pending) return pending;
  pending = (async()=>{
    if (!huizhou) return openWeather();
    if (!hasRealKey()) return localObservation();
    return openWeather().catch(localObservation);
  })();
  try {
    _cache = await pending;
    _cacheTime = Date.now();
    return _cache;
  } finally { pending = null; }
}

module.exports = { getCurrent };
