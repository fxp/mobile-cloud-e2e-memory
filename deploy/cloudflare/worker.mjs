import { DurableObject } from 'cloudflare:workers';
import kit from '../../lib/envelope-vault.js';

export class MemoryVault extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    this.vault = new kit.EnvelopeVault({
      db: {
        schema: ddl => sql.exec(ddl),
        rows: (query, ...args) => sql.exec(query, ...args).toArray(),
        run: (query, ...args) => sql.exec(query, ...args).rowsWritten,
      },
      transaction: fn => ctx.storage.transactionSync(fn), env,
      userId: 'u_' + ctx.id.toString().slice(0, 20),
    });
  }
  fetch(req) { return this.vault.fetch(req); }
}

export default {
  fetch(req, env) {
    return kit.serveKit(req, {
      store: 'durable-object-sqlite',
      api: request => env.VAULT.getByName('paired-owner').fetch(request),
      asset: (file, request) => env.ASSETS.fetch(new Request(new URL('/' + file, request.url), { method: request.method })),
    });
  },
};
