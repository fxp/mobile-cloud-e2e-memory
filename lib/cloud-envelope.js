const crypto = require('node:crypto');
const memorySchema = require('./memory-schema');

const alg = 'RSA-OAEP-256+A256GCM';
const aad = (id, type, userId) => {
  if (userId !== undefined && !/^u_[a-f0-9]{20}$/.test(userId)) throw Error('Invalid user context');
  return Buffer.from(JSON.stringify(['memorykit/cloud/v1', id, type, ...(userId === undefined ? [] : [userId])]));
};
const rsa = key => ({ key, oaepHash: 'sha256', padding: crypto.constants.RSA_PKCS1_OAEP_PADDING });

function seal(type, content, publicKey, annotations, userId) {
  if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content) > 65536) throw Error('记忆正文限 1–65536 字节');
  const plaintext = memorySchema.VERSION + '\n' + memorySchema.encodeRecord(content, annotations);
  const id = 'mem_' + crypto.randomBytes(12).toString('hex');
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(id, type, userId));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { id, type, envelope: { v: 1, alg, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'),
    wrappedKey: crypto.publicEncrypt(rsa(publicKey), key).toString('base64url'), data: data.toString('base64url') } };
}

function openRecord(record, type, id, privateKey, userId) {
  const e = record.envelope;
  if (record.type !== type || record.id !== id || e?.alg !== alg || e.v !== 1) throw Error('记忆信封类型或编号不匹配');
  const key = crypto.privateDecrypt(rsa(privateKey), Buffer.from(e.wrappedKey, 'base64url'));
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(e.iv, 'base64url'));
  cipher.setAAD(aad(id, type, userId));
  cipher.setAuthTag(Buffer.from(e.tag, 'base64url'));
  const plaintext = Buffer.concat([cipher.update(Buffer.from(e.data, 'base64url')), cipher.final()]).toString('utf8');
  if (plaintext.startsWith(memorySchema.VERSION + '\n'))
    return { schema: memorySchema.VERSION, ...memorySchema.decodeRecord(plaintext.slice(memorySchema.VERSION.length + 1), memorySchema.VERSION) };
  return { schema: 'memorykit/v1', content: plaintext, annotations: null };
}
function open(record, type, id, privateKey, userId) {
  return openRecord(record, type, id, privateKey, userId).content;
}
module.exports = { open, openRecord, seal };
