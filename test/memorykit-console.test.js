/**
 * MemoryKit owner 控制台 / Agent 目录 / 全量撤销 / 审计过滤验收。
 * 运行：node --test test/memorykit-console.test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memorykit-console-'));
process.env.DATA_DIR = tmp;
process.env.STORE = 'local';
process.env.AUTH_MODE = 'dev';
process.env.DEV_OTP = '123456';
process.env.PORT = '0';

const { createServer } = require('../server');

let base;
let server;

test.before(async () => {
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => server.close());

async function call(method, p, { token, body } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, body: data, contentType: res.headers.get('content-type') || '' };
}

const PHONE = '13800138000';

async function agentLogin(agentId) {
  const r = await call('POST', '/v1/auth/login', {
    body: { agent_id: agentId, phone: PHONE, code: '123456' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token;
}

async function ownerLogin() {
  const r = await call('POST', '/v1/owner/login', {
    body: { phone: PHONE, code: '123456' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token;
}

async function grant(owner, agentId, type, read, write) {
  const r = await call('PUT', '/v1/mk/grants', {
    token: owner,
    body: { agent_id: agentId, type, read, write },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.grant;
}

test('1. owner 控制台可直接打开（未登录先显示登录页）', async () => {
  const r = await call('GET', '/v1/mk/console');
  assert.equal(r.status, 200);
  assert.match(r.contentType, /text\/html/);
  assert.match(r.body, /MemoryKit/);
  assert.match(r.body, /以用户身份登录/);
});

test('2. owner 能列出已注册 Agent，Agent 自己不能列', async () => {
  const owner = await ownerLogin();
  const r = await call('GET', '/v1/mk/agents', { token: owner });
  assert.equal(r.status, 200);
  const ids = r.body.agents.map((a) => a.id);
  assert.ok(ids.includes('agent-a'));
  assert.ok(ids.includes('agent-b'));
  assert.ok(r.body.agents.every((a) => Array.isArray(a.grants)));

  const agent = await agentLogin('agent-a');
  const denied = await call('GET', '/v1/mk/agents', { token: agent });
  assert.equal(denied.status, 403);
});

test('3. 给未注册 Agent 授权会被拒绝', async () => {
  const owner = await ownerLogin();
  const r = await call('PUT', '/v1/mk/grants', {
    token: owner,
    body: {
      agent_id: 'agent-does-not-exist',
      type: 'mk.type.preference.travel',
      read: true,
      write: false,
    },
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'MK_UNKNOWN_AGENT');
});

test('4. 用户可一键撤销某 Agent 的全部类型授权，审计留痕', async () => {
  const owner = await ownerLogin();
  const a = await agentLogin('agent-a');
  const b = await agentLogin('agent-b');

  await grant(owner, 'agent-a', 'mk.type.preference.travel', false, true);
  await grant(owner, 'agent-b', 'mk.type.preference.travel', true, false);

  const w = await call('POST', '/v1/mk/memories', {
    token: a,
    body: { type: 'mk.type.preference.travel', content: 'prefers window seat' },
  });
  assert.equal(w.status, 201);
  const id = w.body.id;

  const read = await call('GET', `/v1/mk/memories/${id}`, { token: b });
  assert.equal(read.status, 200);
  assert.equal(read.body.content, 'prefers window seat');

  const revoke = await call('DELETE', '/v1/mk/agents/agent-a/grants', { token: owner });
  assert.equal(revoke.status, 200);
  assert.equal(revoke.body.revoked, true);

  const status = await call('GET', '/v1/mk/status', { token: a });
  assert.equal(status.status, 200);
  assert.ok(status.body.types.every((t) => t.status === 'notDetermined'));

  const audit = await call('GET', '/v1/mk/audit?agent_id=agent-a&limit=100', { token: owner });
  assert.equal(audit.status, 200);
  assert.ok(audit.body.items.some((e) => e.action === 'revoke_agent' && e.result === 'OK'));
});

test('5. 审计支持按 Agent / 动作过滤', async () => {
  const owner = await ownerLogin();
  await grant(owner, 'agent-b', 'mk.type.preference.food', true, false);

  const r = await call('GET', '/v1/mk/audit?agent_id=agent-b&action=grant&limit=100', {
    token: owner,
  });
  assert.equal(r.status, 200);
  assert.ok(r.body.items.length >= 1);
  assert.ok(r.body.items.every((e) => e.agentId === 'agent-b' && e.action === 'grant'));
});

test('6. 撤销未注册 Agent 全部授权返回 MK_UNKNOWN_AGENT', async () => {
  const owner = await ownerLogin();
  const r = await call('DELETE', '/v1/mk/agents/nope/grants', { token: owner });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'MK_UNKNOWN_AGENT');
});
test('owner 的活动记录只包含自己的访问，先隔离用户再取 limit', async () => {
  const first = await ownerLogin();
  const second = (await call('POST', '/v1/owner/login', {
    body: { phone: '13900139000', code: '123456' },
  })).body.token;
  await grant(first, 'agent-a', 'mk.type.preference.travel', false, true);
  await grant(second, 'agent-b', 'mk.type.preference.food', true, false);
  const recent = await call('GET', '/v1/mk/audit?limit=1', { token: first });
  assert.equal(recent.body.items.length, 1);
  assert.equal(recent.body.items[0].agentId, 'agent-a');
  assert.equal(recent.body.items[0].type, 'mk.type.preference.travel');
});
