/**
 * MemoryKit 验收：手机号认证的 Agent 写入 / 同用户跨 Agent 读取 / 按类型授权 / 撤销即时生效。
 * 运行：node --test test/memorykit.test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memorykit-'));
process.env.DATA_DIR = tmp;
process.env.STORE = 'local';
process.env.AUTH_MODE = 'dev';
process.env.DEV_OTP = '123456';
process.env.PORT = '0';

const { createServer } = require('../server');
const { agents } = require('../lib/auth');

// 第三个 Agent：同一个用户下再登录一个，用于验证跨 Agent 访问
agents['agent-c'] = {
  id: 'agent-c',
  name: 'Agent C',
  scopes: ['memory:rw'],
  spaces: ['private:agent-c'],
};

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
  return { status: res.status, body: data };
}

const PHONE = '13800138000';
const OTHER_PHONE = '13900139000';

async function agentLogin(agentId, phone = PHONE) {
  const r = await call('POST', '/v1/auth/login', {
    body: { agent_id: agentId, phone, code: '123456' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token;
}

async function ownerLogin(phone = PHONE) {
  const r = await call('POST', '/v1/owner/login', {
    body: { phone, code: '123456' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token;
}

async function grant(owner, agentId, type, read, write, extra = {}) {
  const r = await call('PUT', '/v1/mk/grants', {
    token: owner,
    body: { agent_id: agentId, type, read, write, ...extra },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.grant;
}

test('1. 类型目录是标准的一部分', async () => {
  const token = await agentLogin('agent-a');
  const r = await call('GET', '/v1/mk/types', { token });
  assert.equal(r.status, 200);
  assert.equal(r.body.schema, 'memorykit/v1');
  const ids = r.body.types.map((t) => t.id);
  assert.ok(ids.includes('mk.type.preference.travel'));
  assert.ok(ids.includes('mk.type.profile.identity'));
  assert.ok(r.body.types.every((t) => t.id.startsWith('mk.type.')));
});

test('2. 默认拒绝：Agent 未获授权不能写入', async () => {
  const token = await agentLogin('agent-a');
  const r = await call('POST', '/v1/mk/memories', {
    token,
    body: {
      type: 'mk.type.preference.travel',
      content: '偏好高铁二等座',
    },
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'MK_WRITE_NOT_AUTHORIZED');
});

test('3. 未注册的类型被拒绝（标准可收敛）', async () => {
  const token = await agentLogin('agent-a');
  const r = await call('POST', '/v1/mk/memories', {
    token,
    body: { type: 'mk.type.custom.whatever', content: 'x' },
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'MK_UNKNOWN_TYPE');
});

test('4. 用户授权后，Agent A 可以写入多个类型', async () => {
  const owner = await ownerLogin();
  const a = await agentLogin('agent-a');

  await grant(owner, 'agent-a', 'mk.type.preference.travel', false, true);
  await grant(owner, 'agent-a', 'mk.type.context.project', false, true);
  await grant(owner, 'agent-a', 'mk.type.profile.identity', false, true);

  const travel = await call('POST', '/v1/mk/memories', {
    token: a,
    body: {
      type: 'mk.type.preference.travel',
      content: '出行偏好：优先高铁二等座，靠窗，周五晚出发',
      tags: ['travel', 'rail'],
    },
  });
  assert.equal(travel.status, 201, JSON.stringify(travel.body));
  assert.equal(travel.body.type, 'mk.type.preference.travel');

  const project = await call('POST', '/v1/mk/memories', {
    token: a,
    body: {
      type: 'mk.type.context.project',
      content: '项目上下文：负责 OAS 平台接入，Q1 验收',
      tags: ['work'],
    },
  });
  assert.equal(project.status, 201);

  const identity = await call('POST', '/v1/mk/memories', {
    token: a,
    body: {
      type: 'mk.type.profile.identity',
      content: '身份资料：冯老师，产品负责人',
      tags: ['private'],
    },
  });
  assert.equal(identity.status, 201);

  const list = await call('GET', '/v1/mk/memories', { token: a });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 0, 'A 只有写授权，没有读授权，列表应为空');

  // 写授权不含读
  const readOwn = await call('GET', `/v1/mk/memories/${travel.body.id}`, {
    token: a,
  });
  assert.equal(readOwn.status, 403);
  assert.equal(readOwn.body.code, 'MK_READ_NOT_AUTHORIZED');
});

test('5. 同一手机号的另一个 Agent 默认看不到任何记忆', async () => {
  const b = await agentLogin('agent-b');
  const list = await call('GET', '/v1/mk/memories', { token: b });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 0);

  const status = await call('GET', '/v1/mk/status', { token: b });
  assert.equal(status.status, 200);
  assert.ok(
    status.body.types.every((t) => t.status === 'notDetermined'),
    '未授权类型应全部为 notDetermined'
  );
});

test('6. 用户只授权出行偏好给 Agent B，B 只能看到这一条', async () => {
  const owner = await ownerLogin();
  const b = await agentLogin('agent-b');
  await grant(owner, 'agent-b', 'mk.type.preference.travel', true, false);

  const list = await call('GET', '/v1/mk/memories', { token: b });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 1);
  assert.equal(list.body.items[0].type, 'mk.type.preference.travel');

  const id = list.body.items[0].id;
  const read = await call('GET', `/v1/mk/memories/${id}`, { token: b });
  assert.equal(read.status, 200);
  assert.match(read.body.content, /高铁二等座/);

  // 未授权的类型即使知道 id 也读不到
  const all = await call('GET', '/v1/mk/memories', { token: await agentLogin('agent-a') });
  assert.equal(all.body.total, 0);
});

test('7. 授权是跨 Agent、同用户的：B 读到的是 A 写的', async () => {
  const b = await agentLogin('agent-b');
  const list = await call('GET', '/v1/mk/memories', { token: b });
  const item = list.body.items[0];
  assert.equal(item.agentId, 'agent-a');
  const read = await call('GET', `/v1/mk/memories/${item.id}`, { token: b });
  assert.equal(read.body.agentId, 'agent-a');
  assert.equal(read.body.type, 'mk.type.preference.travel');
});

test('8. 撤销授权后立即不可见、不可读', async () => {
  const owner = await ownerLogin();
  const b = await agentLogin('agent-b');
  const before = await call('GET', '/v1/mk/memories', { token: b });
  const id = before.body.items[0].id;

  const revoke = await call('DELETE', '/v1/mk/grants', {
    token: owner,
    body: { agent_id: 'agent-b', type: 'mk.type.preference.travel' },
  });
  assert.equal(revoke.status, 200);
  assert.equal(revoke.body.revoked, true);

  const after = await call('GET', '/v1/mk/memories', { token: b });
  assert.equal(after.body.total, 0);

  const read = await call('GET', `/v1/mk/memories/${id}`, { token: b });
  assert.equal(read.status, 403);
});

test('9. 授权可带过期时间，过期即失效', async (t) => {
  const owner = await ownerLogin();
  const c = await agentLogin('agent-c');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await grant(owner, 'agent-c', 'mk.type.context.project', true, false, {
    expires_in: 1,
  });

  now += 999;
  const ok = await call('GET', '/v1/mk/memories', { token: c });
  assert.equal(ok.body.total, 1);

  now += 1;
  const expired = await call('GET', '/v1/mk/memories', { token: c });
  assert.equal(expired.body.total, 0);
  const status = await call('GET', '/v1/mk/status', { token: c });
  const project = status.body.types.find((t) => t.type === 'mk.type.context.project');
  assert.equal(project.status, 'notDetermined');
});

test('10. 跨用户隔离：不同手机号的 Agent 看不到同一类型', async () => {
  const owner = await ownerLogin(OTHER_PHONE);
  await grant(owner, 'agent-b', 'mk.type.preference.travel', true, false);
  const b2 = await agentLogin('agent-b', OTHER_PHONE);
  const list = await call('GET', '/v1/mk/memories', { token: b2 });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 0, '另一个用户不应看到前一个用户的记忆');
});

test('11. 只有用户本人能改授权，Agent 自己不行', async () => {
  const a = await agentLogin('agent-a');
  const r = await call('PUT', '/v1/mk/grants', {
    token: a,
    body: {
      agent_id: 'agent-a',
      type: 'mk.type.preference.travel',
      read: true,
      write: true,
    },
  });
  assert.equal(r.status, 403);
});

test('12. 授权变更与读写都进审计日志', async () => {
  const owner = await ownerLogin();
  const r = await call('GET', '/v1/mk/audit?limit=100', { token: owner });
  assert.equal(r.status, 200);
  const actions = r.body.items.map((i) => i.action);
  assert.ok(actions.includes('grant'));
  assert.ok(actions.includes('revoke'));
  assert.ok(actions.includes('write'));
  assert.ok(actions.includes('read'));
  const denied = r.body.items.find((i) => i.result === 'DENIED');
  assert.ok(denied, '被拒绝的访问也要留痕');
});

test('13. 用户本人会话不能读写记忆内容', async () => {
  const owner = await ownerLogin();
  const list = await call('GET', '/v1/mk/memories', { token: owner });
  assert.equal(list.status, 403);
  const write = await call('POST', '/v1/mk/memories', {
    token: owner,
    body: { type: 'mk.type.preference.travel', content: 'x' },
  });
  assert.equal(write.status, 403);
});

test('14. 只读授权不能删除或覆盖别人的记忆', async () => {
  const owner = await ownerLogin();
  const b = await agentLogin('agent-b');
  await grant(owner, 'agent-b', 'mk.type.preference.travel', true, false);

  const list = await call('GET', '/v1/mk/memories', { token: b });
  const id = list.body.items[0].id;
  const del = await call('DELETE', `/v1/mk/memories/${id}`, { token: b });
  assert.equal(del.status, 403);
  assert.equal(del.body.code, 'MK_WRITE_NOT_AUTHORIZED');
});

test('15. 磁盘上仍然没有明文', async () => {
  const { execSync } = require('child_process');
  const hits = execSync(
    `grep -rl "高铁二等座" ${JSON.stringify(path.join(tmp, 'objects'))} || true`,
    { encoding: 'utf8' }
  ).trim();
  assert.equal(hits, '', '密文目录里不应出现明文');
});
test('16. 标准标注跨 Agent 读取且仅在密文中保存', async () => {
  const owner = await ownerLogin();
  const a = await agentLogin('agent-a');
  const b = await agentLogin('agent-b');
  const type = 'mk.type.context.project';
  await grant(owner, 'agent-a', type, false, true);
  await grant(owner, 'agent-b', type, true, false);
  const annotations = {
    provenance: { sourceKind: 'document', sourceRef: 'private-project-note-314159' },
    temporal: { observedAt: '2026-12-01T09:00:00+08:00', validFrom: '2026-12-01T00:00:00+08:00' },
    confidence: 0.8,
    evidence: [{ ref: 'private-evidence-271828', span: 'paragraph:3' }],
  };
  const saved = await call('POST', '/v1/mk/memories', { token: a,
    body: { type, content: '项目里程碑已调整', annotations } });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.schema, 'memorykit/2');
  const detail = await call('GET', `/v1/mk/memories/${saved.body.id}`, { token: b });
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.annotations, annotations);
  assert.equal(detail.body.content, '项目里程碑已调整');
  const list = await call('GET', `/v1/mk/memories?type=${type}`, { token: b });
  assert.ok(list.body.items.some(item => item.id === saved.body.id));
  assert.ok(!JSON.stringify(list.body).includes('private-evidence-271828'));
  const schema = await call('GET', '/v1/mk/schema', { token: b });
  assert.equal(schema.body.properties.schema.const, 'memorykit/2');
  const objects = path.join(tmp, 'objects');
  const all = fs.readdirSync(objects, { recursive: true }).filter(file => file.endsWith('.json'));
  assert.ok(all.length);
  for (const file of all) {
    const bytes = fs.readFileSync(path.join(objects, file), 'utf8');
    assert.ok(!bytes.includes('private-project-note-314159'));
    assert.ok(!bytes.includes('private-evidence-271828'));
  }
});

test('17. 非法时间和置信度不能写入', async () => {
  const a = await agentLogin('agent-a');
  for (const annotations of [
    { temporal: { validFrom: '2026-12-02T00:00:00Z', validUntil: '2026-12-01T00:00:00Z' } },
    { temporal: { observedAt: '2026-02-30T00:00:00Z' } },
    { confidence: 1.1 },
    { provenance: { sourceKind: 'confirmed_by_user' } },
  ]) {
    const result = await call('POST', '/v1/mk/memories', { token: a,
      body: { type: 'mk.type.context.project', content: 'x', annotations } });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'MK_INVALID_ANNOTATIONS');
  }
});

test('18. 已存储的 v1 密文记忆继续可读', async () => {
  const b = await agentLogin('agent-b');
  const who = await call('GET', '/v1/whoami', { token: b });
  const userId = who.body.userId;
  const memoryId = 'mem_' + require('crypto').randomBytes(12).toString('hex');
  const type = 'mk.type.preference.travel';
  const record = require('../lib/crypto').encryptMemory({
    userId, spaceId: 'user', memoryId, plaintext: '旧版明文内容',
  });
  record.meta = { schema: 'memorykit/v1', type, agentId: 'agent-a', createdAt: new Date().toISOString() };
  const key = `u/${Buffer.from(userId).toString('base64url')}/s/${Buffer.from('user').toString('base64url')}/${memoryId}.json`;
  await new (require('../lib/local-store').LocalStore)(tmp).put(key, JSON.stringify(record));
  const owner = await ownerLogin();
  await grant(owner, 'agent-b', type, true, false);
  const read = await call('GET', `/v1/mk/memories/${memoryId}`, { token: b });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.content, '旧版明文内容');
  assert.equal(read.body.schema, 'memorykit/v1');
  assert.equal(read.body.annotations, undefined);
});
