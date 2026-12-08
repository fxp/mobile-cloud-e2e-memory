const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const catalog = require('./memory-types.json');
const account = require('./owner-account');
const consent = require('./consent');
const memorySchema = require('./memory-schema');

const agents = [{ id: 'agent-a', name: 'Agent A' }, { id: 'agent-b', name: 'Agent B' }];
const types = new Set(catalog.map(t => t.id));
const idPattern = /^mem_[0-9a-f]{24}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const stamp = () => new Date().toISOString();
const status = g => !g ? 'notDetermined' : g.read || g.write ? 'authorized' : 'denied';
function fail(http, code, message = code) { throw Object.assign(new Error(message), { http, code }); }
function reply(data, http = 200) {
  return Response.json(data, { status: http, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
function knownAgent(id) { if (!agents.some(a => a.id === id)) fail(400, 'MK_UNKNOWN_AGENT'); }
function knownType(type) { if (!types.has(type)) fail(400, 'MK_UNKNOWN_TYPE'); }
function limit(value, fallback) {
  const n = Number(value || fallback);
  if (!Number.isSafeInteger(n) || n < 1) fail(400, 'MK_INVALID_LIMIT');
  return Math.min(n, 200);
}
async function bodyOf(req, maxBytes = 96 * 1024) {
  if (!req.body || req.headers.get('Content-Length') === '0') return {};
  const reader = req.body.getReader(), decoder = new TextDecoder();
  let text = '', length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) { await reader.cancel(); fail(413, 'MK_TOO_LARGE'); }
    text += decoder.decode(value, { stream: true });
  }
  if (!length) return {};
  if (!/^application\/json(?:;|$)/i.test(req.headers.get('Content-Type') || '')) fail(415, 'MK_JSON_REQUIRED');
  try { const obj = JSON.parse(text + decoder.decode()); if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj; }
  catch { /* Report malformed input without echoing it. */ }
  fail(400, 'MK_INVALID_JSON');
}
function requireEnvelope(b) {
  const e = b.envelope;
  const encoded = (s, min, max) => typeof s === 'string' && s.length >= min && s.length <= max && /^[A-Za-z0-9_-]+$/.test(s);
  if (Object.keys(b).sort().join() !== 'envelope,id,type' || !idPattern.test(b.id) ||
      !e || Object.keys(e).sort().join() !== 'alg,data,iv,tag,v,wrappedKey' ||
      e.v !== 1 || e.alg !== 'RSA-OAEP-256+A256GCM' || !encoded(e.iv, 16, 16) ||
      !encoded(e.tag, 22, 22) || !encoded(e.wrappedKey, 512, 512) || !encoded(e.data, 2, 550000)) {
    fail(400, 'MK_ENVELOPE_REQUIRED', '需要 Agent 端加密的记忆信封');
  }
}

class EnvelopeVault {
  constructor({ db, transaction, env, userId }) {
    this.userId = userId;
    this.db = db;
    this.transaction = transaction;
    this.env = env;
    this.db.schema(`
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, agent TEXT, status TEXT, expires INTEGER, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS requests_by_agent ON requests(agent,status,expires);
      CREATE TABLE IF NOT EXISTS login_limits (peer TEXT PRIMARY KEY, attempts INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, principal TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS grants (agent TEXT, type TEXT, json TEXT NOT NULL, PRIMARY KEY(agent,type));
      CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, type TEXT, source TEXT, created TEXT, envelope TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS memories_by_type ON memories(type,created DESC);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, agent TEXT, type TEXT, action TEXT, result TEXT, json TEXT NOT NULL);
    `);
  }

  rows(sql, ...args) { return this.db.rows(sql, ...args); }
  event(agentId, type, action, result, extra = {}) {
    const event = { at: stamp(), agentId, type, action, result, ...extra };
    this.db.run('INSERT INTO events(agent,type,action,result,json) VALUES(?,?,?,?,?)',
      agentId, type, action, result, JSON.stringify(event));
  }
  grant(agent, type) {
    const row = this.rows('SELECT json FROM grants WHERE agent=? AND type=?', agent, type)[0];
    if (!row) return null;
    const g = JSON.parse(row.json);
    return g.expiresAt && Date.parse(g.expiresAt) <= Date.now() ? null : g;
  }
  grants(agent) {
    return catalog.map(t => this.grant(agent, t.id)).filter(g => g).map(g => ({ ...g, status: status(g) }));
  }
  require(agent, type, op, action) {
    if (!this.grant(agent, type)?.[op]) {
      this.event(agent, type, action, 'DENIED');
      fail(403, op === 'read' ? 'MK_READ_NOT_AUTHORIZED' : 'MK_WRITE_NOT_AUTHORIZED');
    }
  }
  login(principal, key) {
    let expected;
    try { expected = JSON.parse(this.env.PAIRING_HASHES)[principal]; } catch { fail(503, 'MK_NOT_CONFIGURED'); }
    if (!/^[a-f0-9]{64}$/.test(expected || '') || typeof key !== 'string' || key.length !== 43 ||
        !timingSafeEqual(Buffer.from(hash(key)), Buffer.from(expected))) fail(401, 'MK_PAIRING_DENIED');
    return this.session(principal, principal, 900);
  }
  accountLogin(input, peer) {
    const config = this.env.OWNER_ACCOUNT && JSON.parse(this.env.OWNER_ACCOUNT);
    if (!config) fail(503, 'MK_ACCOUNT_NOT_CONFIGURED', '账户尚未配置');
    const now = Date.now();
    this.db.run('DELETE FROM login_limits WHERE until<=?', now);
    const bucket = this.rows('SELECT * FROM login_limits WHERE peer=?', peer)[0];
    if (bucket && bucket.attempts >= account.maxAttempts) fail(429, 'MK_LOGIN_LIMIT', '尝试次数过多，请稍后再试');
    if (!account.matchesAccount(config, input)) {
      this.db.run('INSERT OR REPLACE INTO login_limits VALUES(?,?,?)', peer,
        (bucket?.attempts || 0) + 1, bucket?.until || now + account.windowMs);
      fail(401, 'MK_BAD_LOGIN', '用户名或密码不正确');
    }
    this.db.run('DELETE FROM login_limits WHERE peer=?', peer);
    return this.session('owner', 'account:' + hash(config.digest), account.sessionSeconds);
  }
  session(principal, storedPrincipal, ttl) {
    const token = randomBytes(32).toString('base64url');
    this.db.run('DELETE FROM sessions WHERE expires<=?', Date.now());
    this.db.run('INSERT INTO sessions VALUES(?,?,?)', hash(token), storedPrincipal, Date.now() + ttl * 1000);
    return reply({ token, userId: this.userId, expiresIn: ttl, role: principal === 'owner' ? 'owner' : 'agent',
      ...(principal !== 'owner' && { agentId: principal }) });
  }
  update(agent, type, b, partial) {
    knownType(type);
    const g = this.grant(agent, type);
    if (partial && Object.hasOwn(b, 'if_updated_at') && (g?.updatedAt ?? null) !== b.if_updated_at) fail(409, 'MK_GRANT_CHANGED');
    let read, write, expiresAt;
    if (partial) {
      if (!['read', 'write'].includes(b.operation) || typeof b.enabled !== 'boolean') fail(400, 'MK_INVALID_GRANT');
      read = b.operation === 'read' ? b.enabled : Boolean(g?.read);
      write = b.operation === 'write' ? b.enabled : Boolean(g?.write);
      expiresAt = g?.expiresAt ?? null;
    } else {
      if ((typeof b.read !== 'boolean' && typeof b.write !== 'boolean') ||
          (b.read !== undefined && typeof b.read !== 'boolean') || (b.write !== undefined && typeof b.write !== 'boolean')) fail(400, 'MK_INVALID_GRANT');
      read = b.read === true; write = b.write === true;
      const seconds = b.expires_in ?? 0;
      if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 315360000) fail(400, 'MK_INVALID_EXPIRY');
      expiresAt = seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null;
    }
    const updatedAt = new Date(Math.max(Date.now(), (Date.parse(g?.updatedAt) || 0) + 1)).toISOString();
    const grant = { type, read, write, expiresAt, updatedAt, grantedAt: g?.grantedAt || updatedAt };
    this.db.run('INSERT OR REPLACE INTO grants VALUES(?,?,?)', agent, type, JSON.stringify(grant));
    this.event(agent, type, 'grant', 'OK', { actor: 'owner', read, write, expiresAt });
    return reply({ grant });
  }
  controls(path, method, q, b) {
    if (path === '/v1/mk/agents' && method === 'GET') {
      return reply({ agents: agents.map(a => ({ ...a, scopes: [], grants: this.grants(a.id) })) });
    }
    if (path === '/v1/mk/grants') {
      const agent = b.agent_id ?? q.get('agent_id');
      if (method === 'GET' && !agent) return reply({ grants: agents.map(a => ({ agentId: a.id, grants: this.grants(a.id) })) });
      knownAgent(agent);
      if (method === 'GET') return reply({ grants: this.grants(agent) });
      if (['PUT', 'PATCH'].includes(method)) return this.update(agent, b.type, b, method === 'PATCH');
      if (method === 'DELETE') {
        const type = b.type ?? q.get('type'); knownType(type);
        const revoked = this.db.run('DELETE FROM grants WHERE agent=? AND type=?', agent, type) > 0;
        this.event(agent, type, 'revoke', revoked ? 'OK' : 'NOOP', { actor: 'owner' });
        return reply({ type, revoked, status: 'notDetermined' });
      }
    }
    const match = /^\/v1\/mk\/agents\/([^/]+)\/grants$/.exec(path);
    if (match && method === 'DELETE') {
      const agent = match[1]; knownAgent(agent);
      const revoked = this.db.run('DELETE FROM grants WHERE agent=?', agent) > 0;
      this.event(agent, null, 'revoke_agent', revoked ? 'OK' : 'NOOP', { actor: 'owner' });
      return reply({ agentId: agent, revoked, status: 'notDetermined' });
    }
    if (path === '/v1/mk/audit' && method === 'GET') {
      const clauses = [], args = [];
      for (const [param, col] of [['agent_id','agent'], ['type','type'], ['action','action'], ['result','result']]) {
        if (q.get(param)) { clauses.push(col + '=?'); args.push(q.get(param)); }
      }
      const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
      const items = this.rows('SELECT json FROM events' + where + ' ORDER BY seq DESC LIMIT ?', ...args, limit(q.get('limit'), 50));
      return reply({ items: items.reverse().map(row => JSON.parse(row.json)) });
    }
    fail(404, 'MK_NOT_FOUND');
  }
  records(agent, path, method, q, b) {
    if (path === '/v1/mk/memories') {
      if (method === 'POST') {
        knownType(b.type); this.require(agent, b.type, 'write', 'write'); requireEnvelope(b);
        if (this.rows('SELECT id FROM memories WHERE id=?', b.id).length) fail(409, 'MK_DUPLICATE_ID');
        const createdAt = stamp();
        this.db.run('INSERT INTO memories VALUES(?,?,?,?,?)', b.id, b.type, agent, createdAt, JSON.stringify(b.envelope));
        this.event(agent, b.type, 'write', 'OK');
        return reply({ id: b.id, type: b.type, createdAt }, 201);
      }
      if (method === 'GET') {
        const type = q.get('type');
        if (type) { knownType(type); this.require(agent, type, 'read', 'list'); }
        const allowed = type ? [type] : this.grants(agent).filter(g => g.read).map(g => g.type);
        const items = allowed.length ? this.rows('SELECT id,type,source AS agentId,created AS createdAt FROM memories WHERE type IN (' +
          allowed.map(() => '?').join(',') + ') ORDER BY created DESC,rowid DESC LIMIT ?', ...allowed, limit(q.get('limit'), 100)) : [];
        return reply({ items, total: items.length });
      }
    }
    const id = path.slice('/v1/mk/memories/'.length);
    if (!idPattern.test(id) || !['GET', 'DELETE'].includes(method)) fail(404, 'MK_NOT_FOUND');
    const row = this.rows('SELECT * FROM memories WHERE id=?', id)[0];
    if (!row) fail(404, 'MK_NOT_FOUND');
    const del = method === 'DELETE';
    this.require(agent, row.type, del ? 'write' : 'read', del ? 'delete' : 'read');
    if (del) this.db.run('DELETE FROM memories WHERE id=?', id);
    this.event(agent, row.type, del ? 'delete' : 'read', 'OK');
    return del ? reply({ id, deleted: true }) : reply({ id, type: row.type, agentId: row.source, createdAt: row.created, envelope: JSON.parse(row.envelope) });
  }
  dispatch(req, b) {
    const { pathname: path, searchParams: q } = new URL(req.url);
    const method = req.method;
    if (method === 'POST' && path === '/v1/owner/login') {
      if (Object.hasOwn(b, 'username') || Object.hasOwn(b, 'password')) {
        const peer = hash(req.headers.get('CF-Connecting-IP') || 'local');
        return this.accountLogin(b, peer);
      }
      return this.login('owner', b.pairing_key);
    }
    if (method === 'POST' && path === '/v1/auth/login') {
      knownAgent(b.agent_id); return this.login(b.agent_id, b.pairing_key);
    }
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get('Authorization') || '');
    if (!bearer) fail(401, 'MK_LOGIN_REQUIRED');
    const digest = hash(bearer[1]);
    let principal = this.rows('SELECT principal FROM sessions WHERE digest=? AND expires>?', digest, Date.now())[0]?.principal;
    if (principal?.startsWith('account:')) {
      const config = this.env.OWNER_ACCOUNT && JSON.parse(this.env.OWNER_ACCOUNT);
      principal = config && principal === 'account:' + hash(config.digest) ? 'owner' : null;
    }
    if (!principal) fail(401, 'MK_LOGIN_REQUIRED');
    if (path === '/v1/whoami' && method === 'GET') {
      return reply({ userId: this.userId, role: principal === 'owner' ? 'owner' : 'agent',
        agentId: principal === 'owner' ? null : principal, sid: digest.slice(0, 32) });
    }
    if (path === '/v1/auth/logout' && method === 'POST') {
      this.db.run('DELETE FROM sessions WHERE digest=?', digest); return reply({ ok: true });
    }
    if (path === consent.prefix || path.startsWith(consent.prefix + '/')) {
      const store = {
        get: id => {
          const row = this.rows('SELECT json FROM requests WHERE id=?', id)[0];
          return row && JSON.parse(row.json);
        },
        put: r => this.db.run('INSERT OR REPLACE INTO requests VALUES(?,?,?,?,?)',
          r.id, r.agentId, r.status, Date.parse(r.expiresAt), JSON.stringify(r)),
        pending: (_user, agent, now) => {
          this.db.run('DELETE FROM requests WHERE expires<=?', now - consent.retention);
          return this.rows("SELECT count(*) AS n FROM requests WHERE agent=? AND status='pending' AND expires>?", agent, now)[0].n;
        },
      };
      const result = consent.handleConsent({ path, method, body: b, userId: this.userId, owner: principal === 'owner',
        agent: agents.find(a => a.id === principal), store, apply: (r, approved) => {
          for (const operation of approved) this.update(r.agentId, r.type, { operation, enabled: true }, true);
        } });
      return reply(result.request, result.status);
    }
    if (path === '/v1/mk/types' && method === 'GET') return reply({ schema: 'memorykit/v1', recordSchema: memorySchema.VERSION, types: catalog });
    if (path === '/v1/mk/schema' && method === 'GET') return reply(memorySchema.schema);
    if (path === '/v1/mk/status' || path === '/v1/mk/memories' || path.startsWith('/v1/mk/memories/')) {
      if (principal === 'owner') fail(403, 'MK_AGENT_REQUIRED');
      if (path === '/v1/mk/status' && method === 'GET') return reply({ agentId: principal, types: catalog.map(t => {
        const g = this.grant(principal, t.id);
        return { type: t.id, name: t.name, read: Boolean(g?.read), write: Boolean(g?.write), status: status(g) };
      }) });
      return this.records(principal, path, method, q, b);
    }
    if (principal !== 'owner') fail(403, 'MK_OWNER_REQUIRED');
    return this.controls(path, method, q, b);
  }
  async fetch(req, parsed) {
    try {
      const path = new URL(req.url).pathname;
      const maxBytes = path === '/v1/mk/memories' && req.method === 'POST' ? 600 * 1024 : 96 * 1024;
      // The self-service gateway already bounded/parsed the body. Reusing it keeps
      // its device check and this dispatch in the same synchronous turn.
      const b = parsed === undefined ? await bodyOf(req, maxBytes) : parsed;
      // No await between the grant check and data operation. Commit DENIED audit events as well.
      return this.transaction(() => {
        try { return this.dispatch(req, b); } catch (e) { if (e.http) return reply({ error: e.message, code: e.code }, e.http); throw e; }
      });
    } catch (e) { return reply({ error: e.http ? e.message : '服务暂时不可用', ...(e.http && { code: e.code }) }, e.http || 500); }
  }
}

async function serveKit(req, { store, api, asset, authMode = 'paired' }) {
  const url = new URL(req.url);
  if (req.headers.get('Origin') && req.headers.get('Origin') !== url.origin) return reply({ error: '来源不符' }, 403);
  if (req.method === 'GET' && url.pathname === '/health') return reply({
    ok: true, service: 'memorykit', authMode, store, contentMode: 'agent-envelope-v1',
  });
  if (['/', '/memorykit', '/v1/mk/console'].includes(url.pathname)) return Response.redirect(url.origin + '/memorykit/', 302);
  if (['GET', 'HEAD'].includes(req.method) && url.pathname.startsWith('/memorykit/')) {
    const file = url.pathname.slice('/memorykit/'.length) || 'index.html';
    if (!['index.html','open.html','open.js','app.js','style.css','sw.js','manifest.webmanifest','icon-192.png','icon-512.png'].includes(file)) return reply({ error: 'Unknown asset' }, 404);
    const resource = await asset(file, req);
    const result = new Response(resource.body, resource);
    result.headers.set('Cache-Control', 'no-store');
    result.headers.set('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    result.headers.set('Referrer-Policy', 'no-referrer');
    result.headers.set('X-Content-Type-Options', 'nosniff');
    return result;
  }
  if (!url.pathname.startsWith('/v1/')) return reply({ error: 'Unknown route' }, 404);
  return api(req);
}

module.exports = { EnvelopeVault, serveKit };
