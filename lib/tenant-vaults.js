'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { EnvelopeVault } = require('./envelope-vault');

// A separate SQLite file is the tenant boundary. Connections exist only during synchronous work.
function tenantVaults(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const cache = new Map();
  return userId => {
    if (!/^u_[a-f0-9]{20}$/.test(userId)) throw Error('Invalid tenant identifier');
    if (cache.has(userId)) return cache.get(userId);
    let current;
    const file = path.join(directory, userId + '.sqlite');
    const use = fn => {
      if (current) return fn(current);
      const sql = new DatabaseSync(file);
      try { sql.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;'); return fn(sql); }
      finally { sql.close(); }
    };
    const transaction = fn => use(sql => {
      sql.exec('BEGIN IMMEDIATE');
      current = sql;
      try { const value = fn(); sql.exec('COMMIT'); return value; }
      catch (error) { sql.exec('ROLLBACK'); throw error; }
      finally { current = null; }
    });
    const vault = new EnvelopeVault({ userId, env: { PAIRING_HASHES: '{}' }, transaction,
      db: { schema: ddl => use(sql => sql.exec('PRAGMA journal_mode=WAL;' + ddl)),
        rows: (query,...args) => use(sql => sql.prepare(query).all(...args)),
        run: (query,...args) => use(sql => sql.prepare(query).run(...args).changes) } });
    if (cache.size >= 256) cache.delete(cache.keys().next().value);
    cache.set(userId, vault);
    return vault;
  };
}
module.exports = { tenantVaults };
