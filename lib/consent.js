// Each request concerns one category. All storage calls, including applying a decision,
// are synchronous so a decision and its grant cannot interleave with revocation.
const { randomBytes } = require('node:crypto');
const catalog = require('./memory-types.json');
const lifetime = 5 * 60_000;
const retention = 24 * 60 * 60_000;
const prefix = '/v1/mk/requests';
const item = /^\/v1\/mk\/requests\/([0-9a-f]{32})(\/decision)?$/;

function fail(status, code) {
  throw Object.assign(new Error(code), { status, http: status, code });
}

function operations(input, allowed) {
  if (!Array.isArray(input) || input.length > allowed.length ||
      input.some(op => !allowed.includes(op)) || new Set(input).size !== input.length) {
    fail(400, 'MK_INVALID_OPERATIONS');
  }
  return ['read', 'write'].filter(op => input.includes(op));
}

function handleConsent({ path, method, body, userId, agent, owner, store, apply, now = Date.now() }) {
  const result = (data, status = 200) => {
    const { userId: internal, ...request } = data;
    return { status, request: { ...request, launchUri: 'memorykit://authorize/' + request.id } };
  };
  if (path === prefix && method === 'POST') {
    if (owner || !agent) fail(403, 'MK_AGENT_REQUIRED');
    if (!body || Object.keys(body).sort().join() !== 'operations,purpose,type') fail(400, 'MK_INVALID_REQUEST');
    const type = catalog.find(t => t.id === body.type);
    const ops = operations(body.operations, ['read', 'write']);
    if (!type || !ops.length || typeof body.purpose !== 'string' || !body.purpose.trim() ||
        body.purpose.length > 180 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(body.purpose)) fail(400, 'MK_INVALID_REQUEST');
    if (store.pending(userId, agent.id, now) >= 16) fail(429, 'MK_TOO_MANY_PENDING');
    const r = { id: randomBytes(16).toString('hex'), userId, agentId: agent.id, agentName: agent.name || agent.id,
      type: type.id, typeName: type.name, operations: ops, purpose: body.purpose.trim(), status: 'pending',
      approved: [], expiresAt: new Date(now + lifetime).toISOString() };
    store.put(r);
    return result(r, 201);
  }
  const match = item.exec(path);
  if (!match) fail(404, 'MK_NOT_FOUND');
  if (match[2] && !owner) fail(403, 'MK_OWNER_REQUIRED');
  const r = store.get(match[1]);
  if (!r || r.userId !== userId || (!owner && r.agentId !== agent?.id)) fail(404, 'MK_NOT_FOUND');
  const expired = r.status === 'pending' && Date.parse(r.expiresAt) <= now;
  if (!match[2] && method === 'GET') return result(expired ? { ...r, status: 'expired' } : r);
  if (!match[2] || method !== 'POST') fail(405, 'MK_METHOD_NOT_ALLOWED');
  if (expired) fail(410, 'MK_REQUEST_EXPIRED');
  if (r.status !== 'pending') fail(409, 'MK_ALREADY_DECIDED');
  if (!body || Object.keys(body).join() !== 'approved') fail(400, 'MK_INVALID_DECISION');
  const approved = operations(body.approved, r.operations);
  if (approved.length) apply(r, approved);
  const decision = { ...r, approved, status: approved.length ? 'approved' : 'denied' };
  store.put(decision);
  return result(decision);
}

function transientRequests() {
  const requests = new Map();
  return {
    get: id => requests.get(id),
    put: r => requests.set(r.id, r),
    pending(user, agent, now) {
      let count = 0;
      for (const [id, r] of requests) {
        const expires = Date.parse(r.expiresAt);
        if (expires + retention <= now) requests.delete(id);
        else if (r.userId === user && r.agentId === agent && expires > now && r.status === 'pending') count++;
      }
      return count;
    },
  };
}

module.exports = { prefix, handleConsent, transientRequests, retention };
