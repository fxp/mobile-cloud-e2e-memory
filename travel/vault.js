const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createDelegation } = require('./delegation');
const { SIZE, validEnvelope } = require('./envelope');
const { fail, token } = require('./http');

const TYPE = 'travel.preference';
const MODES = ['rail', 'air', 'car'];
const INITIAL = { A: false, B: false, head: null };

function deviceKey(directory, create) {
  const account = crypto.createHash('sha256').update(fs.realpathSync(directory)).digest('hex');
  const key = execFileSync('/usr/bin/swift', [path.join(__dirname, 'keychain.swift'), account, create ? 'create' : 'read'],
    { stdio: ['ignore', 'pipe', 'inherit'], timeout: 120000 });
  if (key.length !== 32) throw Error('系统钥匙串返回异常');
  return key;
}
function validPreference(value) {
  return value && Object.keys(value).sort().join(',') === 'mode,note' && MODES.includes(value.mode) &&
    typeof value.note === 'string' && Buffer.byteLength(value.note) <= 240;
}
function cipherParams(root, id) {
  const key = crypto.hkdfSync('sha256', root, Buffer.from(id, 'hex'), 'travel-vault/item/v2', 32);
  return { key, aad: Buffer.from('travel-vault/v2/' + id) };
}
function seal(root, id, value) {
  const payload = Buffer.from(JSON.stringify({ type: TYPE, source: 'A', value }));
  if (payload.length > SIZE - 2) throw fail(400, '备注包含过多需要转义的字符');
  const padded = Buffer.alloc(SIZE);
  padded.writeUInt16BE(payload.length);
  payload.copy(padded, 2);
  const { key, aad } = cipherParams(root, id);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(padded), cipher.final()]);
  return { v: 2, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function open(root, id, envelope) {
  if (!validEnvelope(envelope)) throw Error('信封格式异常');
  const { key, aad } = cipherParams(root, id);
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  cipher.setAAD(aad);
  cipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const padded = Buffer.concat([cipher.update(Buffer.from(envelope.data, 'base64')), cipher.final()]);
  const item = JSON.parse(padded.subarray(2, 2 + padded.readUInt16BE(0)).toString());
  if (item.type !== TYPE || item.source !== 'A' || !validPreference(item.value)) throw Error('偏好格式异常');
  return item.value;
}
function createVault({ directory, cloudURL, syncToken, cloudAgentToken, getRoot = deviceKey, audit = console.log }) {
  const endpoint = new URL(cloudURL);
  if (!(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw Error('云端地址需要 HTTPS，或本机回环 HTTP');
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const profile = path.join(directory, 'profile.json');
  const firstRun = !fs.existsSync(profile);
  let state = firstRun ? { ...INITIAL } : JSON.parse(fs.readFileSync(profile, 'utf8'));
  if (typeof state.A !== 'boolean' || typeof state.B !== 'boolean' ||
      !(state.head === null || /^[0-9a-f]{32}$/.test(state.head))) throw Error('本机配置异常');
  const root = getRoot(directory, firstRun);
  function save(next) {
    const tmp = profile + '.' + crypto.randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, profile);
    state = next;
  }
  if (firstRun) save(state);
  const sessions = new Map();
  const revisions = { A: 0, B: 0 };
  let writes = Promise.resolve();

  async function object(id, envelope) {
    try {
      const response = await fetch(new URL('/v2/objects/' + id, endpoint), {
        method: envelope ? 'PUT' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + syncToken, ...(envelope && { 'Content-Type': 'application/json' }) },
        body: envelope && JSON.stringify(envelope),
      });
      if (!response.ok) throw Error();
      return await response.json();
    } catch { throw fail(502, '密文同步失败，请检查密文服务后重试'); }
  }
  async function readCurrent(allowed) {
    if (!allowed() || !state.head) return null;
    const id = state.head;
    const encrypted = await object(id);
    if (!allowed()) return null;
    try { return open(root, id, encrypted); }
    catch { throw fail(502, '密文校验失败'); }
  }
  function agentFor(credential) {
    const session = sessions.get(credential);
    if (!session || session.expires <= Date.now()) throw fail(401, '请新建 Agent 会话');
    return session.agent;
  }
  function record(agent, action, outcome) {
    const ref = crypto.randomBytes(5).toString('hex');
    audit('device ' + ref + ' ' + agent + ' ' + action + ' ' + outcome);
    return ref;
  }
  return {
    cloudAgent: cloudAgentToken ? createDelegation({ directory, credential: cloudAgentToken, readCurrent, audit }) : null,
    permissions: () => ({ A: state.A, B: state.B }),
    grant(agent, operation, enabled) {
      if (!((agent === 'A' && operation === 'write') || (agent === 'B' && operation === 'read')) ||
          typeof enabled !== 'boolean') throw fail(400, '不支持的授权组合');
      if (enabled !== state[agent]) {
        save({ ...state, [agent]: enabled });
        revisions[agent]++;
        record(agent, operation, enabled ? 'grant' : 'revoke');
      }
      return this.permissions();
    },
    session(agent) {
      if (!['A', 'B'].includes(agent)) throw fail(400, '未知 Agent');
      for (const [key, session] of sessions) if (session.agent === agent) sessions.delete(key);
      const credential = token();
      sessions.set(credential, { agent, expires: Date.now() + 60 * 60 * 1000 });
      return credential;
    },
    async remember(credential, type, value) {
      const agent = agentFor(credential);
      if (agent !== 'A' || type !== TYPE || !state.A) throw fail(403, '当前没有此类别的写入权限');
      if (!validPreference(value)) throw fail(400, '请选择支持的交通方式，备注限 240 字节');
      const revision = revisions.A;
      const allowed = () => agentFor(credential) === 'A' && state.A && revision === revisions.A;
      const write = writes.then(async () => {
        if (!allowed()) throw fail(403, '写入权限已变更');
        const id = crypto.randomBytes(16).toString('hex');
        await object(id, seal(root, id, value));
        if (!allowed()) throw fail(403, '写入权限已变更');
        save({ ...state, head: id });
        return { saved: true, ref: record('A', 'remember', 'saved') };
      });
      writes = write.catch(() => {});
      return write;
    },
    async recall(credential, type) {
      const agent = agentFor(credential);
      const revision = revisions.B;
      const allowed = () => agentFor(credential) === 'B' && type === TYPE && state.B && revision === revisions.B;
      const value = await readCurrent(allowed);
      return { value, ref: record(agent, 'recall', value ? 'used' : 'empty') };
    },
  };
}
module.exports = { createVault };
