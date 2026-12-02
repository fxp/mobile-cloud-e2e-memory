const http = require('node:http');
const { randomBytes, timingSafeEqual, createHash } = require('node:crypto');

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}
function token() {
  return randomBytes(32).toString('base64url');
}
function matches(actual, expected) {
  if (!actual || !expected) return false;
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(actual), hash(expected));
}
function bearer(req) {
  return /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.headers.authorization || '')?.[1];
}
async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw fail(415, '需要 JSON');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 8192) throw fail(413, '输入过长');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
    return value;
  } catch { throw fail(400, '无效的 JSON 对象'); }
}
function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function service(handle) {
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try { await handle(req, res); }
    catch (err) {
      if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : '服务暂时不可用' });
      else res.end();
    }
  });
}
function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject).listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve('http://127.0.0.1:' + server.address().port);
    });
  });
}
module.exports = { fail, token, matches, bearer, json, send, service, listen };
