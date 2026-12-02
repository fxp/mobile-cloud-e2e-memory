const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { bearer, matches, json, fail, send, service } = require('./http');

const MODES = ['rail', 'air', 'car'];
const CATEGORY = 'travel.preference';
const ACTION = 'select-on-device';
function validProposals(body) {
  if (body.type !== CATEGORY || Object.keys(body).sort().join(',') !== 'candidates,type') return false;
  const candidates = body.candidates;
  if (!Array.isArray(candidates) || candidates.length !== MODES.length) return false;
  return candidates.every(c => c && Object.keys(c).sort().join(',') === 'label,mode' &&
    MODES.includes(c.mode) && typeof c.label === 'string' && c.label.trim() &&
    Buffer.byteLength(c.label) <= 512) && new Set(candidates.map(c => c.mode)).size === MODES.length;
}

// Only the owner-facing device API can read the private result or change this grant.
function createDelegation({ directory, credential, readCurrent, audit }) {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(credential)) throw Error('云端助手需要独立随机配对凭证');
  const identity = crypto.createHash('sha256').update(credential).digest('hex');
  const file = path.join(directory, 'cloud-agent-grant.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  let enabled = saved?.identity === identity && saved.type === CATEGORY && saved.operation === ACTION && saved.enabled === true;
  function persist(next) {
    const tmp = file + '.' + crypto.randomUUID();
    fs.writeFileSync(tmp, JSON.stringify({ identity, type: CATEGORY, operation: ACTION, enabled: next }),
      { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  // Re-pairing cannot resurrect an earlier credential's grant if it is later restored.
  if (saved && saved.identity !== identity) persist(false);
  let revision = 0;
  let latest = null;
  let latestRequest = 0;
  function status() {
    return { configured: true, identity, enabled, latest };
  }
  function grant(next, expectedIdentity) {
    if (expectedIdentity !== identity) throw fail(409, '配对身份已变更，请刷新');
    if (typeof next !== 'boolean') throw fail(400, '无效授权');
    if (next !== enabled) {
      persist(next);
      enabled = next;
      revision++;
      latest = null;
      audit('device C select ' + (next ? 'grant' : 'revoke'));
    }
    return status();
  }
  let pending = null;
  let running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (pending) {
        const { body, ref, epoch, order } = pending;
        pending = null;
        const allowed = () => enabled && revision === epoch;
        let outcome = 'empty', label = '';
        if (allowed()) {
          try {
            const preference = await readCurrent(allowed);
            if (allowed() && preference) {
              label = body.candidates.find(c => c.mode === preference.mode).label;
              outcome = 'selected';
            }
          } catch { outcome = 'unavailable'; }
          if (allowed() && order === latestRequest) latest = { ref, outcome, label };
        }
        audit('device ' + ref + ' C select ' + (allowed() ? outcome : 'empty'));
      }
    } finally { running = false; }
  }
  // The remote response precedes any lookup. Keep only the latest pending task.
  function gateway() {
    return service(async (req, res) => {
      if (!matches(bearer(req), credential)) throw fail(401, '配对凭证无效');
      if (req.method !== 'POST' || req.url !== '/v2/tasks/travel') throw fail(404, '未知任务接口');
      const body = await json(req);
      if (!validProposals(body)) throw fail(400, '需要出行偏好的铁路、飞机与自驾三个候选');
      const ref = crypto.randomBytes(12).toString('hex');
      pending = { body, ref, epoch: revision, order: ++latestRequest };
      send(res, 202, { receipt: ref });
      if (!running) setImmediate(drain);
    });
  }
  return { status, grant, gateway };
}
module.exports = { createDelegation };
