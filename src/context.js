const fs = require('fs');
const path = require('path');
const state = require('./state');
const weather = require('./weather');

const USER_DIR = path.join(__dirname, '../user');
const PERSONA_PATH = path.join(__dirname, '../prompts/dj/persona.md');

function readFile(filePath) {
  try { return fs.readFileSync(filePath, 'utf-8'); }
  catch { return ''; }
}

async function buildSystemPrompt() {
  const persona = readFile(PERSONA_PATH);
  const taste = readFile(path.join(USER_DIR, 'taste.md'));
  const routines = readFile(path.join(USER_DIR, 'routines.md'));
  const moodRules = readFile(path.join(USER_DIR, 'mood-rules.md'));

  // 环境注入
  const now = new Date();
  const timeStr = now.toLocaleString('zh-CN', { hour12: false });
  const hour = now.getHours();
  const period = hour < 6 ? '深夜' : hour < 12 ? '上午' : hour < 18 ? '下午' : '晚上';

  let weatherStr = '';
  try {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000));
    const w = await Promise.race([weather.getCurrent(), timeout]);
    weatherStr = `天气：${w.description}，${w.temp}°C，${w.city}`;
  } catch { weatherStr = '天气信息暂时无法获取'; }

  // 播放历史摘要
  const recentPlays = state.getRecentPlays(10);
  const playsStr = recentPlays.length
    ? recentPlays.map(p => `${p.song_name} - ${p.artist}`).join('、')
    : '暂无播放记录';

  return [
    persona,
    `## 用户品味\n${taste}`,
    `## 用户作息习惯\n${routines}`,
    `## 情绪规则\n${moodRules}`,
    `## 当前环境\n时间：${timeStr}（${period}）\n${weatherStr}`,
    `## 最近播放\n${playsStr}`,
  ].filter(Boolean).join('\n\n---\n\n');
}

function buildMessages(history, userInput) {
  return [
    ...history,
    { role: 'user', content: userInput }
  ];
}

module.exports = { buildSystemPrompt, buildMessages };
