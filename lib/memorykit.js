/**
 * MemoryKit：参照 HealthKit 的对象类型与按类型授权模型，为 Agent 记忆提供统一标准。
 *
 * 与 HealthKit 的对应关系：
 *   HKObjectType   <-> MKMemoryType（mk.type.*）
 *   HKSample       <-> MKMemoryRecord（一条加密记忆）
 *   HKSource       <-> Agent（手机号认证登录的 Agent 身份）
 *   share/read 授权 <-> grant { read, write }
 *   Health 应用    <-> 用户本人（owner 会话，只做授权，不读写记忆）
 *
 * 关键语义：
 *   - 记忆属于「用户」，不属于 Agent。同一手机号登录的不同 Agent 共用同一份用户记忆库。
 *   - 默认拒绝：没有显式授权的类型，既不能读也不能写，列表中不可见。
 *   - 读、写分离授权，互不隐含（HealthKit 的 read 与 share 也是两件事）。
 *   - 授权可随时撤销、可带过期时间；撤销后下一次请求立即生效。
 *   - 所有授权变更与访问都写审计日志。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { encryptMemory, decryptMemory } = require('./crypto');
const { createStore } = require('./store');
const memorySchema = require('./memory-schema');

/** 用户级记忆空间：同一 userId 下所有 Agent 共用 */
const USER_SPACE = 'user';

const MAX_CONTENT_BYTES = 64 * 1024;
const MAX_TAGS = 20;
const MAX_TAG_LEN = 32;

/**
 * 类型目录（标准的一部分）。
 * sensitivity 用于授权界面的风险提示，不参与鉴权。
 */
const TYPE_CATALOG = require('./memory-types.json');

const TYPE_INDEX = new Map(TYPE_CATALOG.map((t) => [t.id, t]));

const STATES = {
  AUTHORIZED: 'authorized',
  DENIED: 'denied',
  NOT_DETERMINED: 'notDetermined',
};

function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function assertType(type) {
  if (typeof type !== 'string' || !TYPE_INDEX.has(type)) {
    throw httpError(400, 'MK_UNKNOWN_TYPE', `未注册的记忆类型: ${type}`);
  }
}

/** 与 memory.js 保持一致的存储键布局，但固定在 user 空间 */
function b64url(s) {
  return Buffer.from(s, 'utf8').toString('base64url');
}

function objectKey(userId, memoryId) {
  return `u/${b64url(userId)}/s/${b64url(USER_SPACE)}/${memoryId}.json`;
}

function objectPrefix(userId) {
  return `u/${b64url(userId)}/s/${b64url(USER_SPACE)}/`;
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * 授权存储。结构：
 * { "<userId>": { "<agentId>": { "<type>": { read, write, grantedAt, updatedAt, expiresAt } } } }
 */
class GrantStore {
  constructor(file) {
    this.file = file;
    this.data = this.#load();
  }

  #load() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  #saveAgent(userId, agentId, grants) {
    const agents = { ...this.data[userId] };
    if (grants) agents[agentId] = grants;
    else delete agents[agentId];
    const next = { ...this.data, [userId]: agents };
    writeJsonAtomic(this.file, next);
    this.data = next;
  }

  get(userId, agentId, type) {
    const rec = this.data[userId]?.[agentId]?.[type];
    if (!rec) return null;
    if (rec.expiresAt && Date.parse(rec.expiresAt) <= Date.now()) {
      this.remove(userId, agentId, type);
      return null;
    }
    return rec;
  }

  /** HealthKit 的三态：authorized / denied / notDetermined */
  status(userId, agentId, type) {
    const rec = this.get(userId, agentId, type);
    if (!rec) return STATES.NOT_DETERMINED;
    return rec.read || rec.write ? STATES.AUTHORIZED : STATES.DENIED;
  }

  list(userId, agentId) {
    const bucket = this.data[userId]?.[agentId] || {};
    return Object.entries(bucket)
      .filter(([, rec]) => !rec.expiresAt || Date.parse(rec.expiresAt) > Date.now())
      .map(([type, rec]) => ({ type, ...rec }));
  }

  /** 某用户下所有 Agent 的授权，按 agentId 分组 */
  listAll(userId) {
    const all = this.data[userId] || {};
    return Object.entries(all).map(([agentId, types]) => ({
      agentId,
      grants: Object.entries(types)
        .filter(([, rec]) => !rec.expiresAt || Date.parse(rec.expiresAt) > Date.now())
        .map(([type, rec]) => ({ type, ...rec })),
    }));
  }

  set(userId, agentId, type, { read, write, expiresInSeconds, expiresAt }) {
    const bucket = this.data[userId]?.[agentId] || {};
    const prev = bucket[type];
    const now = new Date(Math.max(Date.now(), (Date.parse(prev?.updatedAt) || 0) + 1)).toISOString();
    const rec = {
      read: !!read,
      write: !!write,
      grantedAt: prev?.grantedAt || now,
      updatedAt: now,
      expiresAt:
        expiresInSeconds > 0
          ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
          : expiresAt ?? null,
    };
    this.#saveAgent(userId, agentId, { ...bucket, [type]: rec });
    return { type, ...rec };
  }

  remove(userId, agentId, type) {
    const bucket = this.data[userId]?.[agentId];
    if (!bucket || !bucket[type]) return false;
    const remaining = { ...bucket };
    delete remaining[type];
    this.#saveAgent(userId, agentId, remaining);
    return true;
  }

  /** 全量清空某 Agent 的授权（用于解绑 Agent） */
  removeAgent(userId, agentId) {
    if (!this.data[userId]?.[agentId]) return false;
    this.#saveAgent(userId, agentId, null);
    return true;
  }
}

/** 追加写审计日志（JSONL），失败不影响主流程 */
class AuditLog {
  constructor(file) {
    this.file = file;
  }

  append(entry) {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(
        this.file,
        JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n',
        { mode: 0o600 }
      );
    } catch (e) {
      console.error('memorykit audit failed:', e.message);
    }
  }

  tail(limit = 50, filter = {}) {
    try {
      const lines = fs
        .readFileSync(this.file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean);
      const entries = lines
        .map((l) => JSON.parse(l))
        .filter((e) => {
          if (filter.userId && e.userId !== filter.userId) return false;
          if (filter.agentId && e.agentId !== filter.agentId) return false;
          if (filter.type && e.type !== filter.type) return false;
          if (filter.action && e.action !== filter.action) return false;
          if (filter.result && e.result !== filter.result) return false;
          return true;
        });
      return entries.slice(-limit);
    } catch {
      return [];
    }
  }
}

function createMemoryKit(options = {}) {
  const store = options.store || createStore();
  const grants = new GrantStore(
    options.grantsFile || path.join(config.dataDir, 'memorykit-grants.json')
  );
  const auditLog = new AuditLog(
    options.auditFile || path.join(config.dataDir, 'memorykit-audit.jsonl')
  );

  function requireRead(userId, agentId, type, action = 'read') {
    assertType(type);
    const rec = grants.get(userId, agentId, type);
    if (!rec || !rec.read) {
      auditLog.append({ userId, agentId, action, type, result: 'DENIED' });
      throw httpError(
        403,
        'MK_READ_NOT_AUTHORIZED',
        `Agent ${agentId} 未被授权读取 ${type}`
      );
    }
  }

  function requireWrite(userId, agentId, type) {
    assertType(type);
    const rec = grants.get(userId, agentId, type);
    if (!rec || !rec.write) {
      auditLog.append({
        userId,
        agentId,
        action: 'write',
        type,
        result: 'DENIED',
      });
      throw httpError(
        403,
        'MK_WRITE_NOT_AUTHORIZED',
        `Agent ${agentId} 未被授权写入 ${type}`
      );
    }
  }

  function normalizeTags(tags) {
    if (tags == null) return [];
    if (!Array.isArray(tags)) {
      throw httpError(400, 'MK_INVALID_TAGS', 'tags 必须是字符串数组');
    }
    const out = tags
      .filter((t) => typeof t === 'string')
      .map((t) => t.trim())
      .filter(Boolean);
    if (out.length > MAX_TAGS) {
      throw httpError(400, 'MK_INVALID_TAGS', `tags 最多 ${MAX_TAGS} 个`);
    }
    for (const t of out) {
      if (t.length > MAX_TAG_LEN) {
        throw httpError(400, 'MK_INVALID_TAGS', `单个 tag 最长 ${MAX_TAG_LEN} 字符`);
      }
    }
    return out;
  }

  /** Agent 写入一条记忆（必须持有该类型的 write 授权） */
  async function write({ userId, agentId, type, content, tags, metadata, annotations }) {
    requireWrite(userId, agentId, type);
    if (typeof content !== 'string' || !content.trim()) {
      throw httpError(400, 'MK_EMPTY_CONTENT', 'content 不能为空');
    }
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_CONTENT_BYTES) {
      throw httpError(413, 'MK_TOO_LARGE', 'content 超过 64KB 限制');
    }

    const memoryId = 'mem_' + crypto.randomBytes(12).toString('hex');
    const record = encryptMemory({
      userId,
      spaceId: USER_SPACE,
      memoryId,
      plaintext: memorySchema.encodeRecord(content, annotations),
    });
    record.meta = {
      schema: memorySchema.VERSION,
      type,
      sensitivity: TYPE_INDEX.get(type)?.sensitivity || 'medium',
      agentId,
      bytes,
      tags: normalizeTags(tags),
      metadata: sanitizeMetadata(metadata),
      createdAt: new Date().toISOString(),
    };

    await store.put(objectKey(userId, memoryId), JSON.stringify(record));
    auditLog.append({ userId, agentId, action: 'write', type, memoryId, result: 'OK' });
    return {
      id: memoryId,
      type,
      createdAt: record.meta.createdAt,
      tags: record.meta.tags,
      schema: memorySchema.VERSION,
    };
  }

  function sanitizeMetadata(metadata) {
    if (metadata == null) return {};
    if (typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw httpError(400, 'MK_INVALID_METADATA', 'metadata 必须是对象');
    }
    const text = JSON.stringify(metadata);
    if (Buffer.byteLength(text, 'utf8') > 4096) {
      throw httpError(400, 'MK_INVALID_METADATA', 'metadata 不能超过 4KB');
    }
    return metadata;
  }

  /** 读取一条记忆（必须持有该类型的 read 授权） */
  async function read({ userId, agentId, memoryId }) {
    if (!/^mem_[a-f0-9]{24}$/.test(memoryId)) {
      throw httpError(400, 'MK_INVALID_ID', 'memoryId 格式错误');
    }
    let record;
    try {
      record = JSON.parse(await store.get(objectKey(userId, memoryId)));
    } catch {
      throw httpError(404, 'MK_NOT_FOUND', '记忆不存在');
    }
    const type = record.meta?.type;
    assertType(type);
    requireRead(userId, agentId, type);

    const plaintext = decryptMemory({
      userId,
      spaceId: USER_SPACE,
      memoryId,
      record,
    });
    const { content, annotations } = memorySchema.decodeRecord(plaintext, record.meta?.schema);
    auditLog.append({
      userId,
      agentId,
      action: 'read',
      type,
      memoryId,
      result: 'OK',
    });
    return {
      id: memoryId,
      type,
      content,
      schema: record.meta?.schema || 'memorykit/v1',
      ...(annotations && { annotations }),
      tags: record.meta?.tags || [],
      metadata: record.meta?.metadata || {},
      createdAt: record.meta?.createdAt,
      agentId: record.meta?.agentId,
      sensitivity: record.meta?.sensitivity,
    };
  }

  /**
   * 列出 Agent 可见的记忆（仅返回已授权类型的元数据，不含明文）。
   * type 可选：指定类型时若未授权直接拒绝，避免用查询试探。
   */
  async function list({ userId, agentId, type, limit = 100 }) {
    if (type) {
      requireRead(userId, agentId, type, 'list');
    }
    const keys = await store.list(objectPrefix(userId));
    const items = [];
    for (const key of keys) {
      const memoryId = key.split('/').pop().replace(/\.json$/, '');
      try {
        const record = JSON.parse(await store.get(key));
        const meta = record.meta || {};
        if (!meta.type || !TYPE_INDEX.has(meta.type)) continue;
        if (type && meta.type !== type) continue;
        const grant = grants.get(userId, agentId, meta.type);
        if (!grant || !grant.read) continue; // 未授权类型在列表中不可见
        items.push({
          id: memoryId,
          type: meta.type,
          tags: meta.tags || [],
          createdAt: meta.createdAt,
          agentId: meta.agentId,
          sensitivity: meta.sensitivity,
        });
      } catch {
        // 跳过损坏对象
      }
    }
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return items.slice(0, limit);
  }

  /** 删除：需要该类型的 write 授权（与写入同权） */
  async function remove({ userId, agentId, memoryId }) {
    if (!/^mem_[a-f0-9]{24}$/.test(memoryId)) {
      throw httpError(400, 'MK_INVALID_ID', 'memoryId 格式错误');
    }
    let record;
    try {
      record = JSON.parse(await store.get(objectKey(userId, memoryId)));
    } catch {
      throw httpError(404, 'MK_NOT_FOUND', '记忆不存在');
    }
    const type = record.meta?.type;
    requireWrite(userId, agentId, type);
    await store.delete(objectKey(userId, memoryId));
    auditLog.append({
      userId,
      agentId,
      action: 'delete',
      type,
      memoryId,
      result: 'OK',
    });
    return { id: memoryId, deleted: true };
  }

  /* ---------------- 授权（仅 owner 会话可调用） ---------------- */

  function setGrant({ userId, agentId, type, read, write, expiresInSeconds, expiresAt }) {
    assertType(type);
    if (typeof agentId !== 'string' || !agentId) {
      throw httpError(400, 'MK_INVALID_AGENT', '缺少 agent_id');
    }
    if (typeof read !== 'boolean' && typeof write !== 'boolean') {
      throw httpError(400, 'MK_INVALID_GRANT', 'read / write 至少给一个布尔值');
    }
    const rec = grants.set(userId, agentId, type, {
      read: read === true,
      write: write === true,
      expiresInSeconds: Number(expiresInSeconds) || 0,
      expiresAt,
    });
    auditLog.append({
      userId,
      agentId,
      actor: 'owner',
      action: 'grant',
      type,
      read: rec.read,
      write: rec.write,
      expiresAt: rec.expiresAt,
      result: 'OK',
    });
    return rec;
  }

  // Edit a single permission without resetting its sibling or extending a temporary grant.
  function updatePermission({ userId, agentId, type, operation, enabled, ifUpdatedAt }) {
    assertType(type);
    if (!['read', 'write'].includes(operation) || typeof enabled !== 'boolean') {
      throw httpError(400, 'MK_INVALID_GRANT', '请选择读取或写入权限');
    }
    const current = grants.get(userId, agentId, type);
    if (ifUpdatedAt !== undefined && (current?.updatedAt ?? null) !== ifUpdatedAt) {
      throw httpError(409, 'MK_GRANT_CHANGED', '授权已变更，请核对最新状态后重试');
    }
    return setGrant({ userId, agentId, type, read: !!current?.read, write: !!current?.write,
      expiresAt: current?.expiresAt, [operation]: enabled });
  }

  function revokeGrant({ userId, agentId, type }) {
    assertType(type);
    const removed = grants.remove(userId, agentId, type);
    auditLog.append({
      userId,
      agentId,
      actor: 'owner',
      action: 'revoke',
      type,
      result: removed ? 'OK' : 'NOOP',
    });
    return { type, revoked: removed, status: STATES.NOT_DETERMINED };
  }

  /** 解绑一个 Agent：撤销它在当前用户下的所有类型授权 */
  function revokeAgent({ userId, agentId }) {
    if (typeof agentId !== 'string' || !agentId) {
      throw httpError(400, 'MK_INVALID_AGENT', '缺少 agentId');
    }
    const removed = grants.removeAgent(userId, agentId);
    auditLog.append({
      userId,
      agentId,
      actor: 'owner',
      action: 'revoke_agent',
      result: removed ? 'OK' : 'NOOP',
    });
    return { agentId, revoked: removed, status: STATES.NOT_DETERMINED };
  }

  function listGrants({ userId, agentId }) {
    if (agentId) {
      return grants.list(userId, agentId).map((g) => ({
        ...g,
        status: g.read || g.write ? STATES.AUTHORIZED : STATES.DENIED,
      }));
    }
    return grants.listAll(userId).map((entry) => ({
      agentId: entry.agentId,
      grants: entry.grants.map((g) => ({
        ...g,
        status: g.read || g.write ? STATES.AUTHORIZED : STATES.DENIED,
      })),
    }));
  }

  /** Agent 自查：每个类型的三态 */
  function status({ userId, agentId }) {
    return TYPE_CATALOG.map((t) => {
      const rec = grants.get(userId, agentId, t.id);
      return {
        type: t.id,
        name: t.name,
        read: !!(rec && rec.read),
        write: !!(rec && rec.write),
        status: rec ? (rec.read || rec.write ? STATES.AUTHORIZED : STATES.DENIED) : STATES.NOT_DETERMINED,
      };
    });
  }

  function audit(opts = {}) {
    if (typeof opts === 'number') opts = { limit: opts };
    return auditLog.tail(Number(opts.limit) || 50, {
      userId: opts.userId,
      agentId: opts.agentId,
      type: opts.type,
      action: opts.action,
      result: opts.result,
    });
  }

  return {
    write,
    read,
    list,
    remove,
    setGrant,
    updatePermission,
    revokeGrant,
    revokeAgent,
    listGrants,
    status,
    audit,
    typeCatalog: () => TYPE_CATALOG,
    TYPE_CATALOG,
    STATES,
  };
}

module.exports = {
  createMemoryKit,
  TYPE_CATALOG,
  TYPE_INDEX,
  STATES,
  USER_SPACE,
};
