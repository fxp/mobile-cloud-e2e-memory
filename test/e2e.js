/**
 * 端到端测试：登录 -> 写 -> 读 -> 跨 Agent 隔离 -> 共享空间 -> 登出失效
 * 运行：node test/e2e.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-'));
const testStore = process.env.TEST_STORE || 'local';

process.env.DATA_DIR = tmp;
process.env.STORE = testStore;
process.env.AUTH_MODE = 'dev';
process.env.DEV_OTP = '123456';
process.env.PORT = '0';

const { createServer } = require('../server');
const config = require('../config');

let passed = 0;
function ok(name, cond, extra) {
  if (!cond) {
    console.error('FAIL:', name, extra || '');
    process.exitCode = 1;
    throw new Error(name);
  }
  passed++;
  console.log('PASS:', name);
}

async function main() {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  async function call(method, p, { token, body } = {}) {
    const res = await fetch(base + p, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  const phone = '13800138000';
  const a = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone, code: '123456' },
  });
  ok('Agent A 登录', a.status === 200 && a.data.token, a.data);

  const b = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-b', phone, code: '123456' },
  });
  ok('Agent B 登录（同一用户）', b.status === 200 && b.data.userId === a.data.userId);

  const bad = await call('POST', '/v1/auth/login', {
    body: { agent_id: 'agent-a', phone, code: '000000' },
  });
  ok('错误验证码被拒绝', bad.status === 500 || bad.status === 401, bad);

  const w = await call('POST', '/v1/memory', {
    token: a.data.token,
    body: { content: '用户偏好：回答尽量简洁', tags: ['preference'] },
  });
  ok('Agent A 写入私有 Memory', w.status === 200 && w.data.id, w.data);

  const r = await call(
    'GET',
    `/v1/memory/${w.data.id}?space=${encodeURIComponent('private:agent-a')}`,
    { token: a.data.token }
  );
  ok('Agent A 读取并解密', r.status === 200 && r.data.content.includes('简洁'), r.data);

  const list = await call('GET', '/v1/memory?space=private%3Aagent-a', {
    token: a.data.token,
  });
  ok('Agent A 列表', list.status === 200 && list.data.items.length === 1, list.data);

  const bReadA = await call(
    'GET',
    `/v1/memory/${w.data.id}?space=${encodeURIComponent('private:agent-a')}`,
    { token: b.data.token }
  );
  ok('Agent B 不能读 Agent A 私有空间', bReadA.status === 403, bReadA);

  const sharedW = await call('POST', '/v1/memory', {
    token: a.data.token,
    body: { space: 'shared:demo', content: '共享记忆：项目代号 Orion' },
  });
  ok('Agent A 写入共享空间', sharedW.status === 200, sharedW.data);

  const bReadShared = await call(
    'GET',
    `/v1/memory/${sharedW.data.id}?space=${encodeURIComponent('shared:demo')}`,
    { token: b.data.token }
  );
  ok('Agent B 读取共享空间', bReadShared.status === 200, bReadShared.data);

  const logout = await call('POST', '/v1/auth/logout', { token: a.data.token });
  ok('Agent A 登出', logout.status === 200);

  const after = await call(
    'GET',
    `/v1/memory/${w.data.id}?space=${encodeURIComponent('private:agent-a')}`,
    { token: a.data.token }
  );
  ok('登出后 token 失效', after.status === 401, after);

  // 确认存储里只有密文
  if (testStore === 'mysql') {
    const mysql = require('mysql2/promise');
    const c = config.mysql;
    let conn;
    if (c.url) {
      const u = new URL(c.url);
      if (c.allowPublicKeyRetrieval) u.searchParams.set('allowPublicKeyRetrieval', 'true');
      conn = await mysql.createConnection(u.toString());
    } else {
      conn = await mysql.createConnection({
        host: c.host,
        port: c.port,
        user: c.user,
        password: c.password,
        database: c.database,
        ...(c.allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
      });
    }
    const uid = require('../lib/auth').userIdFromPhone(phone);
    const prefix = `u/${Buffer.from(uid).toString('base64url')}/%`;
    const [rows] = await conn.query(
      'SELECT body FROM memory_objects WHERE k LIKE ?',
      [prefix]
    );
    const blob = rows.map((r) => r.body).join('\n');
    ok('MySQL 中不含明文 Memory', !blob.includes('回答尽量简洁'));
    await conn.query('DELETE FROM memory_objects WHERE k LIKE ?', [prefix]);
    await conn.end();
  } else {
    const files = [];
    const walk = (d) => {
      for (const n of fs.readdirSync(d)) {
        const f = path.join(d, n);
        if (fs.statSync(f).isDirectory()) walk(f);
        else files.push(f);
      }
    };
    walk(tmp);
    const blob = files
      .filter((f) => f.endsWith('.json'))
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('\n');
    ok('磁盘上不含明文 Memory', !blob.includes('回答尽量简洁'));
  }

  console.log(`\n${passed} checks passed (store=${testStore})`);
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});