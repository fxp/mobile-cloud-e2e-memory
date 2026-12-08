'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { EnvelopeVault } = require('../../lib/envelope-vault');

// A single local SQLite file backs the standalone Vault on an ECS or other Node host.
function openNodeSqliteVault(directory, env) {
  const sql = new DatabaseSync(path.join(directory, 'vault.sqlite'));
  try {
    sql.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    sql.exec('CREATE TABLE IF NOT EXISTS instance (slot INTEGER PRIMARY KEY CHECK(slot=1), owner_id TEXT NOT NULL)');
    sql.prepare('INSERT OR IGNORE INTO instance VALUES(1,?)').run('u_' + randomBytes(10).toString('hex'));
    const vault = new EnvelopeVault({
      env,
      userId: sql.prepare('SELECT owner_id FROM instance WHERE slot=1').get().owner_id,
      db: {
        schema: ddl => sql.exec(ddl),
        rows: (query, ...args) => sql.prepare(query).all(...args),
        run: (query, ...args) => sql.prepare(query).run(...args).changes,
      },
      transaction(fn) {
        sql.exec('BEGIN IMMEDIATE');
        try { const result = fn(); sql.exec('COMMIT'); return result; }
        catch (err) { sql.exec('ROLLBACK'); throw err; }
      },
    });
    return { vault, close: () => sql.close() };
  } catch (error) {
    sql.close();
    throw error;
  }
}

module.exports = { openNodeSqliteVault };
