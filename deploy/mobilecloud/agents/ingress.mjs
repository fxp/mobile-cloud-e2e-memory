// Each public Agent hostname has exactly one VPC Service bound to its ECS listener.
export default {
  async fetch(request, env) {
    const headers = new Headers();
    for (const name of ['authorization', 'content-type', 'x-agent-session']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    const { pathname } = new URL(request.url);
    try {
      return await env.ECS_AGENT.fetch('http://agent.internal' + pathname, {
        method: request.method, headers, body: request.body, redirect: 'manual',
      });
    } catch {
      return Response.json({ code: 'AGENT_UNAVAILABLE' }, {
        status: 502, headers: { 'Cache-Control': 'no-store' },
      });
    }
  },
};
