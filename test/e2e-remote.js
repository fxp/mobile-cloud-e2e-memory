/**
 * 远程端到端验收：针对已部署的 HTTP 服务跑完整架构流程。
 * 用法：node test/e2e-remote.js [baseUrl]
 * 默认 baseUrl: http://127.0.0.1:8787
 */
const base = process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:8787';
const phone = '13800138000';
const code = '123456';
const secret = `E2E_SECRET_2026_${Date.now()}`;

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

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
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
  console.log(`base=${base}`);
  console.log(`secret=${secret}`);

  const health = await call('GET', '/health');
  ok('健康检查', health.status === 200 && health.data?.ok === true, health);

  const a = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone, code },
  });
  ok('Agent A 手机号登录', a.status === 200 && !!a.data?.token, a.data);
  const tokenA = a.data?.token;

  const b = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-b', phone, code },
  });
  ok('Agent B 手机号登录（同一用户）', b.status === 200 && b.data?.userId === a.data?.userId, b.data);
  const tokenB = b.data?.token;

  const bad = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone, code: '000000' },
  });
  ok('错误验证码被拒绝', bad.status === 401, bad);

  const w = await call('POST', '/v1/memory', {
    token: tokenA,
    body: { content: secret, tags: ['e2e'] },
  });
  ok('A 写入私有 Memory', w.status === 200 && !!w.data?.id, w.data);
  const privateId = w.data?.id;

  const r = await call(
    'GET',
    `/v1/memory/${privateId}?space=${encodeURIComponent('private:agent-a')}`,
    { token: tokenA }
  );
  ok('A 登录后解密读取', r.status === 200 && r.data?.content === secret, r.data);

  const list = await call('GET', '/v1/memory?space=private%3Aagent-a', { token: tokenA });
  ok(
    'A 列表返回且不泄露明文',
    list.status === 200 &&
      list.data?.items?.some((x) => x.id === privateId) &&
      !JSON.stringify(list.data).includes(secret),
    list.data
  );

  const bReadA = await call(
    'GET',
    `/v1/memory/${privateId}?space=${encodeURIComponent('private:agent-a')}`,
    { token: tokenB }
  );
  ok('B 不能读 A 的私有空间', bReadA.status === 403, bReadA);

  const bListA = await call('GET', '/v1/memory?space=private%3Aagent-a', { token: tokenB });
  ok('B 不能列 A 的私有空间', bListA.status === 403, bListA);

  const sw = await call('POST', '/v1/memory', {
    token: tokenA,
    body: { space: 'shared:demo', content: `shared-${secret}` },
  });
  ok('A 写入共享空间', sw.status === 200 && !!sw.data?.id, sw.data);

  const bReadShared = await call(
    'GET',
    `/v1/memory/${sw.data.id}?space=${encodeURIComponent('shared:demo')}`,
    { token: tokenB }
  );
  ok('B 读取共享空间', bReadShared.status === 200 && bReadShared.data?.content === `shared-${secret}`, bReadShared.data);

  const bw = await call('POST', '/v1/memory', {
    token: tokenB,
    body: { space: 'shared:demo', content: `from-b-${secret}` },
  });
  ok('B 写入共享空间', bw.status === 200 && !!bw.data?.id, bw.data);

  const aReadBShared = await call(
    'GET',
    `/v1/memory/${bw.data.id}?space=${encodeURIComponent('shared:demo')}`,
    { token: tokenA }
  );
  ok('A 读取 B 写入的共享 Memory', aReadBShared.status === 200, aReadBShared.data);

  const tampered = tokenA.slice(0, -1) + (tokenA.slice(-1) === 'A' ? 'B' : 'A');
  const tamperRes = await call('GET', '/v1/memory?space=private%3Aagent-a', { token: tampered });
  ok('篡改 token 被拒绝', tamperRes.status === 401, tamperRes);

  const logout = await call('POST', '/v1/auth/logout', { token: tokenA });
  ok('A 登出', logout.status === 200, logout);

  const afterLogout = await call(
    'GET',
    `/v1/memory/${privateId}?space=${encodeURIComponent('private:agent-a')}`,
    { token: tokenA }
  );
  ok('A 登出后 token 立即失效', afterLogout.status === 401, afterLogout);

  const bStillWorks = await call(
    'GET',
    `/v1/memory/${sw.data.id}?space=${encodeURIComponent('shared:demo')}`,
    { token: tokenB }
  );
  ok('B 的会话不受 A 登出影响', bStillWorks.status === 200, bStillWorks);

  const a2 = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone, code },
  });
  const reread = await call(
    'GET',
    `/v1/memory/${privateId}?space=${encodeURIComponent('private:agent-a')}`,
    { token: a2.data?.token }
  );
  ok('A 重新登录后仍能解密旧 Memory', reread.status === 200 && reread.data?.content === secret, reread.data);

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  console.log(`PRIVATE_MEMORY_ID=${privateId}`);
  console.log(`SHARED_MEMORY_ID=${sw.data.id}`);
  console.log(`LAST_TOKEN_A=${a2.data?.token}`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error('ERROR:', e);
  process.exit(1);
});