// Administrator-side provisioning. Only the salted verifier is included in Worker secrets.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { verifierFor, matchesAccount } = require('../lib/owner-account');

function save(file, data, createOnly = false) {
  const tmp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  try {
    if (createOnly) fs.linkSync(tmp, file);
    else fs.renameSync(tmp, file);
  } catch (e) {
    if (!createOnly || e.code !== 'EEXIST') throw e;
  } finally { fs.rmSync(tmp, { force: true }); }
}

function ownerCredentials(dir) {
  const file = path.join(dir, 'owner-login.json');
  if (!fs.existsSync(file)) save(file, { username: 'memorykit', password: randomBytes(18).toString('base64url') }, true);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function configureCloud(dir) {
  const file = path.join(dir, 'worker-secrets.json');
  const secrets = JSON.parse(fs.readFileSync(file, 'utf8'));
  const login = ownerCredentials(dir);
  if (secrets.OWNER_ACCOUNT && matchesAccount(JSON.parse(secrets.OWNER_ACCOUNT), login)) return;
  secrets.OWNER_ACCOUNT = JSON.stringify(verifierFor(login));
  save(file, secrets);
}

if (require.main === module) {
  if (!process.argv[2]) throw Error('请指定 Cloudflare 配置目录');
  configureCloud(process.argv[2]);
  console.log('账户已就绪，登录信息保存在 ' + path.resolve(process.argv[2], 'owner-login.json'));
}
module.exports = { ownerCredentials, configureCloud };
