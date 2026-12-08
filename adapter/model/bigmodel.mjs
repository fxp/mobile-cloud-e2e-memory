const endpoint = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

function providerError(code, reason = '-') {
  return Object.assign(new Error(code), { code, reason });
}

// Provider payload and response shape stay here; callers validate the returned draft.
export async function completeBigModelJson({ key, model, instructions, input, transport = fetch }) {
  let response;
  try {
    response = await transport(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(45000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, stream: false, max_tokens: 1800, temperature: 0.2,
        thinking: { type: 'disabled' }, response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    });
  } catch { throw providerError('MODEL_UNAVAILABLE', 'TRANSPORT'); }
  if (!response.ok) throw providerError('MODEL_UNAVAILABLE', 'HTTP_' + response.status);
  try {
    const json = await response.json();
    if (json.choices?.[0]?.finish_reason !== 'stop') throw Error();
    return JSON.parse(json.choices[0].message.content);
  } catch { throw providerError('MODEL_INVALID_RESPONSE'); }
}
