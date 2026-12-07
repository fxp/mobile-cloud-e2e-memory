---
name: mobile-cloud-e2e-memory
description: Implement and validate the v1 agent memory API, including phone login, shared spaces, envelope encryption and login-gated key release.
---

# Mobile Cloud E2E Memory

Use the v1 API when testing phone authentication and space keys. For per-category read and write permissions, follow the [MemoryKit protocol](../../../docs/MEMORYKIT.md). For a device-held key, use the [travel Vault](../../../docs/TRAVEL-VAULT.md).

Start v1 locally with `npm run init` and `npm start`. The fixed development code is intended for synthetic data on loopback. See the [v1 API](../../../docs/V1.md) and [architecture](../../../docs/ARCHITECTURE.md).

## Authentication

Implement a single auth entrypoint, not one per Agent:

```text
POST /v1/auth/login { agent_id, phone, code }        # dev
POST /v1/auth/login { agent_id, phone_token }       # 号码认证 adapter
-> { token, userId, agentId, expiresIn }
```

Token payload:

```json
{"sub":"u_...","agent":"agent-a","sid":"...","scope":"memory:rw","iat":0,"exp":0}
```

- `sub`: user ID derived from phone hash; never store plaintext phone.
- `agent`: bind the token to one Agent.
- `sid`: session ID; logout revokes it server-side.
- `scope`: e.g. `memory:rw`.
- Short TTL (15 min for a POC).

号码认证 adapter:

```text
PHONE_AUTH_MODE=mobilecloud
PHONE_AUTH_URL=https://your-get-mobile-service
PHONE_AUTH_APPID=...
PHONE_AUTH_APPKEY=...
```

Server posts `{token}` to `PHONE_AUTH_URL` and expects `{phone}`. Real 移动云
号码认证 requires app registration (package/signature/BundleID or H5 domain)
and business approval; the adapter lets you swap in the real endpoint later.

Agent registry (`agents.json`):

```json
{
  "agent-a": {"id":"agent-a","scopes":["memory:rw"],"spaces":["private:agent-a","shared:demo"]},
  "agent-b": {"id":"agent-b","scopes":["memory:rw"],"spaces":["private:agent-b","shared:demo"]}
}
```

Private spaces are per-Agent; shared spaces need explicit membership.

---

## Key hierarchy

Use envelope encryption with a per-user root and per-space key:

```
MK (KMS or local master.key, 32 bytes)
 └─ UMK      = HKDF(MK, "umk:" + userId)
     └─ SpaceKey = HKDF(UMK, "space:" + spaceId)
         └─ ItemKey  = HKDF(SpaceKey, "item:" + memoryId)
             └─ AES-256-GCM(plaintext, AAD={u,s,m,v:1})
```

Rules:

- `private:<agentId>` gives each Agent a different SpaceKey.
- `shared:<name>` is shared only after explicit authorization.
- Store `{v, alg, aad, iv, tag, data, meta}`; never store plaintext.
- AAD must bind `user_id + space_id + memory_id + v`; otherwise ciphertext can
  be swapped between users/spaces.
- Never return UMK to an Agent. Return only SpaceKey, and only after auth +
  access checks.
- Agent derives ItemKey locally; do not decrypt item ciphertext directly with
  SpaceKey (that fails authentication).

Minimal crypto:

```js
const itemKey = Buffer.from(crypto.hkdfSync(
  'sha256', spaceKey,
  Buffer.from(`item:${memoryId}`),
  Buffer.from('agent-memory/item/v1'),
  32
));
const aad = Buffer.from(JSON.stringify({u:userId,s:spaceId,m:memoryId,v:1}));
const cipher = crypto.createCipheriv('aes-256-gcm', itemKey, iv);
cipher.setAAD(aad);
const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
const tag = cipher.getAuthTag();
```

---

## Memory API and Key Service

Suggested endpoints:

| Method | Path | Purpose |
|---|---|---|
| POST | `/v1/auth/login` | phone / phone_token login |
| POST | `/v1/auth/logout` | revoke session |
| GET | `/v1/whoami` | current user/agent |
| POST | `/v1/memory` | write encrypted memory |
| GET | `/v1/memory?space=` | list metadata (no plaintext) |
| GET | `/v1/memory/:id?space=` | server-side decrypt read |
| DELETE | `/v1/memory/:id?space=` | delete |
| POST | `/v1/keys/space` | release SpaceKey after login |
| GET | `/v1/memory/:id/ciphertext?space=` | fetch ciphertext for agent-side decrypt |
| GET | `/health` | health |

Key Service must:

1. Verify token signature and expiry.
2. Verify session is not revoked.
3. Verify `token.agent` is allowed in the requested space.
4. Only then return `{ spaceKey, keyVersion, expiresIn }`.

Do not let an Agent request another Agent's private space; return 403.

---

## Storage adapters

Start with local disk for a POC, keep the interface swappable:

```text
put(key, body) / get(key) / delete(key) / list(prefix)
```

- Local: `/data/objects/u/<uid>/s/<space>/<memoryId>.json`.
- EOS: S3-compatible SigV4; **EOS AK is separate from account AK**.
- MySQL: table `memory_objects(k VARCHAR(512) PRIMARY KEY, body LONGTEXT)`;
  `mysql2` with `allowPublicKeyRetrieval` for local MySQL 8 or TLS in prod.

Pick based on account capabilities; do not block the POC on EOS/MySQL if the
account is personal.

## Validation

Run `npm run check` and `npm run test:local` on Node.js 24. Run the HTTP suites against a dedicated local v1 service as described in the [contribution guide](../../../CONTRIBUTING.md). Use the [security policy](../../../SECURITY.md) when describing which component can decrypt.
