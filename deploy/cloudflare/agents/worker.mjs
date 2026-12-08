import { createHash, timingSafeEqual, hkdfSync, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import envelope from '../../../lib/cloud-envelope.js';

const type = 'mk.type.preference.travel';
const memories = '/v1/mk/memories';
const digest = value => createHash('sha256').update(value).digest();
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };

// Only the reader can open these short-lived handles. The invocation credential cannot decrypt one.
function sessionKey(env) {
  return hkdfSync('sha256', env.PAIRING_KEY, 'memorykit/agent-b' + (env.USER_CREDENTIAL ? ':' + digest(env.USER_CREDENTIAL).toString('hex') : ''), 'session-handle/v1', 32);
}
function wrapSession(env, token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey(env), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify([Date.now() + 600000, token]), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}
function unwrapSession(env, handle) {
  try {
    if (handle.length > 256) throw Error();
    const bytes = Buffer.from(handle, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', sessionKey(env), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const [expires, token] = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
    if (expires > Date.now() && typeof token === 'string') return token;
  } catch { /* Return the same error for expired and invalid handles. */ }
  fail(401, 'INVALID_SESSION');
}

async function vault(env, path, token, body) {
  let target = 'https://memorykit.internal';
  let client = env.MEMORYKIT;
  if (env.MEMORYKIT_ORIGIN) {
    const origin = new URL(env.MEMORYKIT_ORIGIN);
    if (origin.protocol !== 'https:' || origin.origin !== env.MEMORYKIT_ORIGIN)
      fail(503, 'INVALID_VAULT_ORIGIN');
    target = origin.origin;
    client = globalThis;
  }
  const reply = await client.fetch(target + path, {
    method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (!reply.headers.get('Content-Type')?.includes('application/json')) fail(502, 'VAULT_NON_JSON_' + reply.status);
  const data = await reply.json();
  if (!reply.ok) fail(reply.status, data.code || 'VAULT_REQUEST_FAILED');
  return data;
}

async function perform(env, path, input, token) {
  if (path === '/authorize') {
    return vault(env, '/v1/mk/requests', token, { type, purpose: input.purpose, operations: input.operations });
  }
  if (path === '/session/close') return vault(env, '/v1/auth/logout', token, {});
  if (path === '/compose') {
    if (typeof input.journal !== 'string' || !input.journal.trim() || input.journal.length > 12000)
      fail(400, 'INVALID_JOURNAL');
    if (!env.GENERATE) fail(503, 'MODEL_NOT_CONFIGURED');
    return env.GENERATE('compose', { journal: input.journal });
  }
  if (path === '/journal') {
    if (typeof input.journal !== 'string' || !input.journal.trim() || input.journal.length > 12000)
      fail(400, 'INVALID_JOURNAL');
    // Extract explicit habits only. A past journey alone does not establish a preference.
    const habitMarker = /(?:我(?:通常|总是|一般|喜欢|偏爱|习惯)|以后.*?(?:想|要|选)|下次.*?(?:还是|想|要)|优先)/;
    const habits = input.journal.split(/[。！？\n]/).map(sentence => {
      const match = habitMarker.exec(sentence);
      return match ? sentence.slice(match.index).trim() : '';
    }).filter(s =>
      s
      && /高铁|飞机|靠窗|过道|出发/.test(s)
      && !/不喜欢|不想|不再|不要/.test(s));
    if (!habits.length) return { remembered: false };
    const preference = habits.join('。') + '。';
    const record = envelope.seal(type, preference, env.CONTENT_KEY, undefined, env.USER_ID);
    const stored = await vault(env, memories, token, record);
    return { id: stored.id, remembered: true };
  }
  if (path === '/remember') {
    if (typeof input.preference !== 'string' || !input.preference.trim() || Buffer.byteLength(input.preference) > 65536)
      fail(400, 'INVALID_PREFERENCE');
    const record = envelope.seal(type, input.preference, env.CONTENT_KEY, undefined, env.USER_ID);
    const stored = await vault(env, memories, token, record);
    return { id: stored.id };
  }
  if (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 4096) fail(400, 'INVALID_TASK');
  const { items } = await vault(env, memories + '?type=' + type + '&limit=1', token);
  let preference = '';
  if (items.length) {
    const id = items[0].id;
    const record = await vault(env, memories + '/' + encodeURIComponent(id), token);
    preference = envelope.open(record, type, id, env.CONTENT_KEY, env.USER_ID);
  }
  const result = preference
    ? { recalled: true, message: input.task + ' · 规划时采用的出行偏好：' + preference,
      ...(input.includePreference === true && { preference }) }
    : { recalled: false, message: input.task + ' · 使用默认行程，没有可用偏好。' };
  if (input.generate === true) {
    if (!env.GENERATE) fail(503, 'MODEL_NOT_CONFIGURED');
    result.itinerary = await env.GENERATE('plan', { task: input.task, preference });
    // Recheck after generation so a revoked in-flight request cannot deliver memory to the App.
    await vault(env, memories + '?type=' + type + '&limit=1', token);
  }
  return result;
}

export default {
  async fetch(req, env) {
    const headers = { 'Cache-Control': 'no-store', 'X-MemoryKit-Agent': env.AGENT_ID,
      'X-MemoryKit-Version': env.VERSION.id, 'X-Content-Type-Options': 'nosniff' };
    const reply = (data, status = 200) => Response.json(data, { status, headers });
    try {
      if (!env.INVOKE_KEY || !timingSafeEqual(digest(req.headers.get('Authorization') || ''), digest('Bearer ' + env.INVOKE_KEY)))
        fail(401, 'UNAUTHORIZED');
      const path = new URL(req.url).pathname;
      const paths = env.AGENT_ID === 'agent-a' ? ['/authorize', '/remember', '/journal', '/compose'] : ['/authorize', '/plan', '/session/close'];
      if (!paths.includes(path)) fail(404, 'NOT_FOUND');
      if (req.method !== 'POST') fail(405, 'METHOD_NOT_ALLOWED');
      if (!req.headers.get('Content-Type')?.startsWith('application/json')) fail(415, 'JSON_REQUIRED');
      let input;
      try { input = await req.json(); } catch { fail(400, 'INVALID_JSON'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'INVALID_JSON');
      const handle = req.headers.get('X-Agent-Session');
      if ((handle && path !== '/plan' && path !== '/session/close') || (!handle && path === '/session/close'))
        fail(400, 'INVALID_SESSION_USE');
      if (env.USER_CREDENTIAL && !/^u_[a-f0-9]{20}$/.test(env.USER_ID || '')) fail(503, 'USER_CONTEXT_REQUIRED');
      const authenticated = handle ? null : await vault(env, env.USER_CREDENTIAL ? '/v1/auth/device-login' : '/v1/auth/login', null, {
        agent_id: env.AGENT_ID, pairing_key: env.PAIRING_KEY, ...(env.USER_CREDENTIAL && { credential: env.USER_CREDENTIAL }),
      });
      const token = handle ? unwrapSession(env, handle) : authenticated.token;
      headers['X-Agent-Session-Mode'] = handle ? 'resumed' : 'fresh';
      let keep = false;
      try {
      if (authenticated && env.USER_ID && authenticated.userId !== env.USER_ID) fail(401, 'USER_CONTEXT_MISMATCH');

        const result = await perform(env, path, input, token);
        if (path === '/plan' && !handle && input.keepSession === true) {
          result.session = wrapSession(env, token);
          keep = true;
        }
        return reply(result, path === '/remember' || path === '/journal' || path === '/authorize' ? 201 : 200);
      } finally {
        if (!handle && !keep) await vault(env, '/v1/auth/logout', token, {});
      }
    } catch (err) {
      return reply({ code: err.status ? err.code : 'AGENT_FAILED' }, err.status || 502);
    }
  },
};
