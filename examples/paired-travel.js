// Each invocation opens a fresh Agent session. Give the process only its own pairing file.
const fs = require('node:fs');
const envelope = require('../lib/cloud-envelope');
const type = 'mk.type.preference.travel';
const endpoint = new URL(process.env.MEMORYKIT_URL || 'http://127.0.0.1:8794');
if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) {
  throw Error('请使用 HTTPS 或 127.0.0.1 回环地址');
}
async function call(route, { token, body } = {}) {
  const res = await fetch(new URL(route, endpoint), {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(Error(data.error || '请求失败'), { status: res.status, code: data.code });
  return data;
}
async function run([command, input]) {
  if (!['remember', 'plan'].includes(command) || !input?.trim() || !process.env.MEMORYKIT_AGENT_KEY_FILE) {
    throw Error('设置 MEMORYKIT_AGENT_KEY_FILE 后运行 node examples/paired-travel.js remember "偏好" 或 plan "行程任务"');
  }
  const keyFile = process.env.MEMORYKIT_ENVELOPE_KEY_FILE;
  const health = await call('/health');
  const sealed = health.contentMode === 'agent-envelope-v1';
  if (sealed !== Boolean(keyFile)) {
    throw Error(sealed ? '该云端只接受密文，请设置 MEMORYKIT_ENVELOPE_KEY_FILE' : '服务未声明支持 Agent 密文信封');
  }
  const contentKey = sealed ? fs.readFileSync(keyFile) : null;
  const agent = command === 'remember' ? 'agent-a' : 'agent-b';
  const key = fs.readFileSync(process.env.MEMORYKIT_AGENT_KEY_FILE, 'utf8').trim();
  const { token } = await call('/v1/auth/login', { body: { agent_id: agent, pairing_key: key } });
  try {
    if (command === 'remember') {
      const body = sealed ? envelope.seal(type, input, contentKey) : { type, content: input };
      const { id } = await call('/v1/mk/memories', { token, body });
      return { id, message: '已保存出行偏好。' };
    }
    const { items } = await call('/v1/mk/memories?type=' + type + '&limit=1', { token });
    if (items.length) {
      const record = await call('/v1/mk/memories/' + encodeURIComponent(items[0].id), { token });
      const content = sealed ? envelope.open(record, type, items[0].id, contentKey) : record.content;
      return { id: record.id, message: input + ' · 规划时采用的出行偏好：' + content };
    } else return { message: input + ' · 使用默认行程，没有可用偏好。' };
  } catch (error) {
    if (command !== 'plan' || error.code !== 'MK_READ_NOT_AUTHORIZED') throw error;
    return { message: input + ' · 使用默认行程，没有可用偏好。' };
  } finally {
    await call('/v1/auth/logout', { token, body: {} });
  }
}
module.exports = { run };
if (require.main === module) {
  run(process.argv.slice(2)).then(result => console.log(result.message)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
