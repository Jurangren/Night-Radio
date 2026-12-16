// Keep local installations in place; container processes share one writable volume.
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(process.env.RADIO_DATA_DIR || path.join(__dirname,'..'));
if (process.env.RADIO_DATA_DIR) fs.mkdirSync(root,{recursive:true});
module.exports = {
  database: path.join(root,'tim.db'),
  settings: path.join(root,'runtime.json'),
  cookie: path.join(root,'.ncm_cookie'),
  tts: path.join(root,'cache','tts'),
  logs: path.join(root,'logs'),
};
