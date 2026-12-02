// Wire format shared with the relay. The fixed-size payload also hides preference length.
const SIZE = 1024;
function isBase64(value, bytes) {
  if (typeof value !== 'string' || value.length !== Math.ceil(bytes / 3) * 4) return false;
  const raw = Buffer.from(value, 'base64');
  return raw.length === bytes && raw.toString('base64') === value;
}
function validEnvelope(e) {
  return e && Object.keys(e).sort().join(',') === 'data,iv,tag,v' && e.v === 2 &&
    isBase64(e.iv, 12) && isBase64(e.tag, 16) && isBase64(e.data, SIZE);
}
module.exports = { SIZE, validEnvelope };
