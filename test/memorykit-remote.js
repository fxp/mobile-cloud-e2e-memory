/**
 * MemoryKit 远程验收：针对已部署服务跑 owner/agent、按类型授权、撤销、审计。
 * 用法：node test/memorykit-remote.js [baseUrl]
 */
const base = process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:8787';
const phone = '13800138000';
const secret = `MK_REMOTE_${Date.now()}`;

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

async function agentLogin(agentId) {
  const r = await call('POST', '/v1/auth/login', {
    body: { agent_id: agentId, phone, code: '123456' },
  });
  if (r.status !== 200) throw new Error(`${agentId} login failed: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

async function ownerLogin() {
  const r = await call('POST', '/v1/owner/login', {
    body: { phone, code: '123456' },
  });
  if (r.status !== 200) throw new Error(`owner login failed: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

async function grant(owner, agentId, type, read, write) {
  const r = await call('PUT', '/v1/mk/grants', {
    token: owner,
    body: { agent_id: agentId, type, read, write },
  });
  if (r.status !== 200) throw new Error(`grant failed: ${JSON.stringify(r.body)}`);
  return r.body.grant;
}

async function revokeAgent(owner, agentId) {
  return call('DELETE', `/v1/mk/agents/${encodeURIComponent(agentId)}/grants`, { token: owner });
}

async function main() {
  console.log(`base=${base}`);
  console.log(`secret=${secret}`);

  const consoleRes = await call('GET', '/v1/mk/console');
  ok('owner 控制台可访问', consoleRes.status === 200 && /text\/html/.test(consoleRes.contentType));

  const owner = await ownerLogin();
  const a = await agentLogin('agent-a');
  const b = await agentLogin('agent-b');
  ok('owner / Agent A / Agent B 登录', !!(owner && a && b));

  const agents = await call('GET', '/v1/mk/agents', { token: owner });
  ok(
    'owner 能看到已注册 Agent',
    agents.status === 200 &&
      ['agent-a', 'agent-b'].every((id) => agents.body.agents.some((x) => x.id === id))
  );

  await revokeAgent(owner, 'agent-a');
  await revokeAgent(owner, 'agent-b');

  const status0 = await call('GET', '/v1/mk/status', { token: a });
  ok(
    '默认拒绝：A 初始全部 notDetermined',
    status0.status === 200 && status0.body.types.every((t) => t.status === 'notDetermined')
  );

  const deniedWrite = await call('POST', '/v1/mk/memories', {
    token: a,
    body: { type: 'mk.type.preference.travel', content: secret },
  });
  ok('未授权写入被拒绝', deniedWrite.status === 403 && deniedWrite.body.code === 'MK_WRITE_NOT_AUTHORIZED');

  await grant(owner, 'agent-a', 'mk.type.preference.travel', false, true);
  await grant(owner, 'agent-b', 'mk.type.preference.travel', true, false);

  const write = await call('POST', '/v1/mk/memories', {
    token: a,
    body: { type: 'mk.type.preference.travel', content: secret, tags: ['remote'] },
  });
  ok('A 获得 write 后写入成功', write.status === 201 && !!write.body.id);
  const id = write.body.id;

  const listB = await call('GET', '/v1/mk/memories?type=mk.type.preference.travel', { token: b });
  ok(
    'B 获得 read 后能看到 A 写的同用户记忆',
    listB.status === 200 && listB.body.items.some((x) => x.id === id)
  );

  const readB = await call('GET', `/v1/mk/memories/${id}`, { token: b });
  ok('B 读到 A 写入的内容', readB.status === 200 && readB.body.content === secret);

  const writeB = await call('POST', '/v1/mk/memories', {
    token: b,
    body: { type: 'mk.type.preference.travel', content: `${secret}_b` },
  });
  ok('只读授权不能写', writeB.status === 403 && writeB.body.code === 'MK_WRITE_NOT_AUTHORIZED');

  const deleteB = await call('DELETE', `/v1/mk/memories/${id}`, { token: b });
  ok('只读授权不能删', deleteB.status === 403 && deleteB.body.code === 'MK_WRITE_NOT_AUTHORIZED');

  const revokeB = await call('DELETE', '/v1/mk/grants', {
    token: owner,
    body: { agent_id: 'agent-b', type: 'mk.type.preference.travel' },
  });
  ok('owner 撤销 B 的 read', revokeB.status === 200 && revokeB.body.revoked === true);

  const readAfter = await call('GET', `/v1/mk/memories/${id}`, { token: b });
  ok('撤销后 B 立即不可读', readAfter.status === 403 && readAfter.body.code === 'MK_READ_NOT_AUTHORIZED');

  const listAfter = await call('GET', '/v1/mk/memories?type=mk.type.preference.travel', { token: b });
  ok('撤销后 B 列表不可见', listAfter.status === 403);

  const revokeAll = await revokeAgent(owner, 'agent-a');
  ok('owner 可一键撤销 A 全部授权', revokeAll.status === 200);
  const statusAfter = await call('GET', '/v1/mk/status', { token: a });
  ok(
    '撤销全部后 A 回到 notDetermined',
    statusAfter.status === 200 && statusAfter.body.types.every((t) => t.status === 'notDetermined')
  );

  const unknown = await call('PUT', '/v1/mk/grants', {
    token: owner,
    body: { agent_id: 'agent-nope', type: 'mk.type.preference.travel', read: true, write: false },
  });
  ok('未注册 Agent 授权被拒绝', unknown.status === 400 && unknown.body.code === 'MK_UNKNOWN_AGENT');

  const audit = await call('GET', '/v1/mk/audit?agent_id=agent-a&action=grant&limit=100', {
    token: owner,
  });
  ok(
    '审计可按 Agent + 动作过滤',
    audit.status === 200 &&
      audit.body.items.length > 0 &&
      audit.body.items.every((e) => e.agentId === 'agent-a' && e.action === 'grant')
  );

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  console.log(`MEMORY_ID=${id}`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error('ERROR:', e);
  process.exit(1);
});