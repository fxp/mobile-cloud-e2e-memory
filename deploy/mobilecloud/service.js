'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { EnvelopeVault, serveKit } = require('../../lib/envelope-vault');

process.umask(0o077);
const directory = process.env.MEMORYKIT_DATA_DIR;
const file = process.env.MEMORYKIT_VERIFIERS_FILE;
if (!directory || !file) throw Error('Set MEMORYKIT_DATA_DIR and MEMORYKIT_VERIFIERS_FILE');
const env = JSON.parse(fs.readFileSync(file, 'utf8'));
const hashes = JSON.parse(env.PAIRING_HASHES);
const owner = JSON.parse(env.OWNER_ACCOUNT);
if (Object.keys(env).sort().join() !== 'OWNER_ACCOUNT,PAIRING_HASHES' ||
    Object.keys(hashes).sort().join() !== 'agent-a,agent-b,owner' ||
    !Object.values(hashes).every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) ||
    Object.keys(owner).sort().join() !== 'digest,salt,username' ||
    !/^[a-f0-9]{32}$/.test(owner.salt) || !/^[a-f0-9]{64}$/.test(owner.digest) ||
    typeof owner.username !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(owner.username)) throw Error('Invalid service verifiers');

const port = Number(process.env.PORT || 18789);
const host = process.env.BIND_HOST || '127.0.0.1';
const publicOrigin = new URL(process.env.MEMORYKIT_PUBLIC_ORIGIN || 'http://127.0.0.1:' + port);
if (publicOrigin.protocol !== 'https:' && !(publicOrigin.protocol === 'http:' &&
    publicOrigin.hostname === '127.0.0.1' && host === '127.0.0.1')) throw Error('Set a public HTTPS origin');
if (publicOrigin.username || publicOrigin.password || publicOrigin.pathname !== '/' || publicOrigin.search || publicOrigin.hash)
  throw Error('Expected an origin without path or credentials');
const tlsCert = process.env.MEMORYKIT_TLS_CERT_FILE, tlsKey = process.env.MEMORYKIT_TLS_KEY_FILE;
if (Boolean(tlsCert) !== Boolean(tlsKey)) throw Error('Supply both TLS files');
if (host !== '127.0.0.1' && !tlsCert && process.env.MEMORYKIT_TLS_TERMINATED !== '1')
  throw Error('Configure TLS or explicitly enable a trusted TLS ingress');

fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const sql = new DatabaseSync(path.join(directory, 'vault.sqlite'));
sql.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
sql.exec('CREATE TABLE IF NOT EXISTS instance (slot INTEGER PRIMARY KEY CHECK(slot=1), owner_id TEXT NOT NULL)');
sql.prepare('INSERT OR IGNORE INTO instance VALUES(1,?)').run('u_' + randomBytes(10).toString('hex'));
const vault = new EnvelopeVault({
  env, userId: sql.prepare('SELECT owner_id FROM instance WHERE slot=1').get().owner_id,
  db: {
    schema: ddl => sql.exec(ddl),
    rows: (query, ...args) => sql.prepare(query).all(...args),
    run: (query, ...args) => sql.prepare(query).run(...args).changes,
  },
  transaction(fn) {
    sql.exec('BEGIN IMMEDIATE');
    try { const result = fn(); sql.exec('COMMIT'); return result; }
    catch (err) { sql.exec('ROLLBACK'); throw err; }
  },
});
let api = vault, identities;
if (process.env.MEMORYKIT_SELF_SERVICE === '1') {
  const { SelfService } = require('../../lib/self-service');
  const { tenantVaults } = require('../../lib/tenant-vaults');
  const { smsSender } = require('../../lib/sms-provider');
  const keyFile = process.env.MEMORYKIT_IDENTITY_KEY_FILE;
  if (!keyFile) throw Error('Set MEMORYKIT_IDENTITY_KEY_FILE');
  identities = new DatabaseSync(path.join(directory, 'identity.sqlite'));
  identities.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  const smsFile = process.env.MEMORYKIT_SMS_FILE;
  api = new SelfService({ db: identities, legacy: vault, tenant: tenantVaults(path.join(directory, 'users')),
    secret: fs.readFileSync(keyFile), pairingHashes: hashes,
    sendSms: smsSender(smsFile ? JSON.parse(fs.readFileSync(smsFile, 'utf8')) : null) });
}
const mime = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css',
  webmanifest: 'application/manifest+json', png: 'image/png' };
async function asset(name, req) {
  const data = req.method === 'HEAD' ? null : await fs.promises.readFile(path.join(__dirname, '../../app/memorykit', name));
  return new Response(data, { headers: { 'Content-Type': mime[name.split('.').pop()] } });
}

async function handle(input, output) {
  try {
    if (!input.url.startsWith('/') || input.url.startsWith('//')) { output.writeHead(400).end(); return; }
    const headers = new Headers();
    for (const key of ['authorization', 'content-type', 'origin', 'x-mk-device', 'x-mk-time', 'x-mk-nonce', 'x-mk-proof'])
      if (input.headers[key]) headers.set(key, input.headers[key]);
    // Only the immediate peer is trusted. Never trust forwarded-IP headers from a client.
    headers.set('CF-Connecting-IP', input.socket.remoteAddress || 'local');
    const init = { method: input.method, headers };
    if (!['GET', 'HEAD'].includes(input.method)) {
      init.body = Readable.toWeb(input);
      init.duplex = 'half';
    }
    const result = await serveKit(new Request(publicOrigin.origin + input.url, init),
      { store: 'sqlite', asset, api: req => api.fetch(req), authMode: identities ? 'phone-device' : 'paired' });
    output.writeHead(result.status, Object.fromEntries(result.headers));
    output.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    if (!output.headersSent) output.writeHead(500, { 'Cache-Control': 'no-store' });
    output.end();
  }
}
const server = tlsCert ? https.createServer({ cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey) }, handle)
  : http.createServer(handle);
server.requestTimeout = 30000;
server.listen(port, host, () => console.log('MemoryKit ready on port ' + server.address().port + ' (SQLite, agent-envelope-v1)'));
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => server.close(() => { sql.close(); identities?.close(); }));
