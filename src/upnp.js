const Client = require('upnp-mediarenderer-client');

const DEVICE_IP = process.env.BOB_DEVICE_IP;

let _client = null;

function getClient() {
  if (!DEVICE_IP) return null;
  if (!_client) {
    // Bang & Olufsen 支持标准 UPnP/DLNA，描述文件路径通常如下
    const descUrl = `http://${DEVICE_IP}:8080/description.xml`;
    _client = new Client(descUrl);
  }
  return _client;
}

async function playUrl(audioUrl) {
  const client = getClient();
  if (!client) return false;

  return new Promise((resolve, reject) => {
    client.load(audioUrl, { autoplay: true, contentType: 'audio/mpeg' }, (err) => {
      if (err) reject(err);
      else resolve(true);
    });
  });
}

async function stop() {
  const client = getClient();
  if (!client) return;
  return new Promise((resolve) => client.stop(resolve));
}

module.exports = { playUrl, stop };
