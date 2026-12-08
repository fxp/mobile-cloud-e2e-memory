import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import envelope from '../lib/cloud-envelope.js';
import agent from '../deploy/cloudflare/agents/worker.mjs';

test('standalone vault persists only envelopes and enforces live consent after restart', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memorykit-standalone-'));
  const data = path.join(root, 'vault'), profile = path.join(root, 'clients');
  const type = 'mk.type.preference.travel', list = '/v1/mk/memories';
  const marker = 'synthetic-' + randomUUID();
  const secret = file => fs.readFileSync(path.join(profile, file), 'utf8').trim();
  const nativeFetch = globalThis.fetch;
  let proc, origin, logs = '';
  async function stop() {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const stopped = once(proc, 'exit');
      proc.kill('SIGTERM');
      await stopped;
    }
  }
  t.after(async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); });
  execFileSync(process.execPath, ['deploy/cloudflare/init-profile.cjs', profile]);
  async function start() {
    proc = spawn(process.execPath, ['deploy/mobilecloud/service.js'], {
      env: { BIND_HOST: '127.0.0.1', PORT: '0', MEMORYKIT_DATA_DIR: data,
        MEMORYKIT_VERIFIERS_FILE: path.join(profile, 'worker-secrets.json') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stderr.on('data', chunk => { logs += chunk; });
    const chunk = await Promise.race([once(proc.stdout, 'data').then(([bytes]) => bytes.toString()),
      once(proc, 'exit').then(() => { throw Error('Standalone vault exited during startup'); })]);
    logs += chunk;
    proc.stdout.on('data', more => { logs += more; });
    origin = 'http://127.0.0.1:' + /ready on port (\d+)/.exec(chunk)[1];
  }
  async function api(route, expected, token, body, method = body ? 'POST' : 'GET') {
    const res = await nativeFetch(origin + route, { method, headers: {
      ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }),
    }, body: body && JSON.stringify(body) });
    assert.equal(res.status, expected, method + ' ' + route);
    return res.json();
  }
  await start();
  const reader = () => api('/v1/auth/login', 200, null, { agent_id: 'agent-b', pairing_key: secret('agent-b/pairing.key') });
  const owner = await api('/v1/owner/login', 200, null, JSON.parse(secret('owner-login.json')));
  const writer = await api('/v1/auth/login', 200, null, { agent_id: 'agent-a', pairing_key: secret('agent-a/pairing.key') });
  assert.equal((await api('/v1/mk/types', 200, writer.token)).recordSchema, 'memorykit/2');
  assert.equal((await api('/v1/mk/schema', 200, writer.token)).properties.schema.const, 'memorykit/2');
  const oldReader = await reader();
  await api(list + '?type=' + type, 403, oldReader.token);
  let readRequest;
  for (const [token, operations, approved] of [[writer.token, ['write'], ['write']], [oldReader.token, ['read','write'], ['read']]]) {
    const req = await api('/v1/mk/requests', 201, token, { type, operations, purpose: '行程规划' });
    const route = '/v1/mk/requests/' + req.id + '/decision';
    assert.deepEqual((await api(route, 200, owner.token, { approved })).approved, approved);
    if (token === oldReader.token) readRequest = route;
  }
  const record = envelope.seal(type, marker, secret('agent-a/travel.public.pem'));
  await api(list, 400, writer.token, { id: record.id, type, content: marker });
  await api(list, 201, writer.token, record);
  const sqlite = new DatabaseSync(path.join(data, 'vault.sqlite'), { readOnly: true });
  try {
    assert.deepEqual(JSON.parse(sqlite.prepare('SELECT envelope FROM memories').get().envelope), record.envelope);
  } finally { sqlite.close(); }
  function inspectStorage() {
    for (const file of fs.readdirSync(data)) {
      const bytes = fs.readFileSync(path.join(data, file));
      for (const forbidden of [marker, 'PRIVATE KEY', writer.token, oldReader.token])
        assert(!bytes.includes(Buffer.from(forbidden)), 'unexpected plaintext in ' + file);
    }
  }
  inspectStorage();
  await stop();
  await start();
  const me = await api('/v1/whoami', 200, owner.token);
  assert.equal(me.userId, owner.userId);
  const detail = list + '/' + record.id;
  assert.deepEqual((await api(detail, 200, oldReader.token)).envelope, record.envelope);
  await api(detail, 403, writer.token);
  await api(list, 403, oldReader.token, record);

  // Exercise the production Agent B handler with its deploy-time HTTPS vault origin.
  // Only the test transport maps that specific destination to the actual loopback service.
  t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.equal(new URL(url).origin, 'https://kit.example.test');
    assert.equal(options.redirect, 'manual');
    return nativeFetch(String(url).replace('https://kit.example.test', origin), options);
  });
  const env = { AGENT_ID: 'agent-b', PAIRING_KEY: secret('agent-b/pairing.key'), CONTENT_KEY: secret('agent-b/travel.private.pem'),
    INVOKE_KEY: 'synthetic-caller', VERSION: { id: 'test' }, MEMORYKIT_ORIGIN: 'https://kit.example.test' };
  const plan = handle => agent.fetch(new Request('https://agent.example.test/plan', {
    method: 'POST', headers: { Authorization: 'Bearer synthetic-caller', 'Content-Type': 'application/json',
      ...(handle && { 'X-Agent-Session': handle }) }, body: JSON.stringify({ task: '合成任务', keepSession: true }),
  }), env);
  const result = await (await plan()).json();
  assert(result.recalled && result.message.endsWith(marker) && result.session);
  await api('/v1/mk/grants', 200, owner.token, { agent_id: 'agent-b', type, operation: 'read', enabled: false }, 'PATCH');
  await api(readRequest, 409, owner.token, { approved: ['read'] });
  for (const handle of [result.session, null]) assert.equal((await plan(handle)).status, 403);
  for (const token of [oldReader.token, (await reader()).token]) {
    await api(detail, 403, token);
    await api(list + '?type=' + type, 403, token);
  }
  assert(!JSON.stringify(await api('/v1/mk/audit', 200, owner.token)).includes(marker));
  inspectStorage();
  assert(!logs.includes(marker));
});
