import kit from '../../lib/envelope-vault.js';

// Cloudflare Durable Object storage is the only provider-specific part of this Vault.
export function createCloudflareVault(ctx, env) {
  const sql = ctx.storage.sql;
  return new kit.EnvelopeVault({
    db: {
      schema: ddl => sql.exec(ddl),
      rows: (query, ...args) => sql.exec(query, ...args).toArray(),
      run: (query, ...args) => sql.exec(query, ...args).rowsWritten,
    },
    transaction: fn => ctx.storage.transactionSync(fn),
    env,
    userId: 'u_' + ctx.id.toString().slice(0, 20),
  });
}
