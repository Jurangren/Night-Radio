const crypto = require('crypto');

const PRESET_KEY = '0CoJUm6Qyw8W8jud';
const IV = '0102030405060708';
const PUBLIC_KEY_EXP = '010001';
const MODULUS = '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';

function aesEncrypt(data, key) {
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(IV, 'utf8'));
  return Buffer.concat([cipher.update(Buffer.from(data, 'utf8')), cipher.final()]).toString('base64');
}

function rsaEncrypt(secretKey) {
  const reversed = secretKey.split('').reverse().join('');
  const hexStr = Buffer.from(reversed, 'utf8').toString('hex');
  const base = BigInt('0x' + hexStr);
  const exp = BigInt('0x' + PUBLIC_KEY_EXP);
  const mod = BigInt('0x' + MODULUS);
  return (base ** exp % mod).toString(16).padStart(256, '0');
}

function weapiEncrypt(data) {
  const secretKey = crypto.randomBytes(16).toString('hex').slice(0, 16);
  const params = aesEncrypt(aesEncrypt(JSON.stringify(data), PRESET_KEY), secretKey);
  const encSecKey = rsaEncrypt(secretKey);
  return { params, encSecKey };
}

const LINUX_KEY = 'rFgB&h#%2?^eDg:Q';

function linuxapiEncrypt(data) {
  const text = JSON.stringify(data);
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(LINUX_KEY, 'utf8'), null);
  return Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final()]).toString('hex').toUpperCase();
}

module.exports = { weapiEncrypt, linuxapiEncrypt };
