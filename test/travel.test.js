const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { createVault } = require('../travel/vault');
const { createDevice } = require('../travel/device');
const { listen, token } = require('../travel/http');
const { validEnvelope } = require('../travel/envelope');

const type = 'travel.preference';
const workerCode = fs.readFileSync(path.join(__dirname, '../travel/ui/agent.js'), 'utf8');
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
// Exercise the shipping worker code with its Web Worker message/fetch interface.
function agentWorker(base, credential) {
  let reply;
  const self = { postMessage: data => { reply = data; } };
  vm.runInNewContext(workerCode, { self, fetch: (url, options) => fetch(new URL(url, base), options) });
  self.onmessage({ data: { command: 'start', credential } });
  return async data => { await self.onmessage({ data }); return reply; };
}
test('出行偏好 · 单设备与独立密文服务', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'travel-v2-e2e-'));
  const cloudDir = path.join(temp, 'relay');
  const deviceDir = path.join(temp, 'device');
  const root = crypto.randomBytes(32), sync = token(), owner = token();
  const child = fork(path.join(__dirname, '../travel/cloud.js'), [], {
    env: { TRAVEL_SYNC_TOKEN: sync, TRAVEL_CLOUD_DIR: cloudDir, TRAVEL_CLOUD_PORT: '0' },
    execArgv: [], silent: true,
  });
  let cloudLog = '';
  child.stdout.on('data', d => { cloudLog += d; });
  child.stderr.on('data', d => { cloudLog += d; });
  t.after(() => { child.kill(); fs.rmSync(temp, { recursive: true, force: true }); });
  const [ready] = await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw Error('relay exited'); })]);

  // Observe actual HTTP bytes in the test process only. Never persist credentials or bodies.
  const traffic = [];
  let pauseRead, pauseWrite, unavailable = false;
  const tap = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = Buffer.concat(chunks).toString();
    const gate = req.method === 'GET' ? pauseRead : pauseWrite;
    if (gate) { gate.started.resolve(); await gate.resume.promise; }
    if (unavailable) { res.writeHead(503); res.end(); return; }
    const upstream = await fetch(ready.url + req.url, { method: req.method,
      headers: req.headers, body: input || undefined });
    const output = await upstream.text();
    traffic.push({ method: req.method, url: req.url, headers: req.headers, input, output });
    res.writeHead(upstream.status, { 'Content-Type': 'application/json' }); res.end(output);
  });
  const tapped = await listen(tap);
  t.after(() => { tap.closeAllConnections(); tap.close(); });
  const devLog = [];
  const boot = (key = root) => createVault({ directory: deviceDir, cloudURL: tapped, syncToken: sync,
    getRoot: () => key, audit: line => devLog.push(line) });
  let vault = boot();
  const device = createDevice(() => vault, owner);
  const base = await listen(device);
  t.after(() => { device.closeAllConnections(); device.close(); });
  async function api(route, credential, body) {
    const res = await fetch(base + route, { method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  }
  async function session(agent) {
    const res = await api('/control/session', owner, { agent });
    assert.equal(res.status, 200); return res.body.credential;
  }
  async function grant(agent, enabled) {
    const res = await api('/control/grants', owner, { agent, operation: agent === 'A' ? 'write' : 'read', enabled });
    assert.equal(res.status, 200);
  }
  const recall = (credential, category = type) => api('/agent/recall', credential, { type: category });
  const note = '合成标记-' + crypto.randomUUID();
  const updatedNote = '更新标记-' + crypto.randomUUID();
  const trip = '合成行程-' + crypto.randomUUID();
  const value = { mode: 'rail', note };
  const save = (credential, value) => api('/agent/remember', credential, { type, value });
  let A = await session('A'), B = await session('B');
  await t.test('默认关闭；Agent 凭证不能管理授权', async () => {
    assert.deepEqual((await api('/control/grants', owner)).body, { A: false, B: false });
    assert.equal((await save(A, value)).status, 403);
    assert.equal((await recall(B)).body.value, null);
    assert.equal((await api('/control/grants', A, { agent:'A', operation:'write', enabled:true })).status, 401);
    assert.equal((await api('/control/grants', B)).status, 401);
  });
  await t.test('A 仅写、B 仅读；其他类别不可见', async () => {
    await grant('A', true); await grant('B', true);
    assert.equal((await save(A, value)).status, 200);
    assert.equal((await save(A, {mode:'unknown',note:''})).status, 400);
    assert.equal((await save(A, {mode:'air',note:'\x00'.repeat(230)})).status, 400);
    assert.equal((await recall(A)).body.value, null);
    assert.equal((await save(B, value)).status, 403);
    assert.equal((await recall(B, 'other.preference')).body.value, null);
    assert.equal((await api('/agent/remember', A, { type:'other.preference', value })).status, 403);
  });
  await t.test('新 Worker 仅收到任务，自动召回 A 的偏好', async () => {
    B = await session('B');
    const before = traffic.length;
    const result = await agentWorker(base, B)({ command:'plan', task:trip });
    assert.ok(result.text.includes(note) && result.text.includes('铁路') && result.text.includes(trip));
    assert.ok(traffic.slice(before).some(r => r.method === 'GET'));
  });
  await t.test('撤销对旧会话、新会话和正在等待的召回即时生效', async () => {
    pauseRead = { started:deferred(), resume:deferred() };
    const pending = recall(B); await pauseRead.started.promise;
    await grant('B', false); pauseRead.resume.resolve(); pauseRead = undefined;
    assert.equal((await pending).body.value, null);
    const before = traffic.length;
    assert.equal((await recall(B)).body.value, null);
    B = await session('B');
    assert.equal((await recall(B)).body.value, null);
    assert.equal(traffic.length, before);
  });
  await t.test('A 继续更新；重新授权后新任务采用最新偏好', async () => {
    assert.equal((await save(A, {mode:'air',note:updatedNote})).status, 200);
    await grant('B', true);
    const result = await agentWorker(base, await session('B'))({ command:'plan', task:trip });
    assert.ok(result.text.includes(updatedNote) && result.text.includes('飞机') && !result.text.includes(note));
  });
  await t.test('并发更新按接收顺序提交；中途撤销 A 保留已提交版本', async () => {
    pauseWrite = { started:deferred(), resume:deferred() };
    const first = vault.remember(A, type, {mode:'rail',note:'第一条'});
    await pauseWrite.started.promise;
    const second = vault.remember(A, type, {mode:'car',note:'第二条'});
    pauseWrite.resume.resolve(); pauseWrite = undefined;
    await Promise.all([first,second]); B = await session('B');
    assert.equal((await recall(B)).body.value.mode,'car');
    pauseWrite = { started:deferred(), resume:deferred() };
    const pending = save(A, value); await pauseWrite.started.promise;
    await grant('A',false); pauseWrite.resume.resolve(); pauseWrite = undefined;
    assert.equal((await pending).status,403); assert.equal((await recall(B)).body.value.mode,'car');
    await grant('A',true);
  });
  await t.test('同步失败可重试；重启保持授权和最新记录', async () => {
    unavailable = true;
    assert.equal((await save(A, value)).status, 502);
    unavailable = false;
    assert.equal((await recall(B)).body.value.mode, 'car');
    assert.equal((await save(A, { mode:'air', note:updatedNote })).status, 200);
    await grant('B', false); vault = boot();
    assert.equal((await recall(B)).status, 401);
    B = await session('B');
    assert.equal((await recall(B)).body.value, null);
    assert.deepEqual((await api('/control/grants',owner)).body,{A:true,B:false});
    await grant('B',true);
    assert.equal((await recall(B)).body.value.note, updatedNote);
  });
  await t.test('密文服务收发、落盘、日志和配置均不含测试正文或设备根密钥', () => {
    const files = fs.readdirSync(path.join(cloudDir,'objects'));
    assert.deepEqual(fs.readdirSync(cloudDir),['objects']);
    assert.ok(files.length >= 2);
    const disk = files.map(f=>fs.readFileSync(path.join(cloudDir,'objects',f),'utf8'));
    for (const item of disk) assert.ok(validEnvelope(JSON.parse(item)));
    for (const r of traffic) {
      assert.match(r.url, /^\/v2\/objects\/[0-9a-f]{32}$/);
      assert.ok(validEnvelope(JSON.parse(r.method === 'PUT' ? r.input : r.output)));
    }
    assert.match(cloudLog, /cloud PUT 200/); assert.match(cloudLog, /cloud GET 200/);
    const surface = JSON.stringify([traffic,disk,cloudLog,devLog]);
    for (const marker of [type, note, updatedNote, trip, '第一条', '第二条',root.toString('hex'),root.toString('base64')]) {
      assert.equal(surface.includes(marker), false, '检测到测试标记或密钥');
    }
    t.diagnostic('隐私取证：实际转发 '+traffic.length+' 次密文 HTTP 请求；'+files.length+' 个落盘对象均为固定长度 v2 信封；合成标记命中 0。');
    t.diagnostic('云端进程仅获同步凭证、存储目录和端口；请求及备份可见字段 data / iv / tag / v，填充载荷 1024 字节。');
  });
  await t.test('同一份云端备份无法用另一把根密钥解密', async () => {
    vault = boot(crypto.randomBytes(32)); B = await session('B');
    const res = await recall(B); assert.equal(res.status, 502); assert.equal(res.body.error,'密文校验失败');
  });
});
