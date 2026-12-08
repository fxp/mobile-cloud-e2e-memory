// The VPC binding fixes the sole destination to the ECS loopback listener.
export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    const target = 'http://vault.internal' + incoming.pathname + incoming.search;
    const headers = new Headers();
    for (const name of ['authorization', 'content-type', 'origin', 'x-mk-device', 'x-mk-time', 'x-mk-nonce', 'x-mk-proof']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    try {
      return await env.MOBILE_VAULT.fetch(target, {
        method: request.method, headers, body: request.body, redirect: 'manual',
      });
    } catch {
      return Response.json({ code: 'MK_VAULT_UNAVAILABLE' }, {
        status: 502, headers: { 'Cache-Control': 'no-store' },
      });
    }
  },
};
