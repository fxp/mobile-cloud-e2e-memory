'use strict';

// Contract-specific number verification. The core auth module only consumes the phone.
async function resolveMobileCloudPhone(phoneToken, cfg, fetcher = fetch) {
  if (!phoneToken) {
    throw Object.assign(new Error('缺少号码认证 token'), { status: 401 });
  }
  const res = await fetcher(cfg.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-App-Id': cfg.appId,
      'X-App-Key': cfg.appKey,
    },
    body: JSON.stringify({ token: phoneToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.phone) {
    throw Object.assign(new Error(`号码认证失败: ${data.message || res.status}`), { status: 401 });
  }
  return data.phone;
}

module.exports = { resolveMobileCloudPhone };
