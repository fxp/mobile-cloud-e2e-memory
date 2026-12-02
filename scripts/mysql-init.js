/**
 * 初始化 MySQL 表（云数据库 MySQL / 本地 MySQL 均可）。
 * 运行：node scripts/mysql-init.js
 * 依赖：MYSQL_URL 或 MYSQL_HOST/PORT/USER/PASSWORD/DATABASE
 */
const mysql = require('mysql2/promise');
const config = require('../config');

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS memory_objects (
  k VARCHAR(512) NOT NULL,
  body LONGTEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (k)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
`;

async function main() {
  const c = config.mysql;

  if (c.url) {
    const u = new URL(c.url);
    if (c.allowPublicKeyRetrieval) u.searchParams.set('allowPublicKeyRetrieval', 'true');
    const conn = await mysql.createConnection(u.toString());
    await conn.query(TABLE_SQL);
    await conn.end();
    console.log('MySQL 表已就绪（URL 模式）');
    return;
  }

  // 先连到实例，尝试建库；无权限时忽略（云数据库通常已建好库）
  try {
    const admin = await mysql.createConnection({
      host: c.host,
      port: c.port,
      user: c.user,
      password: c.password,
      ...(c.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
      ...(c.allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
    });
    await admin
      .query(
        `CREATE DATABASE IF NOT EXISTS \`${c.database}\` ` +
          'DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin'
      )
      .catch((e) => {
        if (!/ACCESS denied|ER_DBACCESS_DENIED_ERROR/i.test(e.message)) throw e;
      });
    await admin.end();
  } catch (e) {
    // 实例要求直连库时，跳过建库
    if (!/Unknown database|ACCESS denied/i.test(e.message)) throw e;
  }

  const conn = await mysql.createConnection({
    host: c.host,
    port: c.port,
    user: c.user,
    password: c.password,
    database: c.database,
    ...(c.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
    ...(c.allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
  });
  await conn.query(TABLE_SQL);
  await conn.end();
  console.log(`MySQL 表已就绪：${c.host}:${c.port}/${c.database}.memory_objects`);
}

main().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});