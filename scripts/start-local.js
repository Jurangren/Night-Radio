// 跨平台本地启动：NCM 代理（默认 3001）+ 电台主服务（默认 3002）。
// 用法：npm run start:local  （Ctrl+C 同时停掉两个服务）
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const logs = require('../src/paths').logs;
fs.mkdirSync(logs, { recursive: true });

function loadEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const envFile = loadEnv();
const env = {
  ...process.env,
  PORT: process.env.PORT || envFile.PORT || '3002',
  NCM_PORT: process.env.NCM_PORT || envFile.NCM_PORT || '3001',
  NCM_API_BASE: process.env.NCM_API_BASE || envFile.NCM_API_BASE || 'http://127.0.0.1:3001',
};
const NO_PROXY = [env.NO_PROXY, 'localhost', '127.0.0.1', '::1', '.local'].filter(Boolean).join(',');
env.NO_PROXY = env.no_proxy = NO_PROXY;

const procs = [];

function run(name, script) {
  const out = fs.createWriteStream(path.join(logs, `${name}.log`), { flags: 'a' });
  const child = spawn(process.execPath, [script], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const pipe = (stream, tag) => stream.on('data', d => {
    const text = d.toString();
    out.write(text);
    for (const line of text.split(/\r?\n/)) if (line.trim()) console.log(`[${tag}] ${line}`);
  });
  pipe(child.stdout, name);
  pipe(child.stderr, name);
  child.on('exit', (code, sig) => {
    console.log(`[${name}] 退出 code=${code} signal=${sig || ''}`);
    if (!stopping) shutdown(code || 1);
  });
  procs.push(child);
  return child;
}

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) { try { p.kill(); } catch {} }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log(`Tender Night Radio 本地启动：NCM :${env.NCM_PORT} → 主服务 :${env.PORT}`);
console.log(`日志目录：${logs}`);
run('ncm', 'ncm-server/app.js');
setTimeout(() => run('app', 'server.js'), 1200);
