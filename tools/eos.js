#!/usr/bin/env node
/**
 * Minimal 移动云 EOS (S3-compatible) SigV4 client.
 * Env: ECLOUD_AK / ECLOUD_SK
 */
const crypto = require('crypto');

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}
function sha256hex(data) {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

function signV4({ method, host, path, query = '', region, service = 's3', payload = '' }) {
  const ak = process.env.ECLOUD_AK;
  const sk = process.env.ECLOUD_SK;
  if (!ak || !sk) throw new Error('ECLOUD_AK / ECLOUD_SK not set');

  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256hex(payload);

  const canonicalHeaders =
    `host:${host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    path,
    query,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256hex(canonicalRequest),
  ].join('\n');

  let k = hmac(`AWS4${sk}`, dateStamp);
  k = hmac(k, region);
  k = hmac(k, service);
  k = hmac(k, 'aws4_request');
  const signature = crypto.createHmac('sha256', k).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${ak}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorization,
  };
}

async function main() {
  const region = process.argv[2] || 'wuxi1';
  const host = process.argv[3] || 'eos-wuxi-1.cmecloud.cn';
  const headers = signV4({ method: 'GET', host, path: '/', query: '', region });
  const res = await fetch(`https://${host}/`, { headers });
  const text = await res.text();
  console.log('HTTP', res.status);
  console.log(text.slice(0, 2000));
}

main().catch((e) => {
  console.error('ERROR', e.message);
  process.exit(1);
});

module.exports = { signV4 };