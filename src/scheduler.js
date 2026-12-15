const schedule = require('node-schedule');
const claude = require('./claude');
const tts = require('./tts');
const feishu = require('./feishu');
const weather = require('./weather');
const state = require('./state');

async function morningBriefing() {
  console.log('[Scheduler] 早间播报触发');
  try {
    const [events, w] = await Promise.allSettled([
      feishu.getTodayEvents(),
      weather.getCurrent(),
    ]);

    const eventsData = events.status === 'fulfilled' ? events.value : [];
    const weatherData = w.status === 'fulfilled' ? w.value : null;

    const eventsStr = eventsData.length
      ? eventsData.map(e => `${e.title}`).join('、')
      : '今天没有日程';
    const weatherStr = weatherData
      ? `${weatherData.description}，${weatherData.temp}°C`
      : '';

    const prompt = `现在是早上，请做一段早间播报。今天的日程：${eventsStr}。${weatherStr ? `天气：${weatherStr}。` : ''}请推荐几首适合现在心情的歌，用 DJ 风格介绍一下。`;

    const response = await claude.think(prompt);
    state.addMessage('user', prompt);
    state.addMessage('assistant', response.say || '');

    if (response.say) {
      const audioUrl = await tts.synthesize(response.say);
      global.broadcast({ type: 'briefing', say: response.say, audio: audioUrl, play: response.play || [] });
    }
  } catch (err) {
    console.error('[Scheduler] 早间播报失败:', err.message);
  }
}

async function hourlyMoodCheck() {
  console.log('[Scheduler] 小时情绪检查');
  try {
    const recentPlays = state.getRecentPlays(5);
    if (!recentPlays.length) return;
    const prompt = `最近播放了：${recentPlays.map(p => p.song_name).join('、')}。根据这个播放习惯，简短地说一句话，推荐下一首歌。`;
    const response = await claude.think(prompt);
    if (response.say) {
      const audioUrl = await tts.synthesize(response.say);
      global.broadcast({ type: 'suggest', say: response.say, audio: audioUrl, play: response.play || [] });
    }
  } catch (err) {
    console.error('[Scheduler] 情绪检查失败:', err.message);
  }
}

let jobs = [];

function init() {
  // 每天 09:00 早间播报
  jobs.push(schedule.scheduleJob('0 9 * * *', morningBriefing));
  // 每小时整点情绪检查
  jobs.push(schedule.scheduleJob('0 * * * *', hourlyMoodCheck));
  console.log('[Scheduler] 已启动：09:00 早间播报 + 每小时情绪检查');
}

// 设置热加载后重新挂一次定时任务（不重复叠加）
function reload() {
  for (const j of jobs) { try { j.cancel(); } catch {} }
  jobs = [];
  init();
}

module.exports = { init, reload, morningBriefing, hourlyMoodCheck };
