const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { matches, fail } = require('../travel/http');

// Paired mode is a single-user service. Give each principal only its own key.
process.umask(0o077);
process.env.DATA_DIR = path.resolve(process.env.MEMORYKIT_DIR || path.join(os.homedir(), '.memorykit'));
process.env.STORE = 'local';
const config = require('../config');
const { agents } = require('../lib/auth');
const { createServer } = require('../server');

const keysDir = path.join(config.dataDir, 'pairing');
const agentKeysDir = path.join(keysDir, 'agents');
fs.mkdirSync(agentKeysDir, { recursive: true, mode: 0o700 });
function pairingKey(file) {
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
  }
  const key = fs.readFileSync(file, 'utf8').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw Error('配对文件损坏，请检查 ' + file);
  return key;
}

const ownerFile = path.join(keysDir, 'owner.key');
const ownerKey = pairingKey(ownerFile);
const agentKeys = new Map();
for (const id of Object.keys(agents)) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw Error('Agent ID 需要使用字母、数字、下划线或连字符');
  agentKeys.set(id, pairingKey(path.join(agentKeysDir, id + '.key')));
}
const userId = 'u_' + crypto.createHmac('sha256', config.authSecret).update('memorykit-paired-owner').digest('hex').slice(0, 20);
const publicURL = process.env.MEMORYKIT_ORIGIN && new URL(process.env.MEMORYKIT_ORIGIN);
if (publicURL && (publicURL.protocol !== 'https:' || publicURL.origin !== process.env.MEMORYKIT_ORIGIN)) {
  throw Error('MEMORYKIT_ORIGIN 需要完整的 HTTPS origin，例如 https://memory.example.org');
}
const account = require('../lib/owner-account');
const verifier = account.verifierFor(require('./owner-account').ownerCredentials(config.dataDir));
const attempts = new Map();
const server = createServer({ pairing: {
  checkOrigin(req) {
    const local = 'http://127.0.0.1:' + req.socket.localPort;
    const hosts = [new URL(local).host, publicURL?.host].filter(Boolean);
    if (!hosts.includes(req.headers.host) ||
        (req.headers.origin && ![local, publicURL?.origin].includes(req.headers.origin))) {
      throw fail(403, '请求来源与服务地址不一致');
    }
  },
  accountLogin(input, peer) {
    const now = Date.now();
    for (const [ip, bucket] of attempts) if (bucket.until <= now) attempts.delete(ip);
    const bucket = attempts.get(peer) || { count: 0, until: now + account.windowMs };
    if (bucket.count >= account.maxAttempts) throw fail(429, '尝试次数过多，请稍后再试');
    bucket.count++; attempts.set(peer, bucket);
    if (!account.matchesAccount(verifier, input)) throw fail(401, '用户名或密码不正确');
    attempts.delete(peer);
    return userId;
  },
  authenticate(agentId, key, role) {
    const expected = role === 'owner' ? ownerKey : agentKeys.get(agentId);
    if (typeof key !== 'string' || !expected || !matches(key, expected)) throw fail(401, '配对密钥无效');
    return userId;
  },
} });
server.on('error', err => { console.error('MemoryKit 启动失败', err.message); process.exitCode = 1; });
const bind = process.env.MEMORYKIT_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1';
server.listen(Number(process.env.MEMORYKIT_PORT ?? 8794), bind, () => {
  console.log('MemoryKit App  http://127.0.0.1:' + server.address().port + '/memorykit/');
  console.log('用户账号文件  ' + path.join(config.dataDir, 'owner-login.json'));
  console.log('用户配对文件  ' + ownerFile + '\nAgent 配对目录  ' + agentKeysDir);
});
