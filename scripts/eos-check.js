/**
 * 只读校验 EOS AK/SK，不创建任何资源。
 *   EOS_AK=... EOS_SK=... node scripts/eos-check.js [region] [endpoint]
 */
const { EosStore } = require('../lib/store');

async function main() {
  const region = process.argv[2] || process.env.EOS_REGION || 'wuxi1';
  const endpoint =
    process.argv[3] || process.env.EOS_ENDPOINT || 'https://eos-wuxi-1.cmecloud.cn';
  if (!process.env.EOS_AK || !process.env.EOS_SK) {
    throw new Error('缺少 EOS_AK / EOS_SK（EOS 控制台创建，不是账号 AK）');
  }
  const store = new EosStore({
    ak: process.env.EOS_AK,
    sk: process.env.EOS_SK,
    bucket: 'unused-for-list',
    region,
    endpoint,
  });
  const buckets = await store.listBuckets();
  console.log('EOS 认证成功，bucket 列表：');
  console.log(buckets.length ? buckets.join('\n') : '(空)');
}

main().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});