const $ = id => document.getElementById(id);
const fragment = location.hash.slice(1);
if (fragment) { sessionStorage.setItem('owner', fragment); history.replaceState(null, '', '/'); }
const owner = sessionStorage.getItem('owner');
let a, b, sessionCount = 0, readRevision = 0;
async function control(route, data) {
  const response = await fetch('/control/' + route, { method: data ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + (owner || ''), 'Content-Type': 'application/json' },
    body: data && JSON.stringify(data) });
  const body = await response.json();
  if (!response.ok) throw Error(body.error);
  return body;
}
async function worker(agent) {
  const { credential } = await control('session', { agent });
  const instance = new Worker('/agent.js');
  instance.postMessage({ command: 'start', credential });
  return instance;
}
function notify(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}
function run(instance, message, button, output) {
  button.disabled = true;
  const version = readRevision;
  instance.onmessage = ({ data }) => {
    button.disabled = false;
    if (output === 'answer' && version !== readRevision) return;
    notify(output, data.error || data.text + '\n操作编号 ' + data.ref, Boolean(data.error));
  };
  instance.onerror = () => { button.disabled = false; notify(output, '助手执行失败，请刷新或新建会话。', true); };
  instance.postMessage(message);
}
for (const agent of ['A', 'B']) {
  const input = $('grant' + agent);
  input.onchange = async () => {
    const next = input.checked;
    input.disabled = true;
    try {
      const grants = await control('grants', { agent, operation: agent === 'A' ? 'write' : 'read', enabled: next });
      input.checked = grants[agent];
      if (agent === 'B') readRevision++;
      notify('grantStatus', (agent === 'A' ? '生活助手 A · 写入' : '旅行助手 B · 读取') + (next ? '已授权。' : '已撤销，下次调用即时生效。'));
    } catch (e) { input.checked = !next; notify('grantStatus', e.message, true); }
    finally { input.disabled = false; }
  };
}
$('remember').onsubmit = e => {
  e.preventDefault();
  run(a, { command: 'remember', value: { mode: $('mode').value, note: $('note').value.trim() } }, $('save'), 'saved');
};
$('newSession').onclick = async () => {
  $('newSession').disabled = true;
  try {
    const fresh = await worker('B');
    b?.terminate(); b = fresh;
    $('sessionState').textContent = '本页会话 ' + (++sessionCount) + ' · 本地规划';
    $('task').value = ''; notify('answer', ''); $('submitTask').disabled = false; $('task').focus();
  } catch (e) { notify('answer', e.message, true); }
  finally { $('newSession').disabled = false; }
};
$('plan').onsubmit = e => {
  e.preventDefault();
  const task = $('task').value.trim();
  if (task) run(b, { command: 'plan', task }, $('submitTask'), 'answer');
};
(async () => {
  const grants = await control('grants');
  a = await worker('A');
  for (const agent of ['A', 'B']) { $('grant' + agent).checked = grants[agent]; $('grant' + agent).disabled = false; }
  $('save').disabled = $('newSession').disabled = false;
  notify('grantStatus', '权限设置保存在这台设备上。');
})().catch(e => notify('grantStatus', e.message, true));
