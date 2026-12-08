import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import memorySchema from '../lib/memory-schema.js';
import envelope from '../lib/cloud-envelope.js';

test('encrypted Agent envelope carries the same portable record', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const type = 'mk.type.preference.travel';
  const annotations = { provenance: { sourceKind: 'user_statement', sourceRef: 'conversation:42' },
    temporal: { observedAt: '2026-12-08T10:00:00+08:00' }, evidence: [{ ref: 'turn:42' }] };
  const sealed = envelope.seal(type, '靠窗座位', publicKey, annotations);
  assert.equal(envelope.open(sealed, type, sealed.id, privateKey), '靠窗座位');
  assert.deepEqual(envelope.openRecord(sealed, type, sealed.id, privateKey),
    { schema: 'memorykit/2', content: '靠窗座位', annotations });
  assert.ok(!JSON.stringify(sealed).includes('conversation:42'));
});

test('v1 plaintext record decoder remains compatible', () => {
  assert.deepEqual(memorySchema.decodeRecord('旧记忆', 'memorykit/v1'),
    { content: '旧记忆', annotations: null });
  assert.equal(memorySchema.normalizeAnnotations().provenance.sourceKind, 'agent_entry');
});

test('maximum byte content fits the encrypted Vault request even when JSON escaped', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const content = '\u0000'.repeat(65536);
  const sealed = envelope.seal('mk.type.activity.diary', content, publicKey);
  assert.ok(sealed.envelope.data.length < 550000);
  assert.ok(Buffer.byteLength(JSON.stringify(sealed)) < 600 * 1024);
  assert.equal(envelope.open(sealed, sealed.type, sealed.id, privateKey), content);
});
