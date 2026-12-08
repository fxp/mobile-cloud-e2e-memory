/**
 * 最小通路 HTTP 服务：
 *   登录 -> 拿 token -> 写/读 Memory -> 登出
 * 无第三方依赖，Node >= 18 直接运行。
 */
const http = require('http');
const pkg = require('./package.json');
const config = require('./config');
const {
  agents,
  verifyToken,
  getSession,
  revokeSession,
  resolvePhone,
  login,
  ownerLogin,
} = require('./lib/auth');
const {
  createMemory,
  readMemory,
  listMemories,
  deleteMemory,
  getMemoryRecord,
  assertSpace,
  assertAccess,
} = require('./lib/memory');
const { deriveSpaceKey } = require('./lib/crypto');
const { createMemoryKit } = require('./lib/memorykit');
const { serveApp } = require('./lib/mk-app');
const { sessionSeconds: accountSessionSeconds } = require('./lib/owner-account');
const mkConsoleHtml = require('./lib/mk-console');

const { prefix: requestPath, handleConsent, transientRequests } = require('./lib/consent');
const requests = transientRequests();
const memorykit = createMemoryKit();

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
    // Demo console: inline script/style are intentional.
    'Content-Security-Policy':
      "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  });
  res.end(html);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('JSON 格式错误'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function authenticate(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  let payload;
  try {
    payload = verifyToken(token);
  } catch (e) {
    throw Object.assign(new Error(e.message), { status: 401 });
  }
  const session = getSession(payload.sid);
  if (
    !session ||
    session.sub !== payload.sub ||
    session.agent !== payload.agent
  ) {
    throw Object.assign(new Error('会话已失效，请重新登录'), { status: 401 });
  }
  return {
    userId: payload.sub,
    agentId: payload.agent,
    sid: payload.sid,
    role: payload.role || 'agent',
  };
}

function requireRole(ctx, role, label) {
  if (ctx.role !== role) {
    throw Object.assign(new Error(`需要${label}会话`), { status: 403 });
  }
}

async function handle(req, res, pairing) {
  if (pairing) pairing.checkOrigin(req);
  res.setHeader('Cache-Control', 'no-store');
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname;
  const method = req.method;

  if (method === 'GET' && serveApp(path, res)) return;
  if (pairing && !(path.startsWith('/v1/mk/') || [
    '/', '/health', '/v1/owner/login', '/v1/auth/login', '/v1/auth/logout', '/v1/whoami'
  ].includes(path))) return send(res, 404, { error: '未知接口' });

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization,Content-Type',
    });
    return res.end();
  }

  // 根路径给一个可读的服务信息页：容器平台（如 OAS）常用 / 做存活探测，
  // 直接 404 会被判定为不健康。
  if (method === 'GET' && path === '/') {
    return send(res, 200, {
      service: pairing ? 'memorykit' : 'mobile-cloud-e2e-memory',
      app: '/memorykit/',
      version: pkg.version,
      ok: true,
      store: config.store,
      authMode: pairing ? 'paired' : config.authMode,
      endpoints: pairing ? [
        'GET /health', 'POST /v1/owner/login', 'POST /v1/auth/login', 'GET /v1/mk/types',
        'PATCH /v1/mk/grants', 'GET /v1/mk/memories', 'POST /v1/mk/memories',
      ] : [
        'GET /health',
        'POST /v1/auth/login',
        'POST /v1/auth/logout',
        'GET /v1/whoami',
        'POST /v1/memory',
        'GET /v1/memory?space=',
      ],
    });
  }

  if (method === 'GET' && path === '/health') {
    return send(res, 200, {
      ok: true,
      store: config.store,
      authMode: pairing ? 'paired' : config.authMode,
      time: new Date().toISOString(),
    });
  }

  if (method === 'POST' && path === '/v1/auth/login') {
    const body = await readBody(req);
    if (pairing) {
      const userId = pairing.authenticate(body.agent_id, body.pairing_key);
      return send(res, 200, login({ agentId: body.agent_id, userId }));
    }
    const phone = await resolvePhone({
      phone: body.phone,
      code: body.code,
      phoneToken: body.phone_token,
    });
    const result = login({ agentId: body.agent_id, phone });
    return send(res, 200, result);
  }

  if (method === 'POST' && path === '/v1/auth/logout') {
    const ctx = authenticate(req);
    revokeSession(ctx.sid);
    return send(res, 200, { ok: true });
  }

  if (method === 'GET' && path === '/v1/whoami') {
    const ctx = authenticate(req);
    return send(res, 200, ctx);
  }

  // Key Service：登录 + 空间权限校验后，才发放空间子密钥（POC 版，TTL 由会话控制）
  if (path === '/v1/keys/space' && method === 'POST') {
    const ctx = authenticate(req);
    const body = await readBody(req);
    const space = body.space || `private:${ctx.agentId}`;
    assertSpace(space);
    assertAccess(ctx.agentId, space);
    const key = deriveSpaceKey(ctx.userId, space);
    return send(res, 200, {
      space,
      keyVersion: 1,
      spaceKey: key.toString('base64'),
      expiresIn: 300,
      agentId: ctx.agentId,
    });
  }

  // ---------------- MemoryKit：统一记忆标准 + 按类型授权 ----------------

  // Owner 授权控制台（静态页面，页面内登录后调用 API）
  if (method === 'GET' && path === '/v1/mk/console') {
    if (pairing) {
      res.writeHead(302, { Location: '/memorykit/' });
      return res.end();
    }
    return sendHtml(res, 200, mkConsoleHtml());
  }

  // 用户本人登录（只做授权，不读写内容）
  if (method === 'POST' && path === '/v1/owner/login') {
    const body = await readBody(req, pairing ? 4096 : undefined);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return send(res, 400, { error: '需要登录信息' });
    }
    if (pairing && (Object.hasOwn(body, 'username') || Object.hasOwn(body, 'password'))) {
      const userId = pairing.accountLogin(body, req.socket.remoteAddress);
      return send(res, 200, ownerLogin({ userId, ttlSeconds: accountSessionSeconds }));
    }
    if (pairing) {
      const userId = pairing.authenticate(null, body.pairing_key, 'owner');
      return send(res, 200, ownerLogin({ userId }));
    }
    const phone = await resolvePhone({
      phone: body.phone,
      code: body.code,
      phoneToken: body.phone_token,
    });
    return send(res, 200, ownerLogin({ phone }));
  }

  // 类型目录（标准本身）
  if (method === 'GET' && path === '/v1/mk/types') {
    authenticate(req);
    return send(res, 200, {
      schema: 'memorykit/v1',
      recordSchema: require('./lib/memory-schema').VERSION,
      types: memorykit.typeCatalog(),
    });
  }

  if (method === 'GET' && path === '/v1/mk/schema') {
    authenticate(req);
    return send(res, 200, require('./lib/memory-schema').schema);
  }

  if (path === requestPath || path.startsWith(requestPath + '/')) {
    const ctx = authenticate(req);
    const body = method === 'POST' ? await readBody(req, 4096) : null;
    const result = handleConsent({ path, method, body, userId: ctx.userId, owner: ctx.role === 'owner',
      agent: agents[ctx.agentId], store: requests, apply(r, approved) {
        const scope = { userId: ctx.userId, agentId: r.agentId };
        const prev = memorykit.listGrants(scope).find(g => g.type === r.type);
        memorykit.setGrant({ ...scope, type: r.type, expiresAt: prev?.expiresAt,
          read: !!prev?.read || approved.includes('read'), write: !!prev?.write || approved.includes('write') });
      } });
    return send(res, result.status, result.request);
  }

  // Agent 自查：每个类型的三态授权
  if (method === 'GET' && path === '/v1/mk/status') {
    const ctx = authenticate(req);
    requireRole(ctx, 'agent', 'Agent');
    return send(res, 200, {
      agentId: ctx.agentId,
      types: memorykit.status({ userId: ctx.userId, agentId: ctx.agentId }),
    });
  }

  // 用户查看授权
  if (method === 'GET' && path === '/v1/mk/grants') {
    const ctx = authenticate(req);
    requireRole(ctx, 'owner', '用户本人');
    const agentId = url.searchParams.get('agent_id') || undefined;
    return send(res, 200, {
      grants: memorykit.listGrants({ userId: ctx.userId, agentId }),
    });
  }

  // 用户授权
  if (['PUT', 'PATCH'].includes(method) && path === '/v1/mk/grants') {
    const ctx = authenticate(req);
    requireRole(ctx, 'owner', '用户本人');
    const body = await readBody(req);
    if (!Object.hasOwn(agents, body.agent_id)) {
      throw Object.assign(new Error(`未注册的 Agent: ${body.agent_id || ''}`), {
        status: 400,
        code: 'MK_UNKNOWN_AGENT',
      });
    }
    if (method === 'PATCH') {
      const grant = memorykit.updatePermission({ userId: ctx.userId, agentId: body.agent_id,
        type: body.type, operation: body.operation, enabled: body.enabled, ifUpdatedAt: body.if_updated_at });
      return send(res, 200, { grant });
    }
    const grant = memorykit.setGrant({
      userId: ctx.userId,
      agentId: body.agent_id,
      type: body.type,
      read: body.read,
      write: body.write,
      expiresInSeconds: body.expires_in,
    });
    return send(res, 200, { grant });
  }

  // 用户查看已注册 Agent（授权控制台用）
  if (method === 'GET' && path === '/v1/mk/agents') {
    const ctx = authenticate(req);
    requireRole(ctx, 'owner', '用户本人');
    return send(res, 200, {
      agents: Object.values(agents).map((a) => ({
        id: a.id,
        name: a.name || a.id,
        scopes: a.scopes || [],
        grants: memorykit.listGrants({ userId: ctx.userId, agentId: a.id }),
      })),
    });
  }

  // 解绑 Agent：撤销该 Agent 在当前用户下的全部类型授权
  const mkAgentRevoke = path.match(/^\/v1\/mk\/agents\/([^/]+)\/grants$/);
  if (mkAgentRevoke && method === 'DELETE') {
    const ctx = authenticate(req);
    requireRole(ctx, 'owner', '用户本人');
    const agentId = decodeURIComponent(mkAgentRevoke[1]);
    if (!agents[agentId]) {
      throw Object.assign(new Error(`未注册的 Agent: ${agentId}`), {
        status: 400,
        code: 'MK_UNKNOWN_AGENT',
      });
    }
    return send(res, 200, memorykit.revokeAgent({ userId: ctx.userId, agentId }));
  }

  // 用户撤销授权
  if (method === 'DELETE' && path === '/v1/mk/grants') {
    const ctx = authenticate(req);
    requireRole(ctx, 'owner', '用户本人');
    const body = method === 'DELETE' ? await readBody(req) : {};
    return send(
      res,
      200,
      memorykit.revokeGrant({
        userId: ctx.userId,
        agentId: body.agent_id || url.searchParams.get('agent_id'),
        type: body.type || url.searchParams.get('type'),
      })
    );
  }

  // Agent 写入记忆
  if (method === 'POST' && path === '/v1/mk/memories') {
    const ctx = authenticate(req);
    requireRole(ctx, 'agent', 'Agent');
    const body = await readBody(req);
    const out = await memorykit.write({
      userId: ctx.userId,
      agentId: ctx.agentId,
      type: body.type,
      content: body.content,
      tags: body.tags,
      metadata: body.metadata,
      annotations: body.annotations,
    });
    return send(res, 201, out);
  }

  // Agent 列出可见记忆（未授权类型不可见）
  if (method === 'GET' && path === '/v1/mk/memories') {
    const ctx = authenticate(req);
    requireRole(ctx, 'agent', 'Agent');
    const items = await memorykit.list({
      userId: ctx.userId,
      agentId: ctx.agentId,
      type: url.searchParams.get('type') || undefined,
    });
    return send(res, 200, { items, total: items.length });
  }

  const mkItem = path.match(/^\/v1\/mk\/memories\/([^/]+)$/);
  if (mkItem && (method === 'GET' || method === 'DELETE')) {
    const ctx = authenticate(req);
    requireRole(ctx, 'agent', 'Agent');
    const memoryId = decodeURIComponent(mkItem[1]);
    if (method === 'GET') {
      return send(
        res,
        200,
        await memorykit.read({
          userId: ctx.userId,
          agentId: ctx.agentId,
          memoryId,
        })
      );
    }
    return send(
      res,
      200,
      await memorykit.remove({
        userId: ctx.userId,
        agentId: ctx.agentId,
        memoryId,
      })
    );
  }

  // 审计日志（仅用户本人，可按 Agent / 类型 / 动作 / 结果过滤）
  if (method === 'GET' && path === '/v1/mk/audit') {
    const ctx = authenticate(req);
    requireRole(ctx, 'owner', '用户本人');
    return send(res, 200, {
      items: memorykit.audit({
        userId: ctx.userId,
        limit: url.searchParams.get('limit') || 50,
        agentId: url.searchParams.get('agent_id') || undefined,
        type: url.searchParams.get('type') || undefined,
        action: url.searchParams.get('action') || undefined,
        result: url.searchParams.get('result') || undefined,
      }),
    });
  }

  if (path === '/v1/memory' && method === 'POST') {
    const ctx = authenticate(req);
    const body = await readBody(req);
    const space = body.space || `private:${ctx.agentId}`;
    const out = await createMemory({
      userId: ctx.userId,
      agentId: ctx.agentId,
      space,
      content: body.content,
      tags: body.tags,
    });
    return send(res, 200, out);
  }

  if (path === '/v1/memory' && method === 'GET') {
    const ctx = authenticate(req);
    const space = url.searchParams.get('space') || `private:${ctx.agentId}`;
    const items = await listMemories({
      userId: ctx.userId,
      agentId: ctx.agentId,
      space,
    });
    return send(res, 200, { space, items });
  }

  const cm = path.match(/^\/v1\/memory\/([^/]+)\/ciphertext$/);
  if (cm && method === 'GET') {
    const ctx = authenticate(req);
    const space = url.searchParams.get('space') || `private:${ctx.agentId}`;
    const memoryId = decodeURIComponent(cm[1]);
    const record = await getMemoryRecord({
      userId: ctx.userId,
      agentId: ctx.agentId,
      space,
      memoryId,
    });
    return send(res, 200, { id: memoryId, space, record });
  }

  const m = path.match(/^\/v1\/memory\/([^/]+)$/);
  if (m && (method === 'GET' || method === 'DELETE')) {
    const ctx = authenticate(req);
    const space = url.searchParams.get('space') || `private:${ctx.agentId}`;
    const memoryId = decodeURIComponent(m[1]);
    if (method === 'GET') {
      const out = await readMemory({
        userId: ctx.userId,
        agentId: ctx.agentId,
        space,
        memoryId,
      });
      return send(res, 200, out);
    }
    const out = await deleteMemory({
      userId: ctx.userId,
      agentId: ctx.agentId,
      space,
      memoryId,
    });
    return send(res, 200, out);
  }

  return send(res, 404, { error: 'Not Found' });
}

function createServer({ pairing } = {}) {
  return http.createServer((req, res) => {
    handle(req, res, pairing).catch((err) => {
      const status = err.status || 500;
      if (status >= 500) console.error(err);
      send(res, status, {
        error: err.message || 'Internal Error',
        ...(err.code ? { code: err.code } : {}),
      });
    });
  });
}

if (require.main === module) {
  const host = process.env.BIND_HOST || '127.0.0.1';
  const server = createServer();
  server.listen(config.port, host, () => {
    console.log(`agent-memory server: http://${host}:${server.address().port}`);
    console.log(`store=${config.store} auth=${config.authMode}`);
    if (config.store === 'local') console.log(`data dir: ${config.dataDir}`);
  });
}

module.exports = { createServer };
