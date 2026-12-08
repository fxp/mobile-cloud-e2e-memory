/** MemoryKit's portable plaintext record contract. The entire record is encrypted. */
const schema = require('../schemas/memorykit-2.schema.json');
const VERSION = schema.properties.schema.const;
const SOURCE_KINDS = schema.properties.annotations.properties.provenance.properties.sourceKind.enum;
const timeFields = ['observedAt', 'validFrom', 'validUntil'];

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: 'MK_INVALID_ANNOTATIONS' });
}
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function keys(value, allowed) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) invalid('记忆标注包含无效字段');
}
function reference(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid('来源引用格式无效');
  return value;
}
function dateTime(value) {
  const match = typeof value === 'string' && /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) invalid('时间必须是带时区的 RFC 3339 日期时间');
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (calendar.getUTCFullYear() !== Number(match[1]) || calendar.getUTCMonth() + 1 !== Number(match[2]) ||
      calendar.getUTCDate() !== Number(match[3])) invalid('时间包含无效日期');
  return value;
}
function normalizeAnnotations(input) {
  const value = input == null ? {} : input;
  keys(value, ['provenance', 'temporal', 'confidence', 'evidence']);
  const provenance = value.provenance ?? { sourceKind: 'agent_entry' };
  keys(provenance, ['sourceKind', 'sourceRef']);
  if (!SOURCE_KINDS.includes(provenance.sourceKind)) invalid('未知来源类型');
  const normalized = { provenance: { sourceKind: provenance.sourceKind } };
  if (provenance.sourceRef !== undefined) normalized.provenance.sourceRef = reference(provenance.sourceRef, 1024);
  if (value.temporal !== undefined) {
    keys(value.temporal, timeFields);
    normalized.temporal = {};
    for (const field of timeFields) if (value.temporal[field] !== undefined) normalized.temporal[field] = dateTime(value.temporal[field]);
    const { validFrom, validUntil } = normalized.temporal;
    if (validFrom && validUntil && Date.parse(validFrom) >= Date.parse(validUntil)) invalid('validUntil 必须晚于 validFrom');
  }
  if (value.confidence !== undefined) {
    if (typeof value.confidence !== 'number' || !Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1)
      invalid('confidence 必须在 0 到 1 之间');
    normalized.confidence = value.confidence;
  }
  if (value.evidence !== undefined) {
    if (!Array.isArray(value.evidence) || value.evidence.length > 8) invalid('evidence 最多 8 条');
    normalized.evidence = value.evidence.map(item => {
      keys(item, ['ref', 'span']);
      const entry = { ref: reference(item.ref, 1024) };
      if (item.span !== undefined) entry.span = reference(item.span, 256);
      return entry;
    });
  }
  if (Buffer.byteLength(JSON.stringify(normalized)) > 4096) invalid('记忆标注不能超过 4KB');
  return normalized;
}
function encodeRecord(content, annotations) {
  return JSON.stringify({ schema: VERSION, content, annotations: normalizeAnnotations(annotations) });
}
function decodeRecord(plaintext, version) {
  if (version === 'memorykit/v1' || !version) return { content: plaintext, annotations: null };
  if (version !== VERSION) throw new Error('不支持的记忆 schema');
  const record = JSON.parse(plaintext);
  if (record.schema !== VERSION || typeof record.content !== 'string' ||
      !object(record.annotations) || !object(record.annotations.provenance)) throw new Error('记忆 schema 损坏');
  return { content: record.content, annotations: normalizeAnnotations(record.annotations) };
}

module.exports = { VERSION, schema, normalizeAnnotations, encodeRecord, decodeRecord };
