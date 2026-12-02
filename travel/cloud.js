const path = require('node:path');
const { LocalStore } = require('../lib/local-store');
const { matches, bearer, json, send, service, listen, fail } = require('./http');
const { validEnvelope } = require('./envelope');

function createCloud(directory, syncToken, audit = console.log) {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(syncToken || '')) throw Error('需要随机生成的同步凭证');
  const store = new LocalStore(directory);
  return service(async (req, res) => {
    res.once('finish', () => audit('cloud ' + req.method + ' ' + res.statusCode));
    if (!matches(bearer(req), syncToken)) throw fail(401, '同步认证失败');
    const match = /^\/v2\/objects\/([0-9a-f]{32})$/.exec(req.url);
    if (!match) throw fail(404, '未知对象接口');
    const key = match[1] + '.json';
    if (req.method === 'PUT') {
      const envelope = await json(req);
      if (!validEnvelope(envelope)) throw fail(400, '需要 v2 密文信封');
      await store.put(key, JSON.stringify(envelope));
      return send(res, 200, { stored: true });
    }
    if (req.method === 'GET') {
      let raw;
      try { raw = await store.get(key); }
      catch (e) { if (e.code === 'ENOENT') throw fail(404, '对象不存在'); throw e; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(raw);
    }
    throw fail(405, '不支持的操作');
  });
}
if (require.main === module) {
  (async () => {
    const server = createCloud(process.env.TRAVEL_CLOUD_DIR || path.resolve('data/travel-cloud'), process.env.TRAVEL_SYNC_TOKEN);
    const url = await listen(server, Number(process.env.TRAVEL_CLOUD_PORT ?? 8792));
    if (process.send) {
      process.once('disconnect', () => server.close());
      process.send({ url });
    } else console.log('密文服务 ' + url);
  })().catch(() => { console.error('密文服务启动失败，请检查同步凭证、目录和端口'); process.exitCode = 1; });
}
module.exports = { createCloud };
