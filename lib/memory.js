/**
 * Memory 服务：访问控制 + 信封加密 + 存储适配。
 * Agent 只能访问自己注册的空间；私有空间按 Agent 隔离，共享空间需显式授权。
 */
const crypto = require('crypto');
const { encryptMemory, decryptMemory } = require('./crypto');
const { agents } = require('./auth');
const { createStore } = require('./store');

const store = createStore();
const MAX_CONTENT_BYTES = 64 * 1024;

function b64url(s) {
  return Buffer.from(s, 'utf8').toString('base64url');
}

function assertSpace(space) {
  if (typeof space !== 'string' || !/^(private|shared):[a-zA-Z0-9._-]{1,64}$/.test(space)) {
    const e = new Error('space 格式不合法');
    e.status = 400;
    throw e;
  }
}

function assertAccess(agentId, space) {
  const agent = agents[agentId];
  if (!agent) {
    const e = new Error('未注册的 Agent');
    e.status = 403;
    throw e;
  }
  if (!agent.spaces.includes(space)) {
    const e = new Error(`Agent ${agentId} 无权访问 ${space}`);
    e.status = 403;
    throw e;
  }
  if (space.startsWith('private:') && space !== `private:${agentId}`) {
    const e = new Error('私有空间只能由所属 Agent 访问');
    e.status = 403;
    throw e;
  }
}

function objectKey(userId, space, memoryId) {
  return `u/${b64url(userId)}/s/${b64url(space)}/${memoryId}.json`;
}

function objectPrefix(userId, space) {
  return `u/${b64url(userId)}/s/${b64url(space)}/`;
}

async function createMemory({ userId, agentId, space, content, tags = [] }) {
  assertSpace(space);
  assertAccess(agentId, space);
  if (typeof content !== 'string' || !content.trim()) {
    const e = new Error('content 不能为空');
    e.status = 400;
    throw e;
  }
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_CONTENT_BYTES) {
    const e = new Error('content 超过 64KB 限制');
    e.status = 413;
    throw e;
  }

  const memoryId = 'mem_' + crypto.randomBytes(12).toString('hex');
  const record = encryptMemory({ userId, spaceId: space, memoryId, plaintext: content });
  record.meta = {
    createdAt: new Date().toISOString(),
    agentId,
    bytes,
    tags: Array.isArray(tags) ? tags.slice(0, 20) : [],
  };

  await store.put(objectKey(userId, space, memoryId), JSON.stringify(record));
  return { id: memoryId, space, createdAt: record.meta.createdAt };
}

async function readMemory({ userId, agentId, space, memoryId }) {
  assertSpace(space);
  assertAccess(agentId, space);
  if (!/^mem_[a-f0-9]{24}$/.test(memoryId)) {
    const e = new Error('memoryId 格式错误');
    e.status = 400;
    throw e;
  }

  const raw = await store.get(objectKey(userId, space, memoryId));
  const record = JSON.parse(raw);
  const content = decryptMemory({ userId, spaceId: space, memoryId, record });

  return {
    id: memoryId,
    space,
    content,
    createdAt: record.meta?.createdAt,
    agentId: record.meta?.agentId,
    tags: record.meta?.tags || [],
  };
}

async function listMemories({ userId, agentId, space }) {
  assertSpace(space);
  assertAccess(agentId, space);

  const keys = await store.list(objectPrefix(userId, space));
  const items = [];
  for (const key of keys) {
    const id = key.split('/').pop().replace(/\.json$/, '');
    try {
      const record = JSON.parse(await store.get(key));
      items.push({
        id,
        space,
        createdAt: record.meta?.createdAt,
        agentId: record.meta?.agentId,
        bytes: record.meta?.bytes,
        tags: record.meta?.tags || [],
      });
    } catch {
      // 跳过损坏对象，避免单个坏数据影响列表
    }
  }
  return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

async function deleteMemory({ userId, agentId, space, memoryId }) {
  assertSpace(space);
  assertAccess(agentId, space);
  await store.delete(objectKey(userId, space, memoryId));
  return { id: memoryId, deleted: true };
}

/**
 * 只返回密文记录，不解密。用于 Agent 侧解密路径。
 */
async function getMemoryRecord({ userId, agentId, space, memoryId }) {
  assertSpace(space);
  assertAccess(agentId, space);
  if (!/^mem_[a-f0-9]{24}$/.test(memoryId)) {
    const e = new Error('memoryId 格式错误');
    e.status = 400;
    throw e;
  }
  const raw = await store.get(objectKey(userId, space, memoryId));
  return JSON.parse(raw);
}

module.exports = {
  createMemory,
  readMemory,
  listMemories,
  deleteMemory,
  getMemoryRecord,
  assertSpace,
  assertAccess,
  store,
};