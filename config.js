/**
 * 配置与本地密钥初始化。
 * 生产环境应把 master key 放到 KMS，这里为了 0 成本 MVP 使用本地文件。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 极简 .env 加载（不覆盖已有环境变量）
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 0) continue;
    const k = s.slice(0, i).trim();
    let v = s.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    if (!(k in process.env)) process.env[k] = v;
  }
}

const ROOT = path.resolve(__dirname);
loadDotEnv(path.join(ROOT, '.env'));

const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || './data');
fs.mkdirSync(DATA_DIR, { recursive: true });

function readOrCreateSecret(file, bytes) {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const buf = crypto.randomBytes(bytes);
  fs.writeFileSync(file, buf, { mode: 0o600 });
  return buf;
}

function loadMasterKey() {
  if (process.env.MEMORY_MASTER_KEY) {
    const raw = process.env.MEMORY_MASTER_KEY.trim();
    const buf = /^[0-9a-f]{64}$/i.test(raw)
      ? Buffer.from(raw, 'hex')
      : Buffer.from(raw, 'base64');
    if (buf.length !== 32) {
      throw new Error('MEMORY_MASTER_KEY 必须是 32 字节（base64 或 64 位 hex）');
    }
    return buf;
  }
  return readOrCreateSecret(path.join(DATA_DIR, 'master.key'), 32);
}

function loadAuthSecret() {
  if (process.env.AUTH_SECRET) return Buffer.from(process.env.AUTH_SECRET, 'utf8');
  return readOrCreateSecret(path.join(DATA_DIR, 'auth.secret'), 32);
}

const config = {
  root: ROOT,
  dataDir: DATA_DIR,
  port: Number(process.env.PORT || 8787),

  store: (process.env.STORE || 'local').toLowerCase(),
  authMode: (process.env.AUTH_MODE || 'dev').toLowerCase(),
  devOtp: process.env.DEV_OTP || '123456',

  masterKey: loadMasterKey(),
  authSecret: loadAuthSecret(),

  eos: {
    ak: process.env.EOS_AK || '',
    sk: process.env.EOS_SK || '',
    bucket: process.env.EOS_BUCKET || '',
    region: process.env.EOS_REGION || 'wuxi1',
    endpoint: process.env.EOS_ENDPOINT || 'https://eos-wuxi-1.cmecloud.cn',
  },

  mysql: {
    url: process.env.MYSQL_URL || '',
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'agent_memory',
    ssl: process.env.MYSQL_SSL === 'true',
    // 本地/无 TLS 时允许取 RSA 公钥；生产请开 MYSQL_SSL=true
    allowPublicKeyRetrieval:
      process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL !== 'false',
  },

  phoneAuth: {
    url: process.env.PHONE_AUTH_URL || '',
    appId: process.env.PHONE_AUTH_APPID || '',
    appKey: process.env.PHONE_AUTH_APPKEY || '',
  },
};

module.exports = config;