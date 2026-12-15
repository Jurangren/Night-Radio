const axios = require('axios');

const APP_ID = process.env.FEISHU_APP_ID;
const APP_SECRET = process.env.FEISHU_APP_SECRET;

let _token = null;
let _tokenExpiry = 0;

async function getAccessToken() {
  if (_token && Date.now() < _tokenExpiry) return _token;

  const { data } = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: APP_ID,
    app_secret: APP_SECRET,
  });

  _token = data.tenant_access_token;
  _tokenExpiry = Date.now() + (data.expire - 60) * 1000;
  return _token;
}

async function getTodayEvents() {
  const token = await getAccessToken();
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfDay = new Date(startOfDay.getTime() + 86400000);

  const { data } = await axios.get('https://open.feishu.cn/open-apis/calendar/v4/calendars/primary/events', {
    headers: { Authorization: `Bearer ${token}` },
    params: {
      start_time: Math.floor(startOfDay.getTime() / 1000),
      end_time: Math.floor(endOfDay.getTime() / 1000),
    }
  });

  return (data.data?.items || []).map(e => ({
    title: e.summary,
    start: e.start_time?.timestamp,
    end: e.end_time?.timestamp,
    location: e.location?.name || '',
  }));
}

module.exports = { getTodayEvents };
