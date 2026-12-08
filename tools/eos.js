#!/usr/bin/env node
/** Read-only EOS diagnostic using the provider signing adapter. */
const { signV4 } = require('../adapter/storage/eos-signing');

async function main() {
  const region = process.argv[2] || 'wuxi1';
  const host = process.argv[3] || 'eos-wuxi-1.cmecloud.cn';
  const headers = signV4({ method: 'GET', host, path: '/', query: '', region });
  const res = await fetch(`https://${host}/`, { headers });
  const text = await res.text();
  console.log('HTTP', res.status);
  console.log(text.slice(0, 2000));
}

main().catch((e) => {
  console.error('ERROR', e.message);
  process.exit(1);
});

module.exports = { signV4 };