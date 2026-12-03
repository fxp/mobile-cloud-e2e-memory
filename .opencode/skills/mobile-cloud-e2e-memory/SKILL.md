---
name: Mobile Cloud E2E Memory
description: Build and verify an end-to-end encrypted agent Memory system on China Mobile Cloud (移动云) or a similar cloud — phone-number login, per-agent isolation, AES-256-GCM envelope encryption, key release after login, storage adapters, and acceptance tests. Use when designing user memory for AI agents, implementing encryption-at-rest with access-controlled key release, or debugging 移动云 ECS / 号码认证 / EOS / KMS / MySQL integration.
metadata:
  version: "1.0"
  date: "2026-12-03"
---

# Mobile Cloud E2E Memory

> **Scope:** this skill covers the **v1 minimal path**: phone login + server-side
> envelope encryption + login-gated key release. The repo also contains a **v2**
> device-held travel vault and a MemoryKit typed-authorization model; see
> `docs/TRAVEL-VAULT.md`, `docs/MOBILE-CLOUD-V2.md`, and `docs/MEMORYKIT.md`.
> For captured proof and screenshots, see `docs/MINIMAL-PATH-PROOF.md`.

Build a minimal but testable "agent memory" system:

```
phone login -> agent-bound session -> encrypted memory write
-> key release after login -> agent-side decrypt -> logout revokes
```

This skill is based on a real build on 移动云 ECS (Ubuntu 22.04, 2C2G),
verified with 49 automated checks. The case study and full diagrams are in
`references/`.

---

## 0. Decide the trust model first

This is the most important design decision. Do not call it "E2EE" until you
know where the key lives.

| Model | Key location | Can the server decrypt? | Use when |
|---|---|---|---|
| Strict E2EE | user device (Secure Enclave / passkey / local key) | No | server must be zero-knowledge; client does crypto |
| Envelope + key release (this skill) | KMS or local master key | Yes, during an authorized session | server-side agents must process memory |
| TEE / confidential computing | enclave | No (outside enclave) | server-side agents + strong isolation |

Rules:

- If the Agent/Memory service can decrypt, it is **not strict E2EE**. Say
  "server-side envelope encryption + access-controlled key release".
- Strict E2EE means the key never leaves the user's device; then the server
  cannot read memory, and server-side agents need user-present decryption or TEE.
- "Only after login can decrypt" controls the **key release moment**, not what
  happens after plaintext/key is returned. Add short TTLs, no caching, no disk.

---

## 1. Choose the cloud product path

Check account type before designing storage.

| Account | EOS | MySQL | KMS | Practical path |
|---|---|---|---|---|
| Enterprise / offline contract | Usually available | Usually available | Orderable | EOS + KMS, cheapest |
| Personal / "互联网客户" | Often blocked | Often blocked (`互联网客户暂不支持该功能`) | Not ordered | ECS + local encrypted disk |

移动云-specific constraints observed:

- EOS: suspended for internet individual users; account AK is **not** EOS AK.
- MySQL: self-service order rejected for internet customers; console BFF API is
  not a public order API.
- KMS: `Authority:CustomerNoOrder` until ordered.
- ECS: order requires available balance ≥ ¥300 (at time of writing).
- ECS one-click defaults to an expensive 2C4G annual plan; switch to
  pay-as-you-go + 2C2G manually.
- Phone auth (`号码认证`) requires app registration + business approval.
  For a POC, use dev OTP and keep the real adapter behind env vars.

If the account is personal, do not burn time on EOS/MySQL ordering. Use ECS +
local encrypted storage and keep the adapters for later.

---

## 2. Provision ECS

Recommended minimal setup:

- Image: **Ubuntu 22.04** (avoid images where sshd does not start).
- Spec: 2 vCPU / 2 GB / 40 GB.
- Billing: pay-as-you-go for a POC.
- Public IP: 1 Mbps EIP is enough.
- SSH: import an **RSA 2048** public key (some consoles reject ed25519 with
  "must start with ssh-rsa").
- Security group: allow `ingress TCP 22` from your own IP. For a temporary POC,
  `0.0.0.0/0` works but must be narrowed before production.

Verify:

```bash
nc -vz -w 8 <public-ip> 22
ssh -i ~/.ssh/<key> -o StrictHostKeyChecking=no root@<public-ip> "echo OK"
```

If TCP connects but SSH fails with
`kex_exchange_identification: Connection closed by remote host`, check the
**security group first**. The default group may only allow the same security
group, not the public internet. Then check `sshd`.

---

## 3. Install runtime and deploy

```bash
# on the ECS
apt-get update -y
apt-get install -y curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs

mkdir -p /opt/agent-memory
# copy project to /opt/agent-memory
cd /opt/agent-memory
npm install --omit=dev
```

`.env` for the minimal local-storage path:

```bash
STORE=local
AUTH_MODE=dev
DEV_OTP=123456
PORT=8787
DATA_DIR=./data
```

systemd:

```ini
[Unit]
Description=Agent Memory
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/agent-memory
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
EnvironmentFile=/opt/agent-memory/.env
User=root

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable --now agent-memory
systemctl is-active agent-memory
curl -s http://127.0.0.1:8787/health
```

Do not expose 8787 publicly for a POC. Use an SSH tunnel:

```bash
ssh -f -N -L 8787:127.0.0.1:8787 -i ~/.ssh/<key> root@<public-ip>
curl -s http://127.0.0.1:8787/health
```

---

## 4. Authentication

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

## 5. Key hierarchy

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

## 6. Memory API and Key Service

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

## 7. Storage adapters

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

---

## 8. Acceptance tests

Aim for four suites:

```bash
npm run demo                  # 12 checks: login, isolation, shared, logout, no plaintext
npm run demo:remote           # 18 checks: full HTTP flow, cross-agent 403, tamper, re-login
npm run demo:agent-decrypt    # 13 checks: SpaceKey release, ItemKey derive, local decrypt, 403/401
npm run demo:mobilecloud      # 6 checks: phone_token adapter with a mock upstream
```

Expected: 12 + 18 + 13 + 6 = **49 checks**.

Also verify:

```bash
# at rest: no plaintext
grep -R "<unique-secret>" /opt/agent-memory/data && echo FOUND || echo NO_PLAINTEXT

# persistence: restart and read old memory
systemctl restart agent-memory
# login again, GET /v1/memory/<id>?space=private:agent-a
```

A ciphertext record should look like:

```json
{"v":1,"alg":"A256GCM","aad":{"u":"...","s":"private:agent-a","m":"mem_...","v":1},
 "iv":"...","tag":"...","data":"...","meta":{"agentId":"agent-a","bytes":29}}
```

---

## 9. Production hardening (not in the POC)

- Move `master.key` to KMS; never ship it with the app.
- Replace custom tokens with a standard OIDC provider; add refresh rotation and
  DPoP/mTLS sender constraint.
- Put sessions in Redis/DB, not process memory.
- TLS/WAF in front of the API; no public 8787.
- Audit login, key grant, read/write, revoke; add rate limiting and anomaly
  detection.
- Key rotation, ciphertext versioning, backup/restore drills, multi-AZ.
- For stricter E2EE: user-device key or TEE; otherwise document the trust
  boundary honestly.
- Narrow security groups; rotate any leaked AK/SK.

---

## 10. Anti-patterns

- Calling server-decryptable storage "E2EE".
- Returning UMK or long-lived keys to Agents.
- Using SpaceKey directly to decrypt item ciphertext.
- Forgetting `v:1` in AAD.
- Logging memory content or tokens.
- Using `0.0.0.0/0` SSH in production.
- Relying on the default security group for public SSH.
- Assuming EOS AK equals the cloud account AK.
- Guessing MySQL order params against a console BFF endpoint.

---

## References

- `references/architecture.md` — architecture diagram, sequence diagram,
  completed/pending matrix.
- `references/pitfalls.md` — full pitfall log (API signing, EOS, MySQL, ECS,
  security group, SSH, VNC, Docker, AAD/ItemKey).
- `references/deployment.md` — ECS deploy, systemd, SSH tunnel, update.
- `references/acceptance.md` — 49-check acceptance details and evidence.
- `references/case-study.md` — the real 移动云 experiment timeline and results.
- `references/gap-analysis.md` — what is still missing vs. a production-grade
  E2EE memory system (real phone auth, EOS/KMS, strict E2EE, OIDC, audit, TLS).
- Repo docs: `docs/MINIMAL-PATH-PROOF.md` (screenshots + captured output),
  `docs/TRAVEL-VAULT.md` (v2 device-held vault),
  `docs/MEMORYKIT.md` (typed memory authorization).