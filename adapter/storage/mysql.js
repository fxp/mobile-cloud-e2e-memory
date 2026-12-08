'use strict';

class MysqlStore {
  constructor(cfg) {
    this.cfg = cfg;
    this.pool = null;
  }
  async getPool() {
    if (this.pool) return this.pool;
    let mysql;
    try {
      mysql = require('mysql2/promise');
    } catch {
      throw new Error('STORE=mysql 需要先执行 npm install mysql2');
    }
    const base = {
      waitForConnections: true,
      connectionLimit: 5,
      charset: 'utf8mb4',
      ...(this.cfg.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
      ...(this.cfg.allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
    };
    this.pool = this.cfg.url
      ? mysql.createPool({ uri: this.cfg.url, ...base })
      : mysql.createPool({
          host: this.cfg.host,
          port: this.cfg.port,
          user: this.cfg.user,
          password: this.cfg.password,
          database: this.cfg.database,
          ...base,
        });
    return this.pool;
  }
  async put(key, body) {
    const pool = await this.getPool();
    await pool.execute(
      'INSERT INTO memory_objects (k, body) VALUES (?, ?) ' +
        'ON DUPLICATE KEY UPDATE body = VALUES(body)',
      [key, body]
    );
  }
  async get(key) {
    const pool = await this.getPool();
    const [rows] = await pool.execute(
      'SELECT body FROM memory_objects WHERE k = ? LIMIT 1',
      [key]
    );
    if (!rows.length) {
      const e = new Error(`object not found: ${key}`);
      e.code = 'ENOENT';
      throw e;
    }
    return rows[0].body;
  }
  async delete(key) {
    const pool = await this.getPool();
    await pool.execute('DELETE FROM memory_objects WHERE k = ?', [key]);
  }
  async list(prefix) {
    const pool = await this.getPool();
    const escaped = prefix.replace(/[\\%_]/g, (c) => '\\' + c);
    const [rows] = await pool.execute(
      'SELECT k FROM memory_objects WHERE k LIKE ? ORDER BY k',
      [`${escaped}%`]
    );
    return rows.map((r) => r.k);
  }
  async headBucket() {
    const pool = await this.getPool();
    await pool.query('SELECT 1');
    return true;
  }
  async close() {
    if (this.pool) await this.pool.end();
  }
}

module.exports = { MysqlStore };
