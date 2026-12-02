const fs = require('node:fs');
const path = require('node:path');
const { json, send, service, bearer, matches, fail } = require('./http');

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/agent.js': ['agent.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
function createDevice(getVault, ownerToken) {
  return service(async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      throw fail(403, '仅允许本机控制台请求');
    }
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Frame-Options', 'DENY');
    const asset = Object.hasOwn(assets, req.url) && assets[req.url];
    if (req.method === 'GET' && asset) {
      res.writeHead(200, { 'Content-Type': asset[1] });
      return res.end(fs.readFileSync(path.join(__dirname, 'ui', asset[0])));
    }
    const vault = getVault();
    if (!vault) throw fail(503, '保险库正在启动');
    const auth = bearer(req);
    if (req.url.startsWith('/control/')) {
      if (!matches(auth, ownerToken)) throw fail(401, '请从启动终端打开个人控制台');
      if (req.url === '/control/cloud-agent' && req.method === 'GET') {
        return send(res, 200, vault.cloudAgent?.status() || { configured: false });
      }
      if (req.url === '/control/grants' && req.method === 'GET') return send(res, 200, vault.permissions());
      if (req.method === 'POST') {
        const data = await json(req);
        if (req.url === '/control/cloud-agent') {
          if (!vault.cloudAgent) throw fail(404, '尚未配对云端助手');
          return send(res, 200, vault.cloudAgent.grant(data.enabled, data.identity));
        }
        if (req.url === '/control/grants') return send(res, 200, vault.grant(data.agent, data.operation, data.enabled));
        if (req.url === '/control/session') return send(res, 200, { credential: vault.session(data.agent) });
      }
    }
    if (req.method === 'POST' && (req.url === '/agent/remember' || req.url === '/agent/recall')) {
      const data = await json(req);
      const result = req.url === '/agent/remember' ? await vault.remember(auth, data.type, data.value) : await vault.recall(auth, data.type);
      return send(res, 200, result);
    }
    throw fail(404, '未知接口');
  });
}
module.exports = { createDevice };
