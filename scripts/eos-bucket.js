/**
 * 创建 EOS bucket。
 * 需要 EOS 专用 AK/SK（不是移动云账号 AK/SK）：
 *   EOS_AK=... EOS_SK=... node scripts/eos-bucket.js <bucket> [region] [endpoint]
 */
const { EosStore } = require('../lib/store');

async function main() {
  const bucket = process.argv[2] || process.env.EOS_BUCKET;
  const region = process.argv[3] || process.env.EOS_REGION || 'wuxi1';
  const endpoint =
    process.argv[4] || process.env.EOS_ENDPOINT || 'https://eos-wuxi-1.cmecloud.cn';

  if (!bucket) throw new Error('用法: node scripts/eos-bucket.js <bucket> [region] [endpoint]');
  if (!process.env.EOS_AK || !process.env.EOS_SK) {
    throw new Error('缺少 EOS_AK / EOS_SK（EOS 控制台创建，不是账号 AK）');
  }

  const store = new EosStore({
    ak: process.env.EOS_AK,
    sk: process.env.EOS_SK,
    bucket,
    region,
    endpoint,
  });

  try {
    await store.createBucket();
    console.log('bucket created:', bucket);
  } catch (e) {
    if (/BucketAlreadyExists|BucketAlreadyOwnedByYou|409/.test(e.message)) {
      console.log('bucket already exists:', bucket);
    } else {
      throw e;
    }
  }
  await store.headBucket();
  console.log('bucket ready:', `https://${new URL(endpoint).host}/${bucket}`);
}

main().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});