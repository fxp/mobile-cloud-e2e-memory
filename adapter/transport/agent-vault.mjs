const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };

// A Worker Service Binding and an external HTTPS Vault expose the same request API.
export async function requestVault(env, path, token, body) {
  let target = 'https://memorykit.internal';
  let client = env.MEMORYKIT;
  if (env.MEMORYKIT_ORIGIN) {
    const origin = new URL(env.MEMORYKIT_ORIGIN);
    if (origin.protocol !== 'https:' || origin.origin !== env.MEMORYKIT_ORIGIN)
      fail(503, 'INVALID_VAULT_ORIGIN');
    target = origin.origin;
    client = globalThis;
  }
  const reply = await client.fetch(target + path, {
    method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (!reply.headers.get('Content-Type')?.includes('application/json')) fail(502, 'VAULT_NON_JSON_' + reply.status);
  const data = await reply.json();
  if (!reply.ok) fail(reply.status, data.code || 'VAULT_REQUEST_FAILED');
  return data;
}
