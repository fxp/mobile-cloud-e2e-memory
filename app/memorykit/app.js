'use strict';

const $ = selector => document.querySelector(selector);
const groups = { preference: '个人偏好', profile: '个人资料', context: '工作与日程', activity: '活动', health: '健康' };
const levels = { low: '低敏感度', medium: '中敏感度', high: '高敏感度' };
const icons = {
  identity: 'M4 5h16v14H4z M8 14c1-2 4-2 5 0 M9 10a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M15 9h2 M15 13h2',
  contact: 'M4 6h16v12H4z M4 7l8 6 8-6',
  travel: 'M3 13l7-2 5-7 2 1-3 7 5 4-1 2-6-3-4 5-2-1 2-6-5 2z',
  food: 'M6 3v6c0 3 6 3 6 0V3 M9 3v18 M18 3c-3 3-3 9 0 9h1 M19 3v18',
  communication: 'M3 4h18v13H9l-6 4z M7 9h10 M7 12h7',
  project: 'M3 7h7l2 2h9v10H3z M3 7V5h7l2 2h7',
  schedule: 'M4 6h16v14H4z M8 3v6 M16 3v6 M4 11h16',
  web: 'M3 5h18v14H3z M3 9h18 M6 7h1',
  measurement: 'M3 12h4l3-7 4 14 3-7h4',
  agent: 'M4 8h16v11H4z M12 8V4h3 M8 12h1 M15 12h1 M9 16h6',
};
function el(tag, cls, value) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value !== undefined) node.textContent = value;
  return node;
}
function symbol(type) {
  const key = type?.id.split('.').pop();
  const box = el('span', 'symbol ' + (type?.category || ''));
  box.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const mark = document.createElementNS(svg.namespaceURI, 'path');
  mark.setAttribute('d', icons[key] || icons.agent);
  svg.append(mark); box.append(svg);
  return box;
}
function button(cls, title, fn) {
  const b = el('button', cls, title);
  b.type = 'button'; b.onclick = fn;
  return b;
}
let session = sessionStorage.getItem('mk.owner') || '';
let mode, types = [], agents = [], events = [], view = 'types', selection, drill = false;
let busy = false, verified = false, toastTimer, expiryTimer;
const login = $('#login');
function message(value = '', error = false) {
  clearTimeout(toastTimer);
  const box = $('#message');
  box.textContent = value; box.classList.toggle('error', error); box.hidden = !value;
  if (value && !error) toastTimer = setTimeout(() => { box.hidden = true; }, 4500);
}
async function api(path, method = 'GET', body) {
  const response = await fetch(path, { method, cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { ...(session && { Authorization: 'Bearer ' + session }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && session) disconnect();
    throw Error(data.error || '服务请求失败');
  }
  return data;
}
function disconnect() {
  clearTimeout(expiryTimer);
  session = ''; sessionStorage.removeItem('mk.owner');
  types = []; agents = []; events = []; verified = false; drill = false; view = 'types'; selection = null;
  $('#directory').replaceChildren(); $('#detail').replaceChildren();
  $('#workspace').hidden = $('#logout').hidden = true;
  $('#connect').hidden = false;
  login.reset();
}
function active(g) { return g && (g.read || g.write) && (!g.expiresAt || Date.parse(g.expiresAt) > Date.now()); }
function grant(agent, type) { return agent.grants.find(g => g.type === type.id && active(g)); }
function summary(g) { return g?.read && g.write ? '可读写' : g?.read ? '只读' : g?.write ? '只写' : '未授权'; }
function date(value) { return new Date(value).toLocaleString('zh-CN', { hour12: false }); }
function entry(item, type, info) {
  const b = button('entry', '', () => {
    selection = item.id; drill = true; render(); focusDetail();
  });
  b.setAttribute('aria-pressed', String(selection === item.id)); b.dataset.id = item.id;
  const label = el('span', 'text');
  label.append(el('strong', '', item.name), el('small', '', info));
  const arrow = el('span', 'chev', '›'); arrow.setAttribute('aria-hidden', 'true');
  b.append(symbol(type), label, arrow);
  return b;
}
function focusDetail() {
  const h = $('#detail h2'); h?.focus({ preventScroll: true });
  if (matchMedia('(max-width:690px)').matches) $('#panes').scrollIntoView({ block: 'start' });
}
function titleRow(name, type) {
  const row = el('div', 'detail-title'), h = el('h2', '', name);
  h.tabIndex = -1; row.append(symbol(type), h);
  return row;
}
function actions(agent, type, label, subtitle) {
  const g = grant(agent, type);
  const card = el('article', 'agent-card'), head = el('div', 'agent-head'), name = el('div');
  name.append(el('h3', '', label), el('span', 'agent-id', subtitle));
  head.append(name, el('span', 'state', summary(g))); card.append(head);
  for (const [op, text] of [['read', '读取'], ['write', '写入']]) {
    const row = el('div', 'grant-row');
    const b = button('switch', '', () => change(agent, type, op, !g?.[op]));
    b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(!!g?.[op]));
    b.setAttribute('aria-label', [agent.name, text, type.name].join(' '));
    b.disabled = busy || !verified;
    row.append(el('span', '', '允许' + text), b); card.append(row);
  }
  if (g?.expiresAt) card.append(el('p', 'expiry', '有效至 ' + date(g.expiresAt)));
  return card;
}
function render() {
  if (!session) return;
  const shared = new Set(agents.flatMap(a => a.grants.filter(active).map(g => g.type)));
  $('#shared').textContent = shared.size;
  $('#authorized').textContent = agents.filter(a => a.grants.some(active)).length;
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const dir = $('#directory'), detail = $('#detail');
  dir.replaceChildren(); detail.replaceChildren(); dir.hidden = view === 'audit';
  $('#panes').className = view === 'audit' ? 'audit' : drill ? 'drill' : '';
  if (view === 'audit') {
    detail.append(el('h2', '', '最近活动'));
    const verbs = { grant: '更新授权', revoke: '撤销授权', revoke_agent: '撤销全部授权', read: '读取记忆', write: '写入记忆', delete: '删除记忆', list: '查询记忆' };
    if (!events.length) detail.append(el('p', 'description', '暂无活动记录。'));
    for (const e of events) {
      const row = el('div', 'log');
      row.append(el('strong', '', (agents.find(a => a.id === e.agentId)?.name || e.agentId) + ' · ' + (verbs[e.action] || e.action)),
        el('span', 'state', { OK: '成功', DENIED: '已拒绝', NOOP: '无变更' }[e.result] || e.result),
        el('small', '', [types.find(t => t.id === e.type)?.name, e.action === 'grant' && summary(e), date(e.at)].filter(Boolean).join(' · ')));
      detail.append(row);
    }
    return;
  }
  const back = button('back', '‹ 返回列表', () => {
    drill = false; render(); $('#directory [aria-pressed=true]')?.focus();
  });
  detail.append(back);
  if (view === 'types') {
    const type = types.find(t => t.id === selection) || types.find(t => t.id === 'mk.type.preference.travel') || types[0];
    if (!type) { detail.append(el('p', '', '暂无已注册记忆类别。')); return; }
    selection = type.id;
    const categories = new Set([...Object.keys(groups), ...types.map(t => t.category)]);
    for (const cat of categories) {
      const items = types.filter(t => t.category === cat);
      if (!items.length) continue;
      dir.append(el('h3', 'group', groups[cat] || cat));
      for (const t of items) {
        const count = agents.filter(a => grant(a,t)).length;
        dir.append(entry(t, t, count ? count + ' 位助手已获授权' : '尚未共享'));
      }
    }
    detail.append(titleRow(type.name, type), el('p', 'description', type.description), el('span', 'sensitivity ' + type.sensitivity, levels[type.sensitivity] || type.sensitivity));
    for (const a of agents) detail.append(actions(a, type, a.name, a.id));
    if (!agents.length) detail.append(el('p', 'description', '暂无已注册助手。'));
  } else {
    const agent = agents.find(a => a.id === selection) || agents[0];
    if (!agent) { detail.append(el('p', '', '暂无已注册助手。')); return; }
    selection = agent.id;
    for (const a of agents) dir.append(entry(a, null, a.grants.filter(active).length + ' 类记忆已授权'));
    detail.append(titleRow(agent.name), el('p', 'description', agent.id));
    const revoke = button('revoke', '撤销该助手的全部授权', () => {
      if (window.confirm('撤销 ' + agent.name + ' 在所有记忆类别上的读取与写入权限？')) {
        mutate('/v1/mk/agents/' + encodeURIComponent(agent.id) + '/grants', 'DELETE', undefined, '已撤销 ' + agent.name + ' 的全部授权');
      }
    });
    revoke.disabled = busy || !verified || !agent.grants.some(active); detail.append(revoke);
    for (const t of types) detail.append(actions(agent, t, t.name, levels[t.sensitivity]));
  }
}
async function sync() {
  const [catalog, directory, audit] = await Promise.all([api('/v1/mk/types'), api('/v1/mk/agents'), api('/v1/mk/audit?limit=40')]);
  types = catalog.types; agents = directory.agents; events = audit.items.reverse();
  verified = true;
  $('#connect').hidden = true; $('#workspace').hidden = $('#logout').hidden = false;
  clearTimeout(expiryTimer);
  const deadlines = agents.flatMap(a => a.grants.filter(active).filter(g => g.expiresAt).map(g => Date.parse(g.expiresAt)));
  if (deadlines.length) expiryTimer = setTimeout(refresh, Math.min(2147483647, Math.max(0, Math.min(...deadlines) - Date.now()) + 1));
}
async function run(fn) {
  if (busy) return;
  busy = true;
  $('#refresh').disabled = $('#logout').disabled = $('#enter').disabled = true;
  try { await fn(); }
  catch (err) { message(err.message || '无法连接服务，请重试。', true); }
  finally {
    busy = false; $('#refresh').disabled = $('#logout').disabled = false; $('#enter').disabled = !mode;
    render();
  }
}
function refresh() {
  if (!session) return;
  return run(async () => { verified = false; await sync(); message(); });
}
function mutate(path, method, body, success) {
  return run(async () => {
    verified = false; render();
    try { await api(path, method, body); }
    catch (err) {
      if (session) await sync().catch(() => {});
      throw err;
    }
    await sync(); message(success);
  });
}
function change(agent, type, operation, enabled) {
  const action = operation === 'read' ? '读取' : '写入';
  return mutate('/v1/mk/grants', 'PATCH', { agent_id: agent.id, type: type.id, operation, enabled,
    if_updated_at: agent.grants.find(g => g.type === type.id)?.updatedAt ?? null },
    (enabled ? '已允许' : '已关闭') + ' ' + agent.name + ' ' + action + '「' + type.name + '」');
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => {
  view = b.dataset.view; drill = false; selection = null; render();
  if (view === 'audit') refresh();
};
$('#refresh').onclick = refresh;
$('#logout').onclick = () => run(async () => {
  try { await api('/v1/auth/logout', 'POST'); message('已退出登录'); }
  finally { disconnect(); }
});
login.onsubmit = e => {
  e.preventDefault();
  run(async () => {
    const secret = login.elements.secret.value;
    const body = mode === 'paired' ? { username: login.elements.username.value.trim(), password: secret } : mode === 'mobilecloud' ? { phone_token: secret.trim() } : { phone: login.elements.phone.value.trim(), code: secret.trim() };
    const result = await api('/v1/owner/login', 'POST', body);
    login.reset(); session = result.token; sessionStorage.setItem('mk.owner', session);
    await sync(); message();
  });
};
async function connect() {
  const health = await api('/health'); mode = health.authMode;
  const phone = mode === 'dev';
  const account = mode === 'paired';
  $('#username-field').hidden = !account; login.elements.username.required = account;
  login.elements.secret.autocomplete = account ? 'current-password' : 'one-time-code';
  $('#phone-field').hidden = !phone; login.elements.phone.required = phone;
  $('#secret-label').textContent = phone ? '验证码' : mode === 'mobilecloud' ? '号码认证令牌' : '密码';
  $('#hint').textContent = phone ? '使用当前服务的开发账号登录。' : mode === 'mobilecloud' ? '使用号码认证服务签发的令牌登录。' : '';
  $('#hint').hidden = account;
  if (session) await sync();
}
window.addEventListener('online', () => session ? refresh() : run(connect));
window.addEventListener('offline', () => { verified = false; render(); message('当前离线，重新连接后可修改授权。', true); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && session) refresh(); });
run(connect);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
