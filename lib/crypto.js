/**
 * 信封加密：
 *   MK (本地/KMS)
 *    └─ UMK = HKDF(MK, "umk:"+userId)
 *        └─ SpaceKey = HKDF(UMK, "space:"+spaceId)
 *            └─ ItemKey = HKDF(SpaceKey, "item:"+memoryId)
 *
 * 算法：AES-256-GCM，AAD 绑定 user/space/memory，防止密文被调包。
 */
const crypto = require('crypto');
const config = require('../config');

function b64(buf) {
  return Buffer.from(buf).toString('base64');
}
function unb64(s) {
  return Buffer.from(s, 'base64');
}

function hkdf(ikm, salt, info, len = 32) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.from(salt), Buffer.from(info), len));
}

function deriveUserKey(userId) {
  return hkdf(config.masterKey, `umk:${userId}`, 'agent-memory/umk/v1');
}

function deriveSpaceKey(userId, spaceId) {
  return hkdf(deriveUserKey(userId), `space:${spaceId}`, 'agent-memory/space/v1');
}

function deriveItemKey(userId, spaceId, memoryId) {
  return hkdf(
    deriveSpaceKey(userId, spaceId),
    `item:${memoryId}`,
    'agent-memory/item/v1'
  );
}

function aadFor({ userId, spaceId, memoryId }) {
  return Buffer.from(
    JSON.stringify({ u: userId, s: spaceId, m: memoryId, v: 1 }),
    'utf8'
  );
}

function encryptMemory({ userId, spaceId, memoryId, plaintext }) {
  const key = deriveItemKey(userId, spaceId, memoryId);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aadFor({ userId, spaceId, memoryId }));
  const data = Buffer.concat([
    cipher.update(Buffer.from(plaintext, 'utf8')),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return {
    v: 1,
    alg: 'A256GCM',
    // 与 aadFor() 保持完全一致，方便 Agent 侧用 record.aad 直接重建 AAD
    aad: { u: userId, s: spaceId, m: memoryId, v: 1 },
    iv: b64(iv),
    tag: b64(tag),
    data: b64(data),
  };
}

function decryptMemory({ userId, spaceId, memoryId, record }) {
  if (!record || record.v !== 1 || record.alg !== 'A256GCM') {
    throw new Error('不支持的密文格式');
  }
  // 防止把 A 用户的密文塞到 B 用户名下
  const aad = record.aad || {};
  if (aad.u !== userId || aad.s !== spaceId || aad.m !== memoryId) {
    throw new Error('AAD 不匹配，密文可能被调包');
  }

  const key = deriveItemKey(userId, spaceId, memoryId);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, unb64(record.iv));
  decipher.setAAD(aadFor({ userId, spaceId, memoryId }));
  decipher.setAuthTag(unb64(record.tag));
  return Buffer.concat([
    decipher.update(unb64(record.data)),
    decipher.final(),
  ]).toString('utf8');
}

module.exports = {
  deriveUserKey,
  deriveSpaceKey,
  deriveItemKey,
  encryptMemory,
  decryptMemory,
};