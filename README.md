# Mobile Cloud E2E Memory

> 移动云上的 Shared Agent Memory 参考实现。v2 在用户设备授权 Agent、加解密和召回记忆，ECS 保存密文对象。v1 保留手机号登录、共享空间和受控发钥流程。
>
> **v1 Status: reference / POC.** v1 不是严格 E2EE，也不是生产加固版本。部署真实用户数据前请阅读 [SECURITY.md](SECURITY.md)。

## 由 Agent 唤起 MemoryKit 授权

出行助手可通过 Android SDK 唤起 MemoryKit，让用户按记忆类别分别同意读取或写入。云端 Agent 可发送手机申请链接，并用自己的会话查询决定。用户在授权中心撤销后，已有会话的下一次读取也会被拒绝。[双 App 操作手册、SDK 示例与 Pixel 真机证据](docs/AGENT-CONSENT.md)

## Cloudflare 共享记忆服务

移动云可以独立运行同一套 MemoryKit 授权 API、网页和密文存储。部署包采用 Node.js 24、SQLite 持久卷和 HTTPS 入口，每个实例服务一位所有者。北京 ECS 运行独立 Vault 和 Agent A、B，努比亚通过公网逐项授权。见[移动云授权中心](https://memorykit-ecs.xiaopingfeng.com/memorykit/)、[安装手册](deploy/mobilecloud/README.md)和[北京真机验收记录](docs/proof/beijing-ecs-agents-20261207/README.md)。

在[线上授权中心](https://memorykit.xiaopingfeng.com/memorykit/)按类别管理 Agent 读写权限。MemoryKit 存储服务保存密文信封。云端 A 加密写入，云端 B 在获准的新会话中召回、解密。手机撤销后新旧会话都会在下一次访问时被拒绝。[接入、密钥分发、部署与公网验收](docs/CLOUDFLARE.md)

## MemoryKit 用户授权 App

在仓库根目录运行 `npm run memorykit:service`，打开 [本机授权中心](http://127.0.0.1:8794/memorykit/)，用用户名和密码登录。可按 9 类记忆或按助手分别管理读写权限、即时撤销和查看自己的活动记录。Web App 支持手机布局和主屏幕入口。[使用手册、服务镜像与实测截图](docs/MEMORYKIT-APP.md)

Android 版自动连接已部署的云服务，登录后可按类别管理各 Agent 的读写权限，并在七天内恢复登录。[Android 构建、真机使用手册与截图](docs/ANDROID-APP.md)

## 出行偏好 · 本机 Vault（v2）

在 Mac 上运行 `npm run travel`，打开终端给出的私有入口。用户可以授予 A 写入出行偏好、授予 B 读取，并随时撤销。B 在新会话的行程任务中自动召回；设备钥匙串持钥，独立存储服务只接收密文。验收命令为 `npm run test:travel`。[图文使用手册与实测证据](docs/TRAVEL-VAULT.md)

部署到移动云时，在 ECS 上安装专用 systemd 服务，使用云盘保存密文；Mac 通过 SSH 隧道连接。每个实例配对一个用户 Vault。云端 API 为 `PUT/GET /v2/objects/<id>`，由 Vault 使用同步凭证调用。本机链路已验收，v2 的目标 ECS 分机验收按部署文档执行。[移动云 ECS v2 方案与部署步骤](docs/MOBILE-CLOUD-V2.md)

## 云端 Agent 使用出行偏好

云端旅行助手 C 可以提交三个候选方案，用户单独授权后，Vault 在 Mac 上按偏好选择并展示结果。C 只收回执。参考云端进程为 `npm run travel:agent`，专用验收为 `npm run test:cloud-agent`。已在本地 Linux 虚拟机上跑通云端进程和双向 SSH 链路，真实移动云分机验收待执行。[接入方案与协议](docs/CLOUD-AGENT.md) · [移动云全流程测试步骤](docs/MOBILE-CLOUD-AGENT-E2E.md)

## 手机号登录与共享空间（v1）

一个 Node.js 18+、无构建步骤的最小实现：

```
手机号登录（dev OTP / 号码认证适配器）
  -> token 绑定 Agent + 会话
  -> Agent 写 Memory：AES-256-GCM 信封加密
  -> 密文落本地磁盘 / EOS / MySQL
  -> 登录后 Key Service 发放 SpaceKey
  -> Agent 本地派生 ItemKey 解密
  -> 登出：token 与会话立即失效
```

- 单进程即可跑通，默认零第三方依赖（MySQL 模式需要 `mysql2`）
- 本地回归 **110 项**，包括基线 49 项、MemoryKit 26 项、MemoryKit HTTP 17 项、Travel 10 项和云端 Agent 8 项
- 已在移动云 ECS（Ubuntu 22.04 / 2C2G）实际部署验证

---

## Features · v1

- **MemoryKit standard**: HealthKit-style typed memory (`mk.type.*`) with per-type, per-Agent read/write grants. See [docs/MEMORYKIT.md](docs/MEMORYKIT.md).
- **OAS-ready**: runs on 移动云 OAS with VNC/SSH; two-agent end-to-end verified. See [docs/OAS-ARCHITECTURE.md](docs/OAS-ARCHITECTURE.md) and [docs/REPORT-OAS-LATEST.md](docs/REPORT-OAS-LATEST.md).
- **Owner console**: open `/v1/mk/console` to grant/revoke read/write per Agent × type and inspect audit. See [docs/MEMORYKIT-REPORT.md](docs/MEMORYKIT-REPORT.md).
- **Phone login**: dev OTP for local tests; 移动云号码认证 adapter via `PHONE_AUTH_URL`.
- **Agent isolation**: each Agent gets a `private:<agentId>` space; shared spaces require explicit membership.
- **Envelope encryption**: `MK -> UMK -> SpaceKey -> ItemKey`, HKDF-SHA256 + AES-256-GCM.
- **AAD binding**: user + space + memory + version; ciphertext cannot be moved across users/spaces.
- **Login-gated key release**: Key Service returns SpaceKey only after token, session, and space checks.
- **Agent-side decrypt**: Agent derives ItemKey locally; server-side read is optional.
- **Storage adapters**: local disk, S3-compatible EOS (SigV4), MySQL.
- **Honest security model**: documents exactly what is and is not protected.

---

## Architecture · v1

```mermaid
flowchart LR
  A[Agent A] --> AUTH[Auth Service]
  B[Agent B] --> AUTH
  AUTH --> TOKEN[Token + Session]
  A --> KEY[Key Service]
  B --> KEY
  A --> MEM[Memory Service]
  B --> MEM
  KEY -->|SpaceKey after login| A
  KEY -->|SpaceKey after login| B
  MEM --> CRYPTO[AES-256-GCM]
  CRYPTO --> STORE[(Local disk / EOS / MySQL)]
```

完整架构图、时序图、已完成/待接真实矩阵见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

密钥层级：

```
MK (KMS or local master.key)
 └─ UMK      = HKDF(MK, "umk:" + userId)
     └─ SpaceKey = HKDF(UMK, "space:" + spaceId)
         └─ ItemKey  = HKDF(SpaceKey, "item:" + memoryId)
             └─ AES-256-GCM(plaintext, AAD={u,s,m,v:1})
```

---

## Quick start · v1

### Local

```bash
git clone <your-fork-url>
cd mobile-cloud-e2e-memory   # or the directory you cloned into
cp .env.example .env
npm run init
npm start
# http://127.0.0.1:8787
```

In another terminal:

```bash
TOKEN=$(curl -s http://127.0.0.1:8787/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"agent_id":"agent-a","phone":"13800138000","code":"123456"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')

curl -s http://127.0.0.1:8787/v1/memory \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"content":"用户偏好：回答尽量简洁","tags":["preference"]}'

curl -s "http://127.0.0.1:8787/v1/memory?space=private%3Aagent-a" \
  -H "Authorization: Bearer $TOKEN"
```

### Docker

```bash
cp .env.example .env
docker compose up --build
# data is persisted in ./data
```

### OAS（移动智能体运行时）

镜像基于公共镜像 `oas-common` 构建，可获得平台的 VNC / SSH 终端 / 文件管理；服务端口固定 `8080`，数据落 `/mnt/data`，启动由 `/etc/oas/services/agent-memory/run` 接管（不写 CMD/ENTRYPOINT）。构建、环境变量、验收命令与限制见 [deploy/oas/README.md](deploy/oas/README.md)。

### Tests

```bash
npm run check                 # syntax check
npm test                      # local E2E, 12 checks
npm run test:mobilecloud      # phone-auth adapter, 6 checks

# with the service running:
npm run test:remote           # 18 checks
npm run test:agent-decrypt    # 13 checks
```

Expected: **12 + 18 + 13 + 6 = 49 checks**, plus `npm run test:memorykit` (21 checks) and `npm run test:memorykit:remote` (17 checks) for the authorization model. Details and evidence:
[docs/E2E.md](docs/E2E.md) and [docs/MEMORYKIT-EXPERIMENT.md](docs/MEMORYKIT-EXPERIMENT.md).

---

## API · MemoryKit

| Method | Path | Actor | Purpose |
|---|---|---|---|
| GET | `/v1/mk/console` | public page | owner authorization console |
| POST | `/v1/owner/login` | user | phone login for the owner (authorization only) |
| GET | `/v1/mk/types` | any | memory type catalog |
| GET | `/v1/mk/status` | Agent | own authorization status per type |
| GET | `/v1/mk/agents` | owner | registered Agents + grant summary |
| GET/PUT/DELETE | `/v1/mk/grants` | owner | view / grant / revoke per (agent, type) |
| DELETE | `/v1/mk/agents/:agentId/grants` | owner | revoke all grants for one Agent |
| POST/GET/DELETE | `/v1/mk/memories[/:id]` | Agent | typed memory CRUD, filtered by grants |
| GET | `/v1/mk/audit?agent_id=&type=&action=&result=` | owner | filtered audit trail |

## API · v1

| Method | Path | Purpose |
|---|---|---|
| POST | `/v1/auth/login` | phone + OTP, or `phone_token` via 号码认证 |
| POST | `/v1/auth/logout` | revoke the session |
| GET | `/v1/whoami` | current user / Agent |
| POST | `/v1/memory` | write encrypted Memory |
| GET | `/v1/memory?space=` | list metadata (no plaintext) |
| GET | `/v1/memory/:id?space=` | server-side decrypt read |
| DELETE | `/v1/memory/:id?space=` | delete |
| POST | `/v1/keys/space` | release SpaceKey after login |
| GET | `/v1/memory/:id/ciphertext?space=` | ciphertext for Agent-side decrypt |
| GET | `/health` | health check |

Spaces:

- `private:<agentId>` — only that Agent.
- `shared:<name>` — explicit membership in `agents.json`.

---

## Storage backends · v1

| Store | Env | Notes |
|---|---|---|
| local | `STORE=local` | default, zero dependencies; ciphertext on disk |
| EOS | `STORE=eos` + `EOS_AK/SK/BUCKET` | S3 SigV4; **EOS AK ≠ cloud account AK** |
| MySQL | `STORE=mysql` + `MYSQL_URL` | `memory_objects(k, body)`; run `npm run mysql:init` |

移动云账号限制（实测）：

- EOS 对互联网个人用户暂停订购。
- 云数据库 MySQL 对互联网客户下单被拒。
- KMS 未订购时报 `CustomerNoOrder`。
- 个人账号可用 ECS + 本地云盘跑通完整流程。

详见 [docs/PITFALLS.md](docs/PITFALLS.md) 和 [docs/GAP-ANALYSIS.md](docs/GAP-ANALYSIS.md)。

---

## Security model (read this) · v1

**This is not strict end-to-end encryption.** The server holds the master key
(or can use KMS) and the server-side read endpoint can decrypt. The accurate
description is **server-side envelope encryption + login-gated key release**.

What is protected:

- Memory content is encrypted at rest.
- Per-user, per-space, per-item keys; AAD prevents ciphertext swapping.
- Tokens are Agent-bound and session-bound; logout revokes the session.
- Key Service checks token, session, and space permission before releasing a key.

What is not protected:

- A compromised server or master key can decrypt memory.
- `data/master.key` is on the host by default; use KMS/HSM or a TEE in production.
- Dev OTP is fixed; real phone auth needs carrier/business onboarding.
- Sessions are in process memory; no TLS/WAF/audit/rate limit by default.
- Once a SpaceKey or plaintext is returned, it cannot be remotely erased.

For strict E2EE, keep the key on the user device (Secure Enclave/Keystore/
passkey) or run the Agent in a TEE. See [SECURITY.md](SECURITY.md).

---

## Agent Skill

This repo ships an OpenCode skill at
`.opencode/skills/mobile-cloud-e2e-memory/`. It covers the v1 minimal path
(phone login, envelope encryption, login-gated key release) and can be loaded
with `@mobile-cloud-e2e-memory` when using OpenCode in this repo.

## Documentation

| Doc | Contents |
|---|---|
| [移动云 ECS v2 部署](docs/MOBILE-CLOUD-V2.md) | Mac/ECS 职责、systemd、SSH 配对、现场验收和更新 |
| [v2 图文使用手册](docs/TRAVEL-VAULT.md) | 按类别授权、出行偏好写入、跨会话召回、撤销和证据 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | architecture + sequence diagrams, completed/pending matrix |
| [docs/EXPERIMENT.md](docs/EXPERIMENT.md) | real deployment timeline, failures, evidence |
| [docs/MEMORYKIT.md](docs/MEMORYKIT.md) | typed memory standard + per-type authorization model |
| [docs/OAS-ARCHITECTURE.md](docs/OAS-ARCHITECTURE.md) | 移动云 OAS 上的部署架构、端口/网络约束与运维事实 |
| [docs/REPORT-OAS-LATEST.md](docs/REPORT-OAS-LATEST.md) | 最新方案在 OAS 上的可完成性验收（含截图） |
| [docs/REPORT-OAS-20261206.md](docs/REPORT-OAS-20261206.md) | 2026-12-06 复验：控制台闭环通过，OAS 环境访问受阻记录 |
| [docs/MEMORYKIT-REPORT.md](docs/MEMORYKIT-REPORT.md) | MemoryKit design, security analysis, deployment, 105-check results |
| [docs/MEMORYKIT-EXPERIMENT.md](docs/MEMORYKIT-EXPERIMENT.md) | MemoryKit optimization + deployment experiment log with screenshots |
| [docs/E2E.md](docs/E2E.md) | 49-check acceptance details |
| [docs/MINIMAL-PATH-PROOF.md](docs/MINIMAL-PATH-PROOF.md) | minimal-path proof with screenshots and runtime evidence |
| [docs/GAP-ANALYSIS.md](docs/GAP-ANALYSIS.md) | what is still missing for production / strict E2EE |
| [docs/DEPLOY.md](docs/DEPLOY.md) | ECS deploy, systemd, SSH tunnel |
| [docs/PITFALLS.md](docs/PITFALLS.md) | full pitfall log |

---

## Repository layout

```
.
├── server.js              # HTTP entrypoint
├── config.js              # .env + key bootstrap
├── lib/
│   ├── crypto.js          # HKDF + AES-256-GCM
│   ├── auth.js            # login, token, sessions, agent registry
│   ├── memory.js          # ACL + encrypt/decrypt + storage
│   ├── memorykit.js       # typed memory + per-type grants (HealthKit-style)
│   └── store.js           # local / EOS / MySQL adapters
├── scripts/               # init, EOS bucket, MySQL schema
├── test/                  # 4 acceptance suites
├── tools/                 # minimal 移动云 OpenAPI/EOS signers
├── docs/                  # architecture, experiment, acceptance, gaps
├── Dockerfile
├── docker-compose.yml
└── .github/               # issue / PR templates
```

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: see [SECURITY.md](SECURITY.md).

## License

MIT — see [LICENSE](LICENSE).