# Cloud adapters

This directory contains the provider-specific boundaries used by the existing MemoryKit implementations. The record schema, consent decisions, and envelope rules remain in `lib/`.

| Adapter | Used by | Responsibility |
| --- | --- | --- |
| `storage/eos.js` | Legacy v1/OAS object store | China Mobile Cloud EOS S3 SigV4 requests and bucket operations. |
| `storage/eos-signing.js` | EOS store and diagnostic CLI | Shared SigV4 signing helper. |
| `storage/mysql.js` | Legacy v1/OAS object store | MySQL object table access. |
| `auth/mobilecloud-phone.js` | Legacy v1 number login | China Mobile Cloud phone-token exchange. |
| `model/bigmodel.mjs` | Standalone Node Agents | BigModel chat-completions request and response mapping. |
| `vault/cloudflare.mjs` | Cloudflare Worker | Durable Object SQLite bridge and transaction. |
| `vault/node-sqlite.js` | Standalone Node Vault on ECS | Persistent SQLite bridge and owner identity. |
| `transport/loopback-vault.mjs` | Standalone Node Agents | Loopback HTTP binding with the same `fetch` shape as a Worker Service Binding. |
| `transport/agent-vault.mjs` | Cloudflare and standalone Agents | Service Binding versus external HTTPS Vault transport. |

`lib/store.js` is the backward-compatible factory and re-exports the store classes. Platform entry points in `deploy/` handle secrets, HTTP and lifecycle; they import adapters rather than implementing storage contracts inline. This refactor does not add untested AWS, Azure, or GCP support. Cloudflare and standalone Vaults share `lib/envelope-vault.js`; legacy EOS/MySQL stores implement the older object-store API.
