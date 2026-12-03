// No permission state, requests or responses are cached. A lost connection must fail closed.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.mode === 'navigate' && url.origin === self.location.origin && url.pathname === '/memorykit/') {
    event.respondWith(fetch(event.request).catch(() => new Response(
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MemoryKit 离线</title><h1>无法连接 MemoryKit</h1><p>授权变更需要连接服务。</p><a href="/memorykit/">重新连接</a></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
    )));
  }
});
