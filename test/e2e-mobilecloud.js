/**
 * 号码认证适配器验收（用本地 mock 上游模拟运营商换号服务）。
 * 证明 AUTH_MODE=mobilecloud 时，前端只传 phone_token，服务端换号后登录。
 *
 * 用法：node test/e2e-mobilecloud.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ecloud-mobilecloud-'));
const MOCK_PORT = 19999;

process.env.DATA_DIR = tmp;
process.env.STORE = 'local';
process.env.AUTH_MODE = 'mobilecloud';
process.env.PHONE_AUTH_URL = `http://127.0.0.1:${MOCK_PORT}/get-mobile`;
process.env.PHONE_AUTH_APPID = 'test-app';
process.env.PHONE_AUTH_APPKEY = 'test-key';
process.env.PORT = '0';

const { createServer } = require('../server');

let passed = 0;
let failed = 0;
function ok(name, cond, detail) {
  if (cond) {
    passed++;
    console.log('PASS:', name);
  } else {
    failed++;
    console.error('FAIL:', name, detail ?? '');
  }
}

async function call(base, method, p, { token, body } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

async function main() {
  // mock 运营商换号服务：只认 mock-token，返回固定手机号
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let token = '';
      try {
        token = JSON.parse(raw || '{}').token;
      } catch {}
      if (token === 'mock-token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ phone: '13900001111' }));
      } else {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'invalid phone token' }));
      }
    });
  });
  await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

  const app = createServer();
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  console.log(`base=${base} mock=${MOCK_PORT}`);

  const login = await call(base, 'POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone_token: 'mock-token' },
  });
  ok('号码认证 token 换号登录', login.status === 200 && !!login.data?.token, login.data);

  const again = await call(base, 'POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone_token: 'mock-token' },
  });
  ok('同一手机号映射到同一 userId', again.data?.userId === login.data?.userId, again.data);

  const bad = await call(base, 'POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone_token: 'bad-token' },
  });
  ok('无效号码认证 token 被拒绝', bad.status === 401, bad);

  const missing = await call(base, 'POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a' },
  });
  ok('缺少 token 被拒绝', missing.status === 401, missing);

  const w = await call(base, 'POST', '/v1/memory', {
    token: login.data?.token,
    body: { content: '号码认证登录后写入的 Memory' },
  });
  ok('登录后写入 Memory', w.status === 200 && !!w.data?.id, w.data);

  const r = await call(
    base,
    'GET',
    `/v1/memory/${w.data.id}?space=${encodeURIComponent('private:agent-a')}`,
    { token: login.data?.token }
  );
  ok('登录后读取并解密 Memory', r.status === 200 && r.data?.content.includes('号码认证'), r.data);

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  app.close();
  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error('ERROR:', e);
  process.exit(1);
});