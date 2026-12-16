const schedule = require('node-schedule');
const prompts = require('./prompts');
const narration = require('./narration');
const claude = require('./claude');
const tts = require('./tts');
const feishu = require('./feishu');
const weather = require('./weather');
const state = require('./state');

async function morningBriefing() {
  if (!require('./radio').hasListeners()) return;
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

    const prompt = `${prompts.get('morning')}\n今天的日程：${eventsStr}。${weatherStr}`;
    const response = await claude.think(prompt);
    state.addMessage('user', prompt);
    state.addMessage('assistant', response.say || '',undefined,response.japanese);

    if (response.say && require('./radio').hasListeners()) {
      const urls = await narration.synthesize(response.japanese?.length ? response.japanese : [response.say],tts.synthesize);
      const audioUrl = urls[0];
      global.broadcast({ type: 'briefing', say: response.say, audio: audioUrl, urls, play: response.play || [] });
    }
  } catch (err) {
    console.error('[Scheduler] 早间播报失败:', err.message);
  }
}

async function hourlyMoodCheck() {
  if (!require('./radio').hasListeners()) return;
  console.log('[Scheduler] 小时情绪检查');
  try {
    const recentPlays = state.getRecentPlays(5);
    if (!recentPlays.length) return;
    const prompt = `${prompts.get('hourly')}\n最近播放了：${recentPlays.map(p=>p.song_name).join('、')}`;
    const response = await claude.think(prompt);
    if (response.say && require('./radio').hasListeners()) {
      const urls = await narration.synthesize(response.japanese?.length ? response.japanese : [response.say],tts.synthesize);
      const audioUrl = urls[0];
      global.broadcast({ type: 'suggest', say: response.say, audio: audioUrl, urls, play: response.play || [] });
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
