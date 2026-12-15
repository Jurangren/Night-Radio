const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { weapiEncrypt, linuxapiEncrypt } = require('./crypto');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Referer': 'https://music.163.com/',
  'Content-Type': 'application/x-www-form-urlencoded',
};

const COOKIE_FILE = path.join(__dirname, '../.ncm_cookie');

// 启动时从文件恢复 cookie
let _cookie = (() => {
  try { return fs.readFileSync(COOKIE_FILE, 'utf8').trim(); } catch { return ''; }
})() || process.env.NCM_COOKIE || '';

function setCookie(cookie) {
  _cookie = cookie;
  try { fs.writeFileSync(COOKIE_FILE, cookie, 'utf8'); } catch {}
}
function getCookie() { return _cookie; }

async function weapi(path, data = {}, opts = {}) {
  data.csrf_token = _cookie.match(/(__csrf=)([^;]+)/)?.[2] || '';
  const { params, encSecKey } = weapiEncrypt(data);
  const body = new URLSearchParams({ params, encSecKey });

  const res = await axios.post(`https://music.163.com/weapi${path}`, body.toString(), {
    headers: { ...HEADERS, Cookie: _cookie },
    timeout: 10000,
  });

  // 如果调用方需要拿到 Set-Cookie（如扫码登录）
  if (opts.returnHeaders) {
    return { data: res.data, headers: res.headers };
  }
  return res.data;
}

async function linuxapi(path, data = {}) {
  const eparams = linuxapiEncrypt({ method: 'POST', url: `https://music.163.com/api${path}`, params: data });
  const body = new URLSearchParams({ eparams });
  const res = await axios.post('https://music.163.com/api/linux/forward', body.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
      'Referer': 'https://music.163.com/',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: _cookie,
    },
    timeout: 10000,
  });
  return res.data;
}

module.exports = { weapi, linuxapi, setCookie, getCookie };
