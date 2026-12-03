const crypto = require('node:crypto');

const alg = 'RSA-OAEP-256+A256GCM';
const aad = (id, type) => Buffer.from(JSON.stringify(['memorykit/cloud/v1', id, type]));
const rsa = key => ({ key, oaepHash: 'sha256', padding: crypto.constants.RSA_PKCS1_OAEP_PADDING });

function seal(type, content, publicKey) {
  if (!content || Buffer.byteLength(content) > 65536) throw Error('记忆正文限 1–65536 字节');
  const id = 'mem_' + crypto.randomBytes(12).toString('hex');
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(id, type));
  const data = Buffer.concat([cipher.update(content, 'utf8'), cipher.final()]);
  return { id, type, envelope: { v: 1, alg, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'),
    wrappedKey: crypto.publicEncrypt(rsa(publicKey), key).toString('base64url'), data: data.toString('base64url') } };
}

function open(record, type, id, privateKey) {
  const e = record.envelope;
  if (record.type !== type || record.id !== id || e?.alg !== alg || e.v !== 1) throw Error('记忆信封类型或编号不匹配');
  const key = crypto.privateDecrypt(rsa(privateKey), Buffer.from(e.wrappedKey, 'base64url'));
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(e.iv, 'base64url'));
  cipher.setAAD(aad(id, type));
  cipher.setAuthTag(Buffer.from(e.tag, 'base64url'));
  return Buffer.concat([cipher.update(Buffer.from(e.data, 'base64url')), cipher.final()]).toString('utf8');
}
module.exports = { open, seal };
