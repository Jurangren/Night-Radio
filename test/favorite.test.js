// The favorites API is the only outbound request. Other dependencies are deterministic stubs.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
test('NetEase heart is written then checked against the server, not flipped optimistically',async()=>{
 process.env.NCM_API_BASE='http://ncm.invalid';
 let liked=false,sets=0,calls=[],desired=true;
 const real=require('axios');const original=real.get; // ncm.js captured the axios object, override with restore
 const axios=require('axios');
 const saved=[axios.get,axios.post];
 axios.post=async(url,body)=>{calls.push(['post',url,body]);assert.equal(body.liked,desired);liked=true;sets++;return{data:{ok:true}}};
 axios.get=async(url)=>{calls.push(['get',url]);return{data:{code:200,ids:liked?[42,123]:[42]}}};
 try{
  delete require.cache[require.resolve('../src/ncm')];
  const ncm=require('../src/ncm');
  assert.equal(await ncm.favorite('123'),false);assert.equal(sets,0);
  assert.equal(await ncm.favorite('123',true),true);assert.equal(sets,1);
  assert.equal(await ncm.favorite('123',true),true);assert.equal(sets,2,'a requested operation is confirmed by reading back');
  desired=false;axios.get=async()=>({data:{code:200,ids:[123]}}); // server silently ignores unlike
  await assert.rejects(ncm.favorite('123',false),/尚未同步/);
  axios.post=async()=>{throw Error('offline')};axios.get=original;
  await assert.rejects(ncm.favorite('123',true));
 }finally{axios.get=saved[0];axios.post=saved[1];delete require.cache[require.resolve('../src/ncm')];}
});
