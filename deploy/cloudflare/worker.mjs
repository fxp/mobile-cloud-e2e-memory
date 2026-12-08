import { DurableObject } from 'cloudflare:workers';
import kit from '../../lib/envelope-vault.js';
import { createCloudflareVault } from '../../adapter/vault/cloudflare.mjs';

export class MemoryVault extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.vault = createCloudflareVault(ctx, env);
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
