const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const type = 'mk.type.preference.travel';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memorykit-app-test-'));
let child, base;
async function start() {
  child = spawn(process.execPath, [path.join(__dirname, '../scripts/memorykit-service.js')], {
    env: { ...process.env, MEMORYKIT_DIR: root, MEMORYKIT_PORT: '0', MEMORYKIT_CONTAINER: '0', MEMORYKIT_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  base = await new Promise((resolve, reject) => {
    let text = '';
    const stopped = code => reject(Error('Service startup failed: ' + code));
    child.once('exit', stopped);
    child.stdout.on('data', chunk => {
      text += chunk;
      const match = /http:\/\/127\.0\.0\.1:\d+(?=\/memorykit\/)/.exec(text);
      if (match) { child.off('exit', stopped); resolve(match[0]); }
    });
  });
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit'); child.kill(); await ended;
}
test.before(start);
test.after(async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); });
function key(name) { return fs.readFileSync(path.join(root, 'pairing', name + '.key'), 'utf8').trim(); }
async function call(route, method = 'GET', token, body) {
  const res = await fetch(base + route, { method, headers: {
    ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }),
  }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
async function login(id) {
  const owner = id === 'owner';
  const response = await call(owner ? '/v1/owner/login' : '/v1/auth/login', 'POST', null,
    { agent_id: id, pairing_key: key(owner ? id : 'agents/' + id) });
  assert.equal(response.status, 200);
  return response.body.token;
}
const change = (token, id, op, enabled, extra = {}) => call('/v1/mk/grants', 'PATCH', token,
  { agent_id: id, type, operation: op, enabled, ...extra });

test('App manifest、启动页与两种尺寸的安装图标均可从同一服务获取', async () => {
  const manifest = (await call('/memorykit/manifest.webmanifest')).body;
  assert.equal(manifest.display, 'standalone');
  const page = await fetch(base + manifest.start_url);
  assert.match(await page.text(), /我的记忆授权/);
  for (const icon of manifest.icons) {
    const asset = await fetch(new URL(icon.src, page.url)); assert.equal(asset.headers.get('content-type'), 'image/png');
  }
});

test('用户与 Agent 独立配对，未配对会话和跨来源授权请求被拒绝', async () => {
  assert.equal((await call('/v1/owner/login', 'POST', null, { pairing_key: key('agents/agent-a') })).status, 401);
  assert.equal((await call('/v1/auth/login', 'POST', null, { agent_id: 'agent-b', pairing_key: key('agents/agent-a') })).status, 401);
  assert.equal((await call('/v1/owner/login', 'POST', null, { phone: '13800138000', code: '123456' })).status, 401);
  assert.equal((await change(await login('agent-a'), 'agent-a', 'read', true)).status, 403);
  assert.equal((await call('/v1/keys/space', 'POST', await login('agent-b'), { space: 'user' })).status, 404);
  assert.equal((await fetch(base + '/health', { headers: { Origin: 'https://unrelated.example' } })).status, 403);
});

test('单项授权保留另一权限和原到期时间，拒绝过时操作', async () => {
  const owner = await login('owner');
  const original = await call('/v1/mk/grants', 'PUT', owner, { agent_id: 'agent-b', type, read: true, write: false, expires_in: 600 });
  const updated = await change(owner, 'agent-b', 'write', true, { if_updated_at: original.body.grant.updatedAt });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.grant.read, true);
  assert.equal(updated.body.grant.expiresAt, original.body.grant.expiresAt);
  assert.equal((await change(owner, 'agent-b', 'read', false, { if_updated_at: original.body.grant.updatedAt })).status, 409);
  await call('/v1/mk/grants', 'DELETE', owner, { agent_id: 'agent-b', type });
});

test('A 只写、B 新会话只读；重启保留授权，撤销立即阻止旧会话和新会话', async () => {
  let owner = await login('owner');
  const a = await login('agent-a');
  const content = 'synthetic-' + require('node:crypto').randomUUID();
  const body = { type, content };
  assert.equal((await call('/v1/mk/memories', 'POST', a, body)).status, 403);
  assert.equal((await change(owner, 'agent-a', 'write', true)).status, 200);
  assert.equal((await change(owner, 'agent-b', 'read', true)).status, 200);
  const saved = await call('/v1/mk/memories', 'POST', a, body);
  assert.equal(saved.status, 201);
  const item = '/v1/mk/memories/' + saved.body.id;
  assert.equal((await call(item, 'GET', a)).status, 403);
  await stop(); await start();
  owner = await login('owner');
  const b = await login('agent-b');
  assert.equal((await call('/v1/mk/memories?type=' + type, 'GET', b)).body.items[0].id, saved.body.id);
  assert.equal((await call(item, 'GET', b)).body.content, content);
  assert.equal((await call('/v1/mk/memories', 'POST', b, body)).status, 403);
  assert.equal((await call('/v1/mk/memories?type=mk.type.preference.food', 'GET', b)).status, 403);
  assert.equal((await change(owner, 'agent-b', 'read', false)).status, 200);
  for (const token of [b, await login('agent-b')]) assert.equal((await call(item, 'GET', token)).status, 403);
  assert.equal((await call('/v1/mk/memories', 'POST', await login('agent-a'), body)).status, 201);
  function inspect(directory) {
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name);
      if (fs.statSync(file).isDirectory()) inspect(file);
      else assert.equal(fs.readFileSync(file).includes(Buffer.from(content)), false);
    }
  }
  inspect(root);
});

test('助手申请仅本人可决定，可逐项同意，拒绝与重放不会改动既有授权', async () => {
  const [owner, a, b] = await Promise.all(['owner','agent-a','agent-b'].map(login));
  const base = '/v1/mk/requests';
  const category = 'mk.type.preference.food';
  const form = { type: category, operations: ['read','write'], purpose: '保存点餐偏好' };
  assert.equal((await call(base, 'POST', owner, form)).status, 403);
  assert.equal((await call(base, 'POST', a, { ...form, agent_id: 'agent-b' })).status, 400);
  const created = await call(base, 'POST', a, form);
  assert.equal(created.status, 201);
  const id = base + '/' + created.body.id;
  assert.equal(created.body.agentId, 'agent-a');
  assert.equal((await call(id, 'GET', b)).status, 404);
  assert.equal((await call(id, 'GET', owner)).body.status, 'pending');
  const decision = id + '/decision';
  assert.equal((await call(decision, 'POST', a, { approved: ['read'] })).status, 403);
  assert.equal((await call(decision, 'POST', owner, { approved: ['delete'] })).status, 400);
  const responses = await Promise.all([1, 2].map(() => call(decision, 'POST', owner, { approved: ['write'] })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual((await call(id, 'GET', a)).body.approved, ['write']);
  const status = async () => (await call('/v1/mk/status', 'GET', a)).body.types.find(t => t.type === category);
  assert.equal((await status()).write, true);
  assert.equal((await status()).read, false);
  const second = (await call(base, 'POST', a, { ...form, operations: ['read'] })).body;
  assert.equal((await call(base + '/' + second.id + '/decision', 'POST', owner, { approved: ['write'] })).status, 400);
  assert.equal((await call(base + '/' + second.id + '/decision', 'POST', owner, { approved: [] })).body.status, 'denied');
  assert.equal((await status()).write, true);
  await call('/v1/mk/grants', 'DELETE', owner, { agent_id: 'agent-a', type: category });
  assert.equal((await call(decision, 'POST', owner, { approved: ['write'] })).status, 409);
  assert.equal((await status()).write, false);
});

test('过期申请和其他用户的申请均不能审批', () => {
  const { handleConsent, transientRequests, prefix } = require('../lib/consent');
  const context = { userId: 'one', agent: { id: 'a' }, store: transientRequests(), now: 1000,
    apply() { assert.fail('expired request applied'); } };
  const { request } = handleConsent({ ...context, method: 'POST', path: prefix,
    body: { type, operations: ['read'], purpose: '规划行程' } });
  const path = prefix + '/' + request.id;
  assert.throws(() => handleConsent({ ...context, userId: 'two', owner: true, path, method: 'GET' }),
    { code: 'MK_NOT_FOUND' });
  const now = Date.parse(request.expiresAt);
  assert.equal(handleConsent({ ...context, path, method: 'GET', now }).request.status, 'expired');
  assert.throws(() => handleConsent({ ...context, owner: true, path: path + '/decision', method: 'POST',
    now, body: { approved: ['read'] } }), { code: 'MK_REQUEST_EXPIRED' });
});

test('账户登录与原 owner 属于同一记忆库，旧客户端与 Agent 会话继续工作', async () => {
  const account = JSON.parse(fs.readFileSync(path.join(root, 'owner-login.json')));
  const loginWith = body => call('/v1/owner/login', 'POST', null, body);
  const legacy = await call('/v1/whoami', 'GET', await login('owner'));
  assert.equal((await loginWith({ ...account, password: 'incorrect' })).status, 401);
  assert.equal((await loginWith({ ...account, username: 'someone-else' })).status, 401);
  const auth = await loginWith(account);
  assert.equal(auth.status, 200);
  assert.equal(auth.body.userId, legacy.body.userId);
  assert.equal(auth.body.role, 'owner');
  assert.ok(auth.body.expiresIn > 6 * 86400);
  assert.equal((await call('/v1/mk/agents', 'GET', auth.body.token)).status, 200);
  assert.equal((await call('/v1/mk/memories', 'GET', auth.body.token)).status, 403);
  await call('/v1/auth/logout', 'POST', auth.body.token);
  assert.equal((await call('/v1/mk/agents', 'GET', auth.body.token)).status, 401);
  for (let i = 0; i < 8; i++) assert.equal((await loginWith({ ...account, password: 'wrong' })).status, 401);
  assert.equal((await loginWith(account)).status, 429);
  assert.ok(await login('agent-b'));
});
