// Run this process on the Agent host. Its only result is an opaque receipt.
const readline = require('node:readline');
async function propose(task, { url, token }) {
  if (typeof task !== 'string' || !task.trim() || Buffer.byteLength(task) > 360) {
    throw Error('请提供 1 到 360 字节的行程任务');
  }
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw Error('需要 SSH 转发的回环地址');
  }
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(token || '')) throw Error('缺少云端助手配对凭证');
  const candidates = [
    { mode: 'rail', label: task + ' · 铁路方案，优先比较直达车次。' },
    { mode: 'air', label: task + ' · 航空方案，优先比较航班与机场接驳。' },
    { mode: 'car', label: task + ' · 自驾方案，先确认路线与中途休息点。' },
  ];
  const response = await fetch(new URL('/v2/tasks/travel', endpoint), { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'travel.preference', candidates }),
    redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (response.status !== 202) throw Error('任务入口返回 HTTP ' + response.status);
  const result = await response.json();
  if (!/^[0-9a-f]{24}$/.test(result.receipt) || Object.keys(result).length !== 1) throw Error('回执格式异常');
  return { receipt: result.receipt };
}
if (require.main === module) {
  (async () => {
    const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const task of input) {
      if (!task.trim()) continue;
      const result = await propose(task.trim(), { url: process.env.TRAVEL_AGENT_URL || 'http://127.0.0.1:18793',
        token: process.env.TRAVEL_AGENT_TOKEN });
      console.log(JSON.stringify(result));
    }
  })().catch(e => {
    console.error('云端助手未收到任务回执：' + e.message);
    process.exitCode = 1;
  });
}
module.exports = { propose };
