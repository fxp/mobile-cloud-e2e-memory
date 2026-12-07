// Run in the trusted Agent process. The Android caller receives only the request ID.
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

async function main() {
  const [agent_id, type, ops, purpose] = process.argv.slice(2);
  if (!process.env.MEMORYKIT_URL) throw new Error('请设置 MEMORYKIT_URL 为自己的 MemoryKit 服务地址');
  const origin = new URL(process.env.MEMORYKIT_URL);
  const loopback = origin.protocol === 'http:' && origin.hostname === '127.0.0.1';
  if (origin.username || origin.password || origin.href !== origin.origin + '/' ||
      (!loopback && origin.protocol !== 'https:')) throw new Error('请配置可信服务的 HTTPS 根地址');
  if (!purpose || !process.env.MEMORYKIT_AGENT_KEY_FILE) throw new Error(
    '用法：设置 MEMORYKIT_AGENT_KEY_FILE 后运行 node examples/request-authorization.js AGENT TYPE read,write 用途');
  let token;
  async function api(path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(origin.origin + path, { method: body ? 'POST' : 'GET', redirect: 'error', headers,
      signal: AbortSignal.timeout(15000), body: body && JSON.stringify(body) });
    if (!res.ok) throw new Error('MemoryKit HTTP ' + res.status);
    return res.json();
  }
  const pairing_key = fs.readFileSync(process.env.MEMORYKIT_AGENT_KEY_FILE, 'utf8').trim();
  token = (await api('/v1/auth/login', { agent_id, pairing_key })).token;
  try {
    let r = await api('/v1/mk/requests', { type, operations: ops.split(','), purpose });
    console.log('在 Android 手机上打开 ' + origin.origin + '/memorykit/open.html#' + r.id);
    console.log('Android 申请编号 ' + r.id);
    while (r.status === 'pending') {
      await delay(2000);
      r = await api('/v1/mk/requests/' + r.id);
    }
    console.log(JSON.stringify({ status: r.status, type: r.type, approved: r.approved }));
  } finally { await api('/v1/auth/logout', {}); }
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
