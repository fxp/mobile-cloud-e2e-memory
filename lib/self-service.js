'use strict';

const { createHash, createHmac, createPublicKey, randomBytes, randomInt, timingSafeEqual, verify } = require('node:crypto');
const digest = value => createHash('sha256').update(value).digest('hex');
const opaque = () => randomBytes(32).toString('base64url');
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };
const roles = new Set(['agent-a', 'agent-b']);
const travel = 'mk.type.preference.travel';
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function bytes(req) {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader(), chunks = [];
  let size = 0;
  const maxBytes = req.method === 'POST' && new URL(req.url).pathname === '/v1/mk/memories' ? 600 * 1024 : 96 * 1024;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((size += value.length) > maxBytes) { await reader.cancel(); fail(413, 'MK_TOO_LARGE'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// A public key identifies an installation, not a hardware serial or phone number.
function publicDevice(input) {
  try {
    if (!input || typeof input.key !== 'string' || input.key.length > 512 ||
        typeof input.label !== 'string' || !input.label.trim() || input.label.length > 64 ||
        /[\u0000-\u001f\u007f]/.test(input.label)) throw Error();
    const der = Buffer.from(input.key, 'base64url'), key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1' ||
        input.id !== digest(der).slice(0, 32)) throw Error();
    return { id: input.id, key: input.key, label: input.label.trim() };
  } catch { fail(400, 'MK_INVALID_DEVICE'); }
}

class SelfService {
  constructor({ db, tenant, legacy, secret, sendSms, pairingHashes, now = Date.now }) {
    if (!Buffer.isBuffer(secret) || secret.length !== 32) throw Error('Expected an identity HMAC secret');
    Object.assign(this, { db, tenant, legacy, secret, sendSms, pairingHashes, now });
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, phone_digest TEXT UNIQUE NOT NULL, phone_hint TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, label TEXT NOT NULL, seen INTEGER NOT NULL, active INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, phone_digest TEXT, phone_hint TEXT, code_digest TEXT, device_json TEXT, expires INTEGER, attempts INTEGER, sent INTEGER);
      CREATE TABLE IF NOT EXISTS access (digest TEXT PRIMARY KEY, user_id TEXT, principal TEXT, device_id TEXT, enrollment_id TEXT, expires INTEGER);
      CREATE TABLE IF NOT EXISTS enrollments (id TEXT PRIMARY KEY, user_id TEXT, device_id TEXT, agent TEXT, credential_digest TEXT UNIQUE, expires INTEGER, active INTEGER);
      CREATE TABLE IF NOT EXISTS claims (digest TEXT PRIMARY KEY, user_id TEXT, device_id TEXT, agent TEXT, install_id TEXT, box_digest TEXT, expires INTEGER, used INTEGER);
      CREATE TABLE IF NOT EXISTS nonces (device TEXT, nonce TEXT, expires INTEGER, PRIMARY KEY(device,nonce));
      CREATE TABLE IF NOT EXISTS limits (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
    `);
  }
  row(sql, ...args) { return this.db.prepare(sql).get(...args); }
  run(sql, ...args) { return this.db.prepare(sql).run(...args); }
  hmac(value) { return createHmac('sha256', this.secret).update(value).digest('hex'); }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  rate(bucket, maximum, window) {
    const now = this.now();
    const previous = this.row('SELECT * FROM limits WHERE bucket=?', bucket);
    if (previous?.expires > now && previous.count >= maximum) fail(429, 'MK_SMS_LIMIT');
    this.run('INSERT OR REPLACE INTO limits VALUES(?,?,?)', bucket,
      previous?.expires > now ? previous.count + 1 : 1, previous?.expires > now ? previous.expires : now + window);
  }
  proof(req, raw, device) {
    const time = Number(req.headers.get('X-MK-Time')), nonce = req.headers.get('X-MK-Nonce');
    const signature = req.headers.get('X-MK-Proof'), id = req.headers.get('X-MK-Device');
    if (id !== device.id || !Number.isSafeInteger(time) || Math.abs(this.now() - time) > 120000 ||
        !/^[A-Za-z0-9_-]{22}$/.test(nonce || '') || !/^[A-Za-z0-9_-]{80,104}$/.test(signature || '')) fail(401, 'MK_DEVICE_PROOF_REQUIRED');
    const url = new URL(req.url), token = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
    const message = ['memorykit-device-v1', req.method, url.pathname + url.search, digest(raw), String(time), nonce, digest(token)].join('\n');
    const key = createPublicKey({ key: Buffer.from(device.key, 'base64url'), type: 'spki', format: 'der' });
    if (!verify('sha256', Buffer.from(message), key, Buffer.from(signature, 'base64url'))) fail(401, 'MK_DEVICE_PROOF_REQUIRED');
    this.run('DELETE FROM nonces WHERE expires<=?', this.now());
    if (!this.run('INSERT OR IGNORE INTO nonces VALUES(?,?,?)', id, nonce, time + 120000).changes) fail(401, 'MK_DEVICE_REPLAY');
  }
  async issue(user, principal, device, enrollment = null, ttl = 900) {
    const response = this.tenant(user).session(principal, principal, ttl);
    const body = await response.json();
    // Recheck after the asynchronous response read: a concurrent removal must not mint a usable session.
    this.active({ user_id:user, device_id:device, enrollment_id:enrollment, expires:this.now()+ttl*1000 });
    this.run('INSERT INTO access VALUES(?,?,?,?,?,?)', digest(body.token), user, principal, device, enrollment, this.now() + ttl * 1000);
    return body;
  }
  active(row) {
    if (!row || row.expires <= this.now()) fail(401, 'MK_LOGIN_REQUIRED');
    const device = this.row('SELECT * FROM devices WHERE id=? AND user_id=? AND active=1', row.device_id, row.user_id);
    if (!device) fail(401, 'MK_DEVICE_REVOKED');
    if (row.enrollment_id && !this.row('SELECT id FROM enrollments WHERE id=? AND user_id=? AND active=1 AND expires>?', row.enrollment_id, row.user_id, this.now())) fail(401, 'MK_DEVICE_REVOKED');
    return device;
  }
  backend(input) {
    if (!roles.has(input.agent_id) || typeof input.pairing_key !== 'string' || input.pairing_key.length !== 43 ||
        !equal(digest(input.pairing_key), this.pairingHashes[input.agent_id])) fail(401, 'MK_AGENT_AUTH_REQUIRED');
    return input.agent_id;
  }
  async challenge(req, raw, b) {
    if (!this.sendSms) fail(503, 'MK_SMS_NOT_CONFIGURED');
    if (typeof b.phone !== 'string' || !/^1[3-9][0-9]{9}$/.test(b.phone)) fail(400, 'MK_INVALID_PHONE');
    const device = publicDevice(b.device);
    this.proof(req, raw, device);
    const phone = this.hmac('phone:' + b.phone), hint = b.phone.slice(0, 3) + '****' + b.phone.slice(-4), id = randomBytes(16).toString('hex');
    this.transaction(() => {
      this.run('DELETE FROM limits WHERE expires<=?', this.now());
      this.rate('cooldown:' + phone, 1, 60000);
      this.rate('phone:' + phone, 6, 3600000);
      this.rate('peer:' + this.hmac(req.headers.get('CF-Connecting-IP') || 'local'), 30, 3600000);
      this.rate('total', 100, 3600000);
      this.run('DELETE FROM challenges WHERE phone_digest=? OR expires<=?', phone, this.now());
    });
    const code = String(randomInt(0, 1000000)).padStart(6, '0');
    this.run('INSERT INTO challenges VALUES(?,?,?,?,?,?,0,0)', id, phone, hint, this.hmac('otp:' + id + ':' + code), JSON.stringify(device), this.now() + 300000);
    try {
      await this.sendSms({ phone: b.phone, code, expiresIn: 300 });
      this.run('UPDATE challenges SET sent=1 WHERE id=?', id);
    } catch {
      this.run('DELETE FROM challenges WHERE id=?', id);
      fail(503, 'MK_SMS_UNAVAILABLE');
    }
    return json({ challenge: id, phone: hint, expiresIn: 300, retryAfter: 60 });
  }
  async verifyPhone(req, raw, b) {
    const row = typeof b.challenge === 'string' && this.row('SELECT * FROM challenges WHERE id=?', b.challenge);
    if (!row || row.expires <= this.now() || !row.sent || row.attempts >= 5) fail(401, 'MK_CODE_INVALID');
    const device = JSON.parse(row.device_json);
    this.proof(req, raw, device);
    this.run('UPDATE challenges SET attempts=attempts+1 WHERE id=?', row.id);
    if (!/^[0-9]{6}$/.test(b.code || '') || !equal(this.hmac('otp:' + row.id + ':' + b.code), row.code_digest)) fail(401, 'MK_CODE_INVALID');
    const user = this.transaction(() => {
      if (!this.run('DELETE FROM challenges WHERE id=?', row.id).changes) fail(401, 'MK_CODE_INVALID');
      let user = this.row('SELECT id FROM users WHERE phone_digest=?', row.phone_digest)?.id;
      if (!user) {
        user = 'u_' + randomBytes(10).toString('hex');
        this.run('INSERT INTO users VALUES(?,?,?,?)', user, row.phone_digest, row.phone_hint, this.now());
      }
      const previous = this.row('SELECT user_id FROM devices WHERE id=?', device.id);
      if (previous && previous.user_id !== user) {
        this.run('UPDATE enrollments SET active=0 WHERE device_id=?', device.id);
        this.run('DELETE FROM access WHERE device_id=?', device.id);
      }
      this.run('INSERT OR REPLACE INTO devices VALUES(?,?,?,?,?,1)', device.id, user, device.key, device.label, this.now());
      return user;
    });
    return json({ ...await this.issue(user, 'owner', device.id, null, 30 * 86400), deviceId: device.id, phone: row.phone_hint });
  }
  async exchange(b) {
    const agent = this.backend(b);
    if (typeof b.claim !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(b.claim)) fail(401, 'MK_ENROLLMENT_DENIED');
    const credential = opaque(), expires = this.now() + 90 * 86400000;
    const claim = this.transaction(() => {
      const row = this.row('SELECT * FROM claims WHERE digest=?', digest(b.claim));
      if (!row || row.used || row.expires <= this.now() || row.agent !== agent || row.install_id !== b.install_id || row.box_digest !== b.box_digest) fail(401, 'MK_ENROLLMENT_DENIED');
      if (!this.row('SELECT id FROM devices WHERE id=? AND user_id=? AND active=1', row.device_id, row.user_id)) fail(401, 'MK_DEVICE_REVOKED');
      this.run('UPDATE claims SET used=1 WHERE digest=?', row.digest);
      this.run('DELETE FROM access WHERE enrollment_id=?', row.install_id);
      this.run('INSERT OR REPLACE INTO enrollments VALUES(?,?,?,?,?,?,1)', row.install_id, row.user_id, row.device_id, agent, digest(credential), expires);
      return row;
    });
    return json({ credential, userId: claim.user_id, expiresAt: expires });
  }
  async agentLogin(b) {
    const agent = this.backend(b);
    const row = typeof b.credential === 'string' && this.row('SELECT * FROM enrollments WHERE credential_digest=? AND agent=?', digest(b.credential), agent);
    if (!row || !row.active || row.expires <= this.now()) fail(401, 'MK_DEVICE_REVOKED');
    this.active({ ...row, enrollment_id: row.id });
    return json(await this.issue(row.user_id, agent, row.device_id, row.id));
  }
  async owner(req, raw, row, device, b) {
    this.proof(req, raw, { id: device.id, key: device.public_key });
    this.run('UPDATE devices SET seen=? WHERE id=?', this.now(), device.id);
    const path = new URL(req.url).pathname;
    if (path === '/v1/devices' && req.method === 'GET') {
      return json({ devices: this.db.prepare('SELECT id,label,seen,active FROM devices WHERE user_id=? ORDER BY seen DESC').all(row.user_id).map(d => ({ ...d, current: d.id === device.id })) });
    }
    const target = /^\/v1\/devices\/([0-9a-f]{32})$/.exec(path);
    if (target && req.method === 'DELETE') {
      this.transaction(() => {
        if (!this.row('SELECT id FROM devices WHERE id=? AND user_id=?', target[1], row.user_id)) fail(404, 'MK_NOT_FOUND');
        this.run('UPDATE devices SET active=0 WHERE id=?', target[1]);
        this.run('UPDATE enrollments SET active=0 WHERE device_id=?', target[1]);
        this.run('DELETE FROM access WHERE device_id=?', target[1]);
        this.run('UPDATE claims SET used=1 WHERE device_id=?', target[1]);
      });
      return json({ revoked: true, current: target[1] === device.id });
    }
    if (path === '/v1/enroll' && req.method === 'POST') {
      if (!roles.has(b.agent_id) || !/^[0-9a-f]{32}$/.test(b.install_id || '') || !/^[a-f0-9]{64}$/.test(b.box_digest || '')) fail(400, 'MK_INVALID_ENROLLMENT');
      const allowed = b.agent_id === 'agent-a' ? 'write' : 'read';
      if (b.type !== travel || !Array.isArray(b.operations) || b.operations.length !== 1 || b.operations[0] !== allowed) fail(400, 'MK_INVALID_OPERATIONS');
      const claim = opaque();
      this.run('INSERT INTO claims VALUES(?,?,?,?,?,?,?,0)', digest(claim), row.user_id, device.id, b.agent_id, b.install_id, b.box_digest, this.now() + 120000);
      const vault = this.tenant(row.user_id);
      vault.transaction(() => vault.update(b.agent_id, travel, { operation: allowed, enabled: true }, true));
      return json({ claim, expiresIn: 120, userId: row.user_id }, 201);
    }
    return null;
  }
  async fetch(req) {
    try {
      const raw = await bytes(req), path = new URL(req.url).pathname;
      let b = {};
      if (raw.length) {
        try { b = JSON.parse(raw); } catch { fail(400, 'MK_INVALID_JSON'); }
        if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, 'MK_INVALID_JSON');
      }
      const publicPaths = ['/v1/phone/challenges', '/v1/phone/verify', '/v1/enroll/exchange', '/v1/auth/device-login'];
      if (path === '/v1/phone/config' && req.method === 'GET') return json({ enabled: Boolean(this.sendSms), method: 'sms' });
      if (publicPaths.includes(path)) {
        if (req.method !== 'POST') fail(405, 'MK_METHOD_NOT_ALLOWED');
        if (!/^application\/json(?:;|$)/i.test(req.headers.get('Content-Type') || '')) fail(415, 'MK_JSON_REQUIRED');
        if (path === publicPaths[0]) return await this.challenge(req, raw, b);
        if (path === publicPaths[1]) return await this.verifyPhone(req, raw, b);
        if (path === publicPaths[2]) return await this.exchange(b);
        return await this.agentLogin(b);
      }
      const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get('Authorization') || '');
      const row = bearer && this.row('SELECT * FROM access WHERE digest=?', digest(bearer[1]));
      const forwarded = new Request(req.url, { method: req.method, headers: req.headers, ...(!['GET','HEAD'].includes(req.method) && { body: raw }) });
      if (!row) return await this.legacy.fetch(forwarded);
      const device = this.active(row);
      if (row.principal === 'owner') {
        const result = await this.owner(req, raw, row, device, b);
        if (result) return result;
      } else if (path.startsWith('/v1/devices') || path === '/v1/enroll') fail(403, 'MK_OWNER_REQUIRED');
      // owner() can yield; recheck before the synchronous tenant dispatch.
      this.active(row);
      const result = await this.tenant(row.user_id).fetch(forwarded, b);
      if (path === '/v1/auth/logout' && result.ok) this.run('DELETE FROM access WHERE digest=?', row.digest);
      return result;
    } catch (error) {
      return json({ code: error.status ? error.code : 'MK_SERVICE_UNAVAILABLE' }, error.status || 500);
    }
  }
}

module.exports = { SelfService, digest, publicDevice };
