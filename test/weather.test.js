const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function weatherFixture(env, get) {
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/weather'),'utf8'),{
    module, process:{env}, require:id=>id==='axios'?{get}:require(id),
  });
  return module.exports;
}
function observation(city='惠州',age=0) {
  const at = new Date(Date.now()+8*3600000-age).toISOString().slice(0,16).replace('T',' ');
  return {data:{data:{real:{station:{city,province:'广东省'},publish_time:at,
    weather:{temperature:18.2,feelst:9999,humidity:75,info:'-'},wind:{direct:'东北风',speed:2.1}}}}};
}

test('Huizhou: no key needed, coalesces concurrent requests and drops missing observations',async()=>{
  let calls=0;
  const api=weatherFixture({},async(url,{params})=>{
    calls++;assert.equal(url,'https://www.nmc.cn/rest/weather');assert.equal(params.stationid,'VDZzQ');
    return observation();
  });
  const [a,b]=await Promise.all([api.getCurrent(),api.getCurrent()]);
  assert.equal(a,b);assert.equal(a,await api.getCurrent());assert.equal(calls,1);
  assert.equal(a.city,'惠州市');assert.equal(a.temp,18);assert.equal(a.feels_like,null);
  assert.equal(a.description,'东北风');assert.equal(a.wind,2.1);
});

test('weather never labels stale or wrong-city data as current Huizhou weather',async()=>{
  for(const value of [observation('佛山'),observation('惠州',5*3600000)]) {
    await assert.rejects(weatherFixture({},async()=>value).getCurrent(),/暂无可用实况/);
  }
  await assert.rejects(weatherFixture({OPENWEATHER_CITY:'Shanghai'},async()=>observation()).getCurrent(),/未配置/);
});

test('Huizhou falls back to station observations if the configured provider fails',async()=>{
  const api=weatherFixture({OPENWEATHER_CITY:'Huizhou,CN',OPENWEATHER_API_KEY:'test'},async(url,{params})=>{
    if(params.q)throw Error('provider unavailable');
    return observation();
  });
  assert.equal((await api.getCurrent()).city,'惠州市');
});
