const { randomBytes, pbkdf2Sync, timingSafeEqual } = require('node:crypto');

const sessionSeconds = 7 * 24 * 3600;
const windowMs = 5 * 60_000;
const maxAttempts = 8;

function derive(password, salt) {
  return pbkdf2Sync(password, Buffer.from(salt, 'hex'), 100_000, 32, 'sha256');
}

function verifierFor({ username, password }) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(username) ||
      typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw Error('用户名需为 1 至 64 个字母、数字或 ._-，密码长度需为 12 至 128');
  }
  const salt = randomBytes(16).toString('hex');
  return { username, salt, digest: derive(password, salt).toString('hex') };
}

function matchesAccount(config, input) {
  if (!config || typeof config.username !== 'string' || !/^[a-f0-9]{32}$/.test(config.salt) ||
      !/^[a-f0-9]{64}$/.test(config.digest)) return false;
  if (typeof input?.password !== 'string' || !input.password.length || input.password.length > 128) return false;
  const match = timingSafeEqual(derive(input.password, config.salt), Buffer.from(config.digest, 'hex'));
  return match && input.username === config.username;
}

module.exports = { verifierFor, matchesAccount, sessionSeconds, windowMs, maxAttempts };
