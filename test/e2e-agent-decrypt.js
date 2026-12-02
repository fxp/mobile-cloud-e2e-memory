/**
 * Agent 侧解密验收：
 * 登录 -> 申请空间子密钥 -> 拉取密文 -> 本地 AES-256-GCM 解密。
 * 同时验证跨 Agent 申请密钥/密文都会被拒绝。
 *
 * 用法：node test/e2e-agent-decrypt.js [baseUrl]
 */
const crypto = require('crypto');

const base = process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:8787';
const phone = '13800138000';
const code = '123456';
const secret = `AGENT_DECRYPT_2026_${Date.now()}`;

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

function decrypt(record, spaceKeyB64, memoryId) {
  const spaceKey = Buffer.from(spaceKeyB64, 'base64');
  // Agent 侧从 SpaceKey 派生单条 Memory 的 ItemKey
  const key = Buffer.from(
    crypto.hkdfSync(
      'sha256',
      spaceKey,
      Buffer.from(`item:${memoryId}`),
      Buffer.from('agent-memory/item/v1'),
      32
    )
  );
  const iv = Buffer.from(record.iv, 'base64');
  const tag = Buffer.from(record.tag, 'base64');
  const data = Buffer.from(record.data, 'base64');
  const aad = Buffer.from(JSON.stringify(record.aad), 'utf8');
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(aad);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

async function main() {
  console.log(`base=${base}`);
  console.log(`secret=${secret}`);

  const a = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone, code },
  });
  ok('A 登录', a.status === 200 && !!a.data?.token, a.data);
  const tokenA = a.data?.token;

  const b = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-b', phone, code },
  });
  ok('B 登录（同一用户）', b.status === 200 && b.data?.userId === a.data?.userId, b.data);
  const tokenB = b.data?.token;

  const w = await call('POST', '/v1/memory', {
    token: tokenA,
    body: { content: secret, tags: ['agent-decrypt'] },
  });
  ok('A 写入私有 Memory', w.status === 200 && !!w.data?.id, w.data);
  const id = w.data?.id;

  const keyA = await call('POST', '/v1/keys/space', {
    token: tokenA,
    body: { space: 'private:agent-a' },
  });
  ok(
    'A 登录后申请到 SpaceKey',
    keyA.status === 200 && Buffer.from(keyA.data?.spaceKey || '', 'base64').length === 32,
    keyA.data
  );

  const recA = await call(
    'GET',
    `/v1/memory/${id}/ciphertext?space=${encodeURIComponent('private:agent-a')}`,
    { token: tokenA }
  );
  ok('A 拉取到密文记录', recA.status === 200 && !!recA.data?.record?.data, recA.data);

  let plain = null;
  try {
    plain = decrypt(recA.data.record, keyA.data.spaceKey, id);
  } catch (e) {
    plain = `DECRYPT_ERROR:${e.message}`;
  }
  ok('A 用 SpaceKey 本地解密成功', plain === secret, { plain });
  ok(
    '密文记录不含明文',
    !JSON.stringify(recA.data.record).includes(secret),
    recA.data.record
  );

  const keyB = await call('POST', '/v1/keys/space', {
    token: tokenB,
    body: { space: 'private:agent-a' },
  });
  ok('B 申请 A 私有空间密钥被拒绝', keyB.status === 403, keyB);

  const recB = await call(
    'GET',
    `/v1/memory/${id}/ciphertext?space=${encodeURIComponent('private:agent-a')}`,
    { token: tokenB }
  );
  ok('B 拉取 A 私有空间密文被拒绝', recB.status === 403, recB);

  const tampered = tokenA.slice(0, -1) + (tokenA.slice(-1) === 'A' ? 'B' : 'A');
  const keyTampered = await call('POST', '/v1/keys/space', {
    token: tampered,
    body: { space: 'private:agent-a' },
  });
  ok('篡改 token 申请密钥被拒绝', keyTampered.status === 401, keyTampered);

  const sharedKey = await call('POST', '/v1/keys/space', {
    token: tokenB,
    body: { space: 'shared:demo' },
  });
  ok('B 可申请共享空间密钥', sharedKey.status === 200, sharedKey.data);

  const logout = await call('POST', '/v1/auth/logout', { token: tokenA });
  ok('A 登出', logout.status === 200, logout);

  const keyAfterLogout = await call('POST', '/v1/keys/space', {
    token: tokenA,
    body: { space: 'private:agent-a' },
  });
  ok('A 登出后无法再申请密钥', keyAfterLogout.status === 401, keyAfterLogout);

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  console.log(`MEMORY_ID=${id}`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error('ERROR:', e);
  process.exit(1);
});