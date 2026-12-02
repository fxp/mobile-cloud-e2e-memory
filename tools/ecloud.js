#!/usr/bin/env node
/**
 * Minimal 移动云 OpenAPI client (AK/SK, HmacSHA1).
 * Credentials are read from env: ECLOUD_AK / ECLOUD_SK.
 * Never hard-code secrets.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// 读取项目根目录 .env（不覆盖已有环境变量）
(function loadDotEnv() {
  const file = path.join(__dirname, '..', '.env');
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
})();

function rfc3986(str) {
  return encodeURIComponent(str)
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%7E/g, '~');
}

function sha256hex(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

function hmacSha1hex(key, s) {
  return crypto.createHmac('sha1', key).update(s, 'utf8').digest('hex');
}

function buildSignedUrl({ method = 'GET', base, path, params = {}, ak, sk }) {
  const common = {
    AccessKey: ak,
    SignatureMethod: 'HmacSHA1',
    SignatureNonce: crypto.randomBytes(16).toString('hex'),
    SignatureVersion: 'V2.0',
    // 移动云要求 UTC+8 的 YYYY-MM-DDTHH:MM:SSZ（注意 Z 后缀但时间是东八区）
    Timestamp: new Date(Date.now() + 8 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z'),
    Version: '2016-12-05',
    ...params,
  };

  const canonical = Object.keys(common)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(String(common[k]))}`)
    .join('&');

  const stringToSign = `${method}\n${rfc3986(path)}\n${sha256hex(canonical)}`;
  const signature = hmacSha1hex(`BC_SIGNATURE&${sk}`, stringToSign);

  return `${base}${path}?${canonical}&Signature=${rfc3986(signature)}`;
}

async function call({ method = 'GET', base, path, params, body }) {
  const ak = process.env.ECLOUD_AK;
  const sk = process.env.ECLOUD_SK;
  if (!ak || !sk) throw new Error('ECLOUD_AK / ECLOUD_SK not set');

  const url = buildSignedUrl({ method, base, path, params, ak, sk });
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text };
}

module.exports = { buildSignedUrl, call, rfc3986 };

if (require.main === module) {
  const [, , method, base, path, paramsJson, bodyJson] = process.argv;
  call({
    method: method || 'GET',
    base,
    path,
    params: paramsJson ? JSON.parse(paramsJson) : {},
    body: bodyJson ? JSON.parse(bodyJson) : undefined,
  })
    .then((r) => {
      console.log('HTTP', r.status);
      console.log(r.body);
    })
    .catch((e) => {
      console.error('ERROR', e.message);
      process.exit(1);
    });
}