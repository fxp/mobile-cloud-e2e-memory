import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const denied = () => Response.json({ code: 'MOBILE_DENIED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
const decode = s => Buffer.from(s, 'base64url');
const encode = b => b.toString('base64url');
const context = (role, id, direction) => Buffer.from(['memorykit-mobile-v1', role, id, direction].join('|'));
const lifetime = 120_000;

export function mobileEndpoint(env, clients, database, worker) {
  const db = new DatabaseSync(database);
  db.exec('CREATE TABLE IF NOT EXISTS seen (device TEXT, nonce TEXT, expires INTEGER, PRIMARY KEY(device,nonce))');
  const prune = db.prepare('DELETE FROM seen WHERE expires < ?');
  const remember = db.prepare('INSERT OR IGNORE INTO seen VALUES (?,?,?)');
  return async function handle(packet) {
    let client, payload;
    const role = env.AGENT_ID;
    try {
      if (!packet || !/^[0-9a-f]{32}$/.test(packet.id) || !/^[A-Za-z0-9_-]{16}$/.test(packet.iv)) return denied();
      client = typeof clients === 'function' ? clients(packet.id) : Object.hasOwn(clients, packet.id) && clients[packet.id];
      if (!client) return denied();
      const bytes = decode(packet.box);
      const cipher = createDecipheriv('aes-256-gcm', decode(client.request), decode(packet.iv));
      cipher.setAAD(context(role, packet.id, 'request'));
      cipher.setAuthTag(bytes.subarray(-16));
      payload = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(0,-16)), cipher.final()]));
      const now = Date.now();
      if (!Number.isSafeInteger(payload.time) || Math.abs(payload.time - now) > lifetime) return denied();
      prune.run(now);
      if (!remember.run(packet.id, packet.iv, payload.time + lifetime).changes) return denied();
    } catch { return denied(); }
    // The existing Agent checks its role, current Vault grants and session on every operation.
    const paths = role === 'agent-a' ? ['/authorize','/remember','/journal', '/compose'] : ['/authorize','/plan','/session/close'];
    if (!paths.includes(payload.path)) return denied();
    const headers = { Authorization: 'Bearer ' + env.INVOKE_KEY, 'Content-Type': 'application/json' };
    if (payload.session) headers['X-Agent-Session'] = payload.session;
    const clientEnv = client.credential ? { ...env, USER_CREDENTIAL: client.credential, USER_ID: client.userId } : env;
    const response = await worker.fetch(new Request('http://agent.internal' + payload.path, {
      method: 'POST', headers, body: JSON.stringify(payload.body),
    }), clientEnv);
    const mode = response.headers.get('X-Agent-Session-Mode');
    console.info(role, 'mobile', payload.path, response.status, mode || '-');
    const result = { status: response.status, mode, body: await response.json() };
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', decode(client.response), iv);
    cipher.setAAD(context(role, packet.id, 'response|' + packet.iv));
    const box = Buffer.concat([cipher.update(JSON.stringify(result)), cipher.final(), cipher.getAuthTag()]);
    return Response.json({ iv: encode(iv), box: encode(box) }, { headers: { 'Cache-Control': 'no-store' } });
  };
}
