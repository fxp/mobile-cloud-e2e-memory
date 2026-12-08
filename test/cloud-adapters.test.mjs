import test from 'node:test';
import assert from 'node:assert/strict';
import eos from '../adapter/storage/eos.js';

test('EOS adapter signs encoded object keys and reads paginated bucket listings', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    if (init.method === 'PUT') return new Response('', { status: 200 });
    const page = calls.length === 2
      ? '<ListBucketResult><Key>notes/a&amp;b</Key><NextContinuationToken>next+page</NextContinuationToken></ListBucketResult>'
      : '<ListBucketResult><Key>notes/中文</Key></ListBucketResult>';
    return new Response(page, { status: 200 });
  });
  const store = new eos.EosStore({
    ak: 'synthetic-ak', sk: 'synthetic-sk', bucket: 'test-bucket', region: 'test-region',
    endpoint: 'https://eos.example.test',
  });
  await store.put('notes/中文 空格.json', '{"ciphertext":"synthetic"}');
  assert.equal(new URL(calls[0].url).pathname, '/test-bucket/notes/%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.json');
  assert.match(calls[0].init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=synthetic-ak\/\d{8}\/test-region\/s3\/aws4_request,/);
  assert.equal(calls[0].init.headers['x-amz-content-sha256'].length, 64);
  assert.deepEqual(await store.list('notes/'), ['notes/a&b', 'notes/中文']);
  assert.equal(new URL(calls[2].url).searchParams.get('continuation-token'), 'next+page');
});
