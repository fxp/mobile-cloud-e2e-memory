'use strict';

// Production has no development-code fallback. Tests inject their sender into SelfService.
function smsSender(config, transport = fetch) {
  if (!config) return null;
  let endpoint;
  try { endpoint = new URL(config.endpoint); } catch { throw Error('Configure a valid SMS HTTPS endpoint'); }
  if (config.provider !== 'cmcc-oneapi' || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !config.appId || !config.appSecret || !config.templateId ||
      typeof config.message !== 'string' || !config.message.includes('{code}') || config.message.length > 300) {
    throw Error('Configure a CMCC HTTPS template-SMS endpoint and application credentials');
  }
  return async ({ phone, code }) => {
    const result = await transport(endpoint.href, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json;charset=UTF-8',
        Authorization: 'Basic ' + Buffer.from(config.appId + ':' + config.appSecret).toString('base64') },
      body: JSON.stringify({ APPID: config.appId, address: ['86' + phone],
        message: config.message.replaceAll('{code}', code), messagetype: 'sms',
        templateId: config.templateId, params: [code] }),
    });
    // Never copy a provider response into logs or user-facing errors.
    if (result.status !== 201) throw Error('SMS_SEND_FAILED');
  };
}

module.exports = { smsSender };
