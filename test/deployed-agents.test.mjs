import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import worker from '../deploy/cloudflare/agents/worker.mjs';

test('deployed travel agents isolate callers, retain only encrypted reader sessions and recheck grants', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 3072, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  let granted = true, stored;
  const sessions = new Map();
  const reply = (data, status = 200) => Response.json(data, { status });
  const vault = { async fetch(url, init) {
    const path = new URL(url).pathname;
    const body = init.body && JSON.parse(init.body);
    if (path === '/v1/auth/login') {
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, body.agent_id);
      return reply({ token });
    }
    const token = init.headers.Authorization.slice(7);
    assert(sessions.has(token));
    if (path === '/v1/auth/logout') { sessions.delete(token); return reply({ ok: true }); }
    if (!granted) return reply({ code: 'MK_READ_NOT_AUTHORIZED' }, 403);
    if (init.method === 'POST') { assert.equal(sessions.get(token), 'agent-a'); stored = body; return reply({ id: body.id }, 201); }
    assert.equal(sessions.get(token), 'agent-b');
    return reply(path.endsWith('/memories') ? { items: [{ id: stored.id }] } : stored);
  } };
  const env = (id, key) => ({ AGENT_ID: id, PAIRING_KEY: randomBytes(32).toString('hex'), INVOKE_KEY: id + '-caller',
    CONTENT_KEY: key, VERSION: { id }, MEMORYKIT: vault });
  const a = env('agent-a', keys.publicKey), b = env('agent-b', keys.privateKey);
  const call = (agent, path, body, session, key = agent.INVOKE_KEY) => worker.fetch(new Request('https://fixture.test' + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json',
      ...(session && { 'X-Agent-Session': session }) }, body: JSON.stringify(body),
  }), agent);
  assert.equal((await call(a, '/remember', {}, null, b.INVOKE_KEY)).status, 401);
  assert.equal((await call(a, '/plan', {})).status, 404);
  assert.equal((await call(b, '/remember', {})).status, 404);
  assert.equal((await call(b, '/compose', {journal:'旅途片段'})).status,404);
  let composed;
  a.GENERATE=async(purpose,input)=>{composed={purpose,input};return {title:'随记',body:'今天在湖边散步。'};};
  const draftResponse=await call(a,'/compose',{journal:'今天在湖边散步。'});
  assert.equal(draftResponse.status,200);
  assert.deepEqual(await draftResponse.json(),{title:'随记',body:'今天在湖边散步。'});
  assert.deepEqual(composed,{purpose:'compose',input:{journal:'今天在湖边散步。'}});
  assert.equal(stored,undefined,'Composing a draft does not persist memory');
  assert.equal((await call(a,'/compose',{journal:''})).status,400);
  const sample = '合成样例：优先铁路';
  assert.equal((await call(a, '/remember', { preference: sample })).status, 201);
  assert(!JSON.stringify(stored).includes(sample));
  assert.equal(sessions.size, 0);
  const mobile = await call(b, '/plan', { task: '行程', includePreference: true });
  assert.equal((await mobile.json()).preference, sample);
  const first = await call(b, '/plan', { task: '行程', keepSession: true });
  assert.equal(first.headers.get('X-Agent-Session-Mode'), 'fresh');
  const { message, session } = await first.json();
  assert(message.endsWith(sample));
  assert.equal(sessions.size, 1);
  assert(!session.includes([...sessions.keys()][0]));
  assert.equal((await call(b, '/plan', { task: '行程' }, 'invalid')).status, 401);
  const diary = '周六去了杭州。沿苏堤慢慢散步。我通常优先坐高铁，喜欢靠窗，上午十一点以后出发。';
  const beforeDiary = stored;
  assert.equal((await call(a, '/journal', {journal:'今天坐了飞机，沿途看到了云。'})).status, 201);
  assert.equal(stored, beforeDiary, 'An event must not become a lasting preference');
  assert.equal((await call(a, '/journal', {journal:'我不喜欢坐飞机。'})).status, 201);
  assert.equal(stored, beforeDiary);
  assert.equal((await call(a, '/journal', {journal:diary})).status, 201);
  const readDiary = await call(b, '/plan', {task:'杭州一日游',includePreference:true});
  assert.equal((await readDiary.json()).preference,'我通常优先坐高铁，喜欢靠窗，上午十一点以后出发。');
  assert.equal((await call(a, '/journal', {journal:diary})).status, 201, 'Existing grant permits another journal without a new request');
  let generated;
  b.GENERATE = async (purpose, input) => {
    generated = {purpose,input};
    granted = false;
    return {title:'候选行程',body:'按偏好安排'};
  };
  const revokedInFlight = await call(b, '/plan', {task:'周末出行',generate:true});
  assert.equal(revokedInFlight.status,403);
  assert.equal(generated.purpose,'plan');
  assert.equal(generated.input.preference,'我通常优先坐高铁，喜欢靠窗，上午十一点以后出发。');
  assert.deepEqual(await revokedInFlight.json(),{code:'MK_READ_NOT_AUTHORIZED'});
  granted = true;
  await call(a,'/journal',{journal:'今天去了杭州沿苏堤散步我通常优先坐高铁喜欢靠窗上午十一点以后出发'});
  const fromSpeech=await call(b,'/plan',{task:'出行',includePreference:true});
  assert.equal((await fromSpeech.json()).preference,'我通常优先坐高铁喜欢靠窗上午十一点以后出发。');
  granted = false;
  for (const handle of [session, null]) {
    const denied = await call(b, '/plan', { task: '行程' }, handle);
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { code: 'MK_READ_NOT_AUTHORIZED' });
  }
  assert.equal((await call(b, '/session/close', {}, session)).status, 200);
  assert.equal(sessions.size, 0);
});

test('ECS ingress forwards session handles to its bound Agent and preserves the origin receipt', async () => {
  const { default: ingress } = await import('../deploy/mobilecloud/agents/ingress.mjs');
  const input = new Request('https://public.example/plan', {
    method: 'POST', body: '{}', headers: {
      'Content-Type': 'application/json', Authorization: 'Bearer caller', 'X-Agent-Session': 'reader-session',
      'X-MemoryKit-Runtime': 'client-value', Cookie: 'client-cookie',
    },
  });
  const ECS_AGENT = { async fetch(url, init) {
    assert.equal(url, 'http://agent.internal/plan');
    assert.equal(init.headers.get('authorization'), 'Bearer caller');
    assert.equal(init.headers.get('x-agent-session'), 'reader-session');
    assert.equal(init.headers.has('x-memorykit-runtime'), false);
    assert.equal(init.headers.has('cookie'), false);
    assert.equal(await new Response(init.body).text(), '{}');
    return Response.json({ code: 'MK_READ_NOT_AUTHORIZED' }, {
      status: 403, headers: { 'X-MemoryKit-Runtime': 'ecs-systemd' },
    });
  } };
  const result = await ingress.fetch(input, { ECS_AGENT });
  assert.equal(result.status, 403);
  assert.equal(result.headers.get('x-memorykit-runtime'), 'ecs-systemd');
});
