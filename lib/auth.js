/**
 * 认证：手机号登录 -> 绑定 Agent -> 签发短期会话 token。
 *
 * dev 模式：手机号 + 固定验证码，便于本地跑通。
 * mobilecloud 模式：调用移动云号码认证适配器（需先完成应用报备）。
 *
 * 生产建议：把这里替换成标准 OIDC Provider，Agent 作为 OAuth Client。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const AGENTS_FILE = path.join(config.dataDir, 'agents.json');
const DEFAULT_AGENTS = {
  'agent-a': {
    id: 'agent-a',
    name: 'Agent A',
    scopes: ['memory:rw'],
    spaces: ['private:agent-a', 'shared:demo'],
  },
  'agent-b': {
    id: 'agent-b',
    name: 'Agent B',
    scopes: ['memory:rw'],
    spaces: ['private:agent-b', 'shared:demo'],
  },
};

function loadAgents() {
  if (!fs.existsSync(AGENTS_FILE)) {
    fs.writeFileSync(AGENTS_FILE, JSON.stringify(DEFAULT_AGENTS, null, 2));
  }
  return JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8'));
}

const agents = loadAgents();

/* ---------------- token ---------------- */

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function signToken(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig = crypto
    .createHmac('sha256', config.authSecret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') throw new Error('缺少 token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('token 格式错误');
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', config.authSecret)
    .update(`${header}.${body}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('token 签名错误');
  }
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('token 已过期');
  }
  return payload;
}

/* ---------------- sessions ---------------- */

const sessions = new Map(); // sid -> { sub, agent, exp, revoked }

function createSession({ userId, agentId = null, role = 'agent', ttlSeconds = 900 }) {
  const sid = crypto.randomBytes(16).toString('hex');
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  sessions.set(sid, { sub: userId, agent: agentId, role, exp, revoked: false });
  return { sid, exp };
}

function getSession(sid) {
  const s = sessions.get(sid);
  if (!s || s.revoked || s.exp < Math.floor(Date.now() / 1000)) return null;
  return s;
}

function revokeSession(sid) {
  const s = sessions.get(sid);
  if (s) s.revoked = true;
}

function gcSessions() {
  const now = Math.floor(Date.now() / 1000);
  for (const [sid, s] of sessions) if (s.exp < now || s.revoked) sessions.delete(sid);
}
setInterval(gcSessions, 60_000).unref();

/* ---------------- phone -> user ---------------- */

function userIdFromPhone(phone) {
  // 不存明文手机号；用单向哈希做用户主键
  return 'u_' + crypto.createHash('sha256').update(`phone:${phone}`).digest('hex').slice(0, 20);
}

async function resolvePhone({ phone, code, phoneToken }) {
  if (config.authMode === 'dev') {
    if (!phone || !/^1\d{10}$/.test(phone)) {
      throw Object.assign(new Error('手机号格式不正确'), { status: 401 });
    }
    if (code !== config.devOtp) {
      throw Object.assign(new Error('验证码不正确'), { status: 401 });
    }
    return phone;
  }

  if (config.authMode === 'mobilecloud') {
    if (!phoneToken) {
      throw Object.assign(new Error('缺少号码认证 token'), { status: 401 });
    }
    // 适配器：不同接入方式（一键登录/本机号码校验）字段不同，按实际合同替换。
    // 期望上游返回 { phone: "138..." }
    const res = await fetch(config.phoneAuth.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-App-Id': config.phoneAuth.appId,
        'X-App-Key': config.phoneAuth.appKey,
      },
      body: JSON.stringify({ token: phoneToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.phone) {
      throw Object.assign(
        new Error(`号码认证失败: ${data.message || res.status}`),
        { status: 401 }
      );
    }
    return data.phone;
  }

  throw new Error(`未知 AUTH_MODE: ${config.authMode}`);
}

function login({ agentId, phone }) {
  const agent = agents[agentId];
  if (!agent) throw new Error('未注册的 Agent');
  const userId = userIdFromPhone(phone);
  const { sid, exp } = createSession({ userId, agentId, role: 'agent', ttlSeconds: 900 });
  const token = signToken({
    sub: userId,
    agent: agentId,
    sid,
    role: 'agent',
    scope: agent.scopes.join(' '),
    iat: Math.floor(Date.now() / 1000),
    exp,
  });
  return { token, userId, agentId, expiresIn: exp - Math.floor(Date.now() / 1000) };
}

/**
 * 用户本人登录（owner 会话）：只用于查看/变更授权，不持有任何 Agent 身份，
 * 也不能读写记忆内容。对应 HealthKit 里「用户在健康 App 里授权」的那一侧。
 */
function ownerLogin({ phone }) {
  const userId = userIdFromPhone(phone);
  const { sid, exp } = createSession({ userId, agentId: null, role: 'owner', ttlSeconds: 900 });
  const token = signToken({
    sub: userId,
    agent: null,
    sid,
    role: 'owner',
    scope: 'memory:owner',
    iat: Math.floor(Date.now() / 1000),
    exp,
  });
  return { token, userId, role: 'owner', expiresIn: exp - Math.floor(Date.now() / 1000) };
}

module.exports = {
  agents,
  signToken,
  verifyToken,
  createSession,
  getSession,
  revokeSession,
  resolvePhone,
  userIdFromPhone,
  login,
  ownerLogin,
};