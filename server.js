require('dotenv').config();
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const router = require('./src/router');
const scheduler = require('./src/scheduler');
const radio = require('./src/radio');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'pwa')));
app.use('/tts', express.static(path.join(__dirname, 'cache/tts')));

// WebSocket — 推送 now-playing 状态给 PWA
const clients = new Set();
wss.on('connection', (ws) => {
  clients.add(ws);
  // 新连接立即推送完整的电台状态（正在播什么 + 队列），前端一次对齐
  try {
    ws.send(JSON.stringify({ type: 'radio', data: radio.now() }));
  } catch {}
  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
});

function broadcast(payload) {
  const msg = JSON.stringify(payload);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }
}
global.broadcast = broadcast;

// HTTP API 路由
app.use('/api', router);

// PWA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'pwa/index.html'));
});

const PORT = process.env.PORT || 3000;
require('./src/claude').setSongProvider(radio.now);
scheduler.init();
radio.start();          // 电台服务端自主开播，所有收听端共享节目单

server.listen(PORT, () => {
  console.log(`Tender Night Radio 运行中 → http://localhost:${PORT}`);
});
