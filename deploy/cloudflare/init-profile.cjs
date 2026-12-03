// Provision a new single-user deployment. The upload file contains credential hashes only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const dest = path.resolve(process.argv[2] || path.join(os.homedir(), '.memorykit-cloudflare/memorykit-shared'));
if (fs.existsSync(dest)) throw Error('配置目录已存在，请复用现有配对文件：' + dest);
process.umask(0o077);
fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
const tmp = fs.mkdtempSync(path.join(path.dirname(dest), '.pairing-'));
try {
  const hashes = {};
  for (const who of ['owner', 'agent-a', 'agent-b']) {
    const key = crypto.randomBytes(32).toString('base64url');
    const file = who === 'owner' ? 'owner.key' : who + '/pairing.key';
    fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
    fs.writeFileSync(path.join(tmp, file), key + '\n', { mode: 0o600 });
    hashes[who] = crypto.createHash('sha256').update(key).digest('hex');
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(path.join(tmp, 'agent-a/travel.public.pem'), publicKey, { mode: 0o600 });
  fs.writeFileSync(path.join(tmp, 'agent-b/travel.private.pem'), privateKey, { mode: 0o600 });
  fs.writeFileSync(path.join(tmp, 'worker-secrets.json'), JSON.stringify({ PAIRING_HASHES: JSON.stringify(hashes) }), { mode: 0o600 });
  require('../../scripts/owner-account').configureCloud(tmp);
  fs.renameSync(tmp, dest);
  console.log('配对文件保存在 ' + dest);
} finally {
  if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
}
