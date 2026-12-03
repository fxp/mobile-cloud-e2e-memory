# MemoryKit 报告：HealthKit 风格的 Agent 记忆授权服务

> 版本：v1.1（在 v1 类型授权模型上增加 owner 控制台、Agent 目录、全量解绑、审计过滤）
>
> 部署：移动云 ECS，Ubuntu 22.04，2C2G / 40GB，systemd `ecloud-poc`。
>
> 结论：健康记忆式的「类型 + 按 Agent 授权」模型已经在移动云上跑通；同一手机号下的不同 Agent 可以在用户显式授权后读写同一份用户记忆。**它不是严格 E2EE**：服务端仍持有主密钥，详见第 8 节。

---

## 1. 目标与设计原则

目标不是再做一个「Agent 自己的记忆库」，而是做一个**用户侧的记忆授权中心**：

- 记忆属于**用户**，不属于某个 Agent。
- Agent 是数据源/使用方，必须被用户显式授权。
- 授权粒度是**记忆类型**，不是单条记录。
- 读、写分离，默认拒绝。
- 撤销即时生效，所有访问可审计。
- 同一手机号登录的不同 Agent 共享同一份用户记忆库。

这四条与 Apple HealthKit 的模型一一对应。

---

## 2. HealthKit ↔ MemoryKit

| HealthKit | MemoryKit | 说明 |
|---|---|---|
| `HKObjectType` | `MKMemoryType`（`mk.type.*`） | 记忆类型由标准注册，Agent 不能自造 |
| `HKSample` | `MKMemoryRecord` | 一条加密记忆 |
| `HKSource`（App） | Agent（手机号认证） | 写入方与身份 |
| Health App / 用户 | owner 会话 | 只能授权，不能读写内容 |
| `sharingAuthorized` | `grant.write=true` | 允许写入 |
| Read 授权 | `grant.read=true` | 允许读取 |
| `authorizationStatus(for:)` | `GET /v1/mk/status` | `authorized` / `denied` / `notDetermined` |
| Revoke | `DELETE /v1/mk/grants` | 下一次请求立即生效 |
| `HKMetadataKey*` | `tags` / `metadata` | 检索与溯源 |
| Health 授权页面 | `/v1/mk/console` | 本次新增的 owner 控制台 |

类型目录（v1）：

| 类型 | 名称 | 类别 | 敏感度 |
|---|---|---|---|
| `mk.type.profile.identity` | 身份资料 | profile | high |
| `mk.type.profile.contact` | 联系方式 | profile | high |
| `mk.type.preference.travel` | 出行偏好 | preference | medium |
| `mk.type.preference.food` | 饮食偏好 | preference | medium |
| `mk.type.preference.communication` | 沟通偏好 | preference | low |
| `mk.type.context.project` | 项目上下文 | context | medium |
| `mk.type.context.schedule` | 日程安排 | context | high |
| `mk.type.activity.web` | 浏览与操作记录 | activity | high |
| `mk.type.health.measurement` | 健康指标 | health | high（预留） |

`sensitivity` 只用于授权界面的风险提示，不参与鉴权。

---

## 3. 架构

```mermaid
flowchart LR
  Owner[用户 owner 会话] --> Console[Owner 控制台]
  Console --> API[MemoryKit API]
  A[Agent A] --> API
  B[Agent B] --> API
  API --> Auth[Token / Session / Role]
  API --> Policy[Grant Store<br/>user × agent × type × read/write]
  API --> MK[MemoryKit Service]
  MK --> Crypto[AES-256-GCM<br/>MK→UMK→SpaceKey→ItemKey]
  Crypto --> Store[(ECS 云盘<br/>user 空间密文)]
  API --> Audit[JSONL 审计]
  Policy --> Audit
```

核心组件：

| 组件 | 职责 |
|---|---|
| Auth | 手机号 → userId；Agent token / owner token；会话撤销 |
| Grant Store | `(userId, agentId, type) → {read, write, expiresAt}`，原子写入 |
| MemoryKit | 类型校验、读写鉴权、密文读写、列表过滤 |
| Crypto | `MK → UMK → SpaceKey("user") → ItemKey(memoryId)` |
| Owner Console | 用户可视化授权/撤销/审计 |
| Audit | 授权、读、写、删、拒绝、解绑全部落 JSONL |

### 3.1 时序

```mermaid
sequenceDiagram
  autonumber
  participant O as 用户 / 控制台
  participant A as Agent A
  participant B as Agent B
  participant S as MemoryKit API
  participant G as Grant Store
  participant D as ECS 云盘
  participant L as 审计

  O->>S: POST /v1/owner/login（手机号+验证码）
  S-->>O: owner token（只能授权）
  O->>S: PUT /v1/mk/grants(A, travel, write)
  S->>G: 写入 grant
  S->>L: grant OK

  A->>S: POST /v1/mk/memories(travel, 明文)
  S->>G: 校验 write
  S->>S: AES-256-GCM 加密
  S->>D: 写入密文
  S->>L: write OK

  B->>S: GET /v1/mk/memories?type=travel
  S->>G: 校验 read
  S->>D: 读取密文
  S->>S: 解密
  S->>L: read OK
  S-->>B: 明文（仅授权类型）

  O->>S: DELETE /v1/mk/agents/A/grants
  S->>G: 删除 A 全部 grant
  S->>L: revoke_agent OK
  A->>S: 再读
  S-->>A: 403
```

---

## 4. 数据与密钥

### 4.1 记录

```json
{
  "v": 1,
  "alg": "A256GCM",
  "aad": { "u": "<userId>", "s": "user", "m": "<memoryId>", "v": 1 },
  "iv": "...",
  "tag": "...",
  "data": "...",
  "meta": {
    "schema": "memorykit/v1",
    "type": "mk.type.preference.travel",
    "sensitivity": "medium",
    "agentId": "agent-a",
    "bytes": 96,
    "tags": ["rail"],
    "metadata": {},
    "createdAt": "..."
  }
}
```

- 空间固定为 `user`：同一 `userId` 下所有 Agent 共用一份记忆库。
- 内容永远加密；`meta.type`、`tags`、`agentId` 是明文，用于服务端过滤与溯源。
- AAD 绑定 `user + space + memory + version`，密文不能跨用户/空间搬运。

### 4.2 密钥层级

```
MK（本地 master.key；生产应放 KMS）
 └─ UMK      = HKDF(MK, "umk:" + userId)
     └─ SpaceKey = HKDF(UMK, "space:user")
         └─ ItemKey  = HKDF(SpaceKey, "item:" + memoryId)
             └─ AES-256-GCM(plaintext, AAD={u,s,m,v:1})
```

不同用户由 UMK 隔离；同一用户下不同 Agent 共享 SpaceKey，因此跨 Agent 读取在密钥层也是可行的。

---

## 5. 授权模型

授权记录：

```json
{
  "<userId>": {
    "<agentId>": {
      "mk.type.preference.travel": {
        "read": false,
        "write": true,
        "grantedAt": "...",
        "updatedAt": "...",
        "expiresAt": null
      }
    }
  }
}
```

三态：

| 状态 | 条件 | 行为 |
|---|---|---|
| `notDetermined` | 无记录 / 已过期 | 读、写都拒绝；列表不可见 |
| `denied` | read=false 且 write=false | 同上，但用户已明确拒绝 |
| `authorized` | read 或 write 为 true | 按具体位执行 |

规则：

1. **默认拒绝**：新 Agent 看不到任何类型。
2. **读写分离**：`write=true` 不代表能读回自己写的；`read=true` 不代表能写。
3. **只有 owner 能改授权**：Agent 调 `PUT /v1/mk/grants` 返回 403。
4. **撤销即时生效**：下一次请求就按新规则，无缓存。
5. **可带过期时间**：`expires_in` 秒；到期回到 `notDetermined`。
6. **类型级授权**：不做按记录授权，保证授权集合可枚举、可审计、可高效过滤。
7. **未注册 Agent 不可授权**：`MK_UNKNOWN_AGENT`（本次新增）。
8. **可一键解绑**：撤销某 Agent 在当前用户下的全部类型（本次新增）。

---

## 6. API

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/v1/mk/console` | 公开页面 | owner 授权控制台（本次新增） |
| POST | `/v1/owner/login` | 匿名 | 手机号 + 验证码 → owner 会话 |
| GET | `/v1/mk/types` | 任意登录 | 类型目录 |
| GET | `/v1/mk/status` | Agent | 自己的三态授权 |
| GET | `/v1/mk/agents` | owner | 已注册 Agent + 授权摘要（本次新增） |
| GET | `/v1/mk/grants?agent_id=` | owner | 查看授权 |
| PUT | `/v1/mk/grants` | owner | `{agent_id,type,read,write,expires_in}` |
| DELETE | `/v1/mk/grants` | owner | 撤销单个类型 |
| DELETE | `/v1/mk/agents/:agentId/grants` | owner | 撤销该 Agent 全部授权（本次新增） |
| POST | `/v1/mk/memories` | Agent | 写入（需 write） |
| GET | `/v1/mk/memories?type=` | Agent | 列出已授权类型 |
| GET | `/v1/mk/memories/:id` | Agent | 读取（需 read） |
| DELETE | `/v1/mk/memories/:id` | Agent | 删除（需 write） |
| GET | `/v1/mk/audit?agent_id=&type=&action=&result=` | owner | 审计过滤（本次新增） |

错误码：`MK_UNKNOWN_TYPE`、`MK_UNKNOWN_AGENT`、`MK_EMPTY_CONTENT`、`MK_TOO_LARGE`、`MK_READ_NOT_AUTHORIZED`、`MK_WRITE_NOT_AUTHORIZED`、`MK_NOT_FOUND`、`MK_INVALID_ID`。

---

## 7. Owner 控制台

![MemoryKit owner 控制台](proof/memorykit-console.png)

控制台特性：

- 用户手机号登录（POC 为 dev OTP）。
- 按 Agent 展示所有记忆类型，敏感度用颜色标识。
- 读/写两个独立开关，勾选即保存。
- 每个 Agent 有「撤销全部」。
- 审计区可按 Agent / 动作过滤，展示 OK / DENIED。
- 页面无外部依赖，CSP 限制同源 + inline。

> 截图中的用户哈希已替换为 `<USER_ID_HASH>`；这是演示界面，生产应加 TLS、CSRF/XSS 加固和真实号码认证。

---

## 8. 安全分析

### 8.1 已保护

- **用户归属**：同一 `userId` 下所有 Agent 共享 `user` 空间；不同用户由 UMK 隔离。
- **默认拒绝**：未授权类型在列表和详情都不可见。
- **读写分离**：只读 Agent 不能写/删；只写 Agent 不能读回。
- **撤销即时生效**：无缓存，下一次请求按新 grant 执行。
- **未注册 Agent 校验**：避免孤儿授权。
- **审计**：grant / revoke / revoke_agent / read / write / delete / list，包含 DENIED。
- **静态加密**：内容 AES-256-GCM，落盘无明文。
- **AAD 绑定**：密文不能跨用户/空间/记录搬运。

### 8.2 未保护 / 生产必须补

| 风险 | 说明 | 建议 |
|---|---|---|
| 服务端可解密 | `master.key` 在 ECS 本地，MemoryKit 服务端解密 | KMS/HSM，或 TEE；严格 E2EE 用 v2 设备持钥 |
| 明文元数据 | 类型、tags、agentId 明文 | 高敏场景把类型也加密，或只下发密文 |
| dev OTP | 固定 123456 | 真实号码认证 + 限流 + 过期 |
| Bearer token | 无 DPoP/mTLS | DPoP 或 mTLS 绑定发送方 |
| 无 TLS | 当前通过 SSH 隧道访问 | Nginx/Caddy + HTTPS，关闭公网 8787 |
| 会话在内存 | 重启全部失效，无法多实例 | Redis/DB 会话 |
| 无审计防篡改 | JSONL 可被本地修改 | 哈希链 / 远端日志 / WORM |
| 无速率限制 | 可暴力尝试 OTP / 刷接口 | 网关限流 + 账户锁定 |
| 控制台 XSS | 使用 inline script，数据已转义 | 生产改用构建产物 + 严格 CSP + CSRF token |
| 单机存储 | 单 ECS 云盘，无跨 AZ | EOS/多副本 + 备份 |

### 8.3 与“严格 E2EE”的区别

MemoryKit v1 是**服务端信封加密 + 用户授权访问**：服务端持有 MK，授权后可以解密并把明文返回给 Agent。它适合“用户信任平台、但要控制 Agent 能看什么”的场景。

如果目标是“平台也不能看”，需要使用 v2 的设备持钥方案（Mac Keychain / 用户设备），或把 MemoryKit 的解密放进 TEE。两者可以并存：MemoryKit 负责授权策略，v2 负责密钥持有。

---

## 9. 移动云部署

| 项 | 值 |
|---|---|
| 资源 | ECS，2C2G / 40GB |
| 系统 | Ubuntu 22.04 |
| 运行时 | Node.js 20 |
| 服务 | systemd `ecloud-poc` |
| 端口 | 127.0.0.1:8787，不直接暴露公网 |
| 访问 | SSH 隧道 `-L 8787:127.0.0.1:8787` |
| 存储 | ECS 云盘 `/opt/ecloud-poc/data` |
| 控制台 | `http://127.0.0.1:8787/v1/mk/console` |

部署命令：

```bash
tar czf - -C . --exclude='node_modules' --exclude='data' --exclude='.env' --exclude='.git' . \
  | ssh root@<ECS_PUBLIC_IP> "tar xzf - -C /opt/ecloud-poc"

cd /opt/ecloud-poc
npm ci --omit=dev
systemctl restart ecloud-poc
systemctl is-active ecloud-poc
curl -s http://127.0.0.1:8787/health
```

移动云账号限制（实测）：

- EOS 对互联网个人用户暂停订购。
- 云数据库 MySQL 对互联网客户下单被拒。
- KMS 未订购时报 `CustomerNoOrder`。
- 个人账号可用 ECS + 本地云盘跑通完整流程。

---

## 10. 验收结果

| 套件 | 结果 |
|---|---|
| v1 本地 | 12 passed |
| v1 远程 HTTP | 18 passed |
| v1 Agent 解密 | 13 passed |
| 号码认证适配器 | 6 passed |
| MemoryKit 本地 | **21 passed** |
| MemoryKit 远程 | **17 passed** |
| Travel Vault | 10 passed |
| Cloud Agent | 8 passed |
| **合计** | **105 项通过** |

MemoryKit 专项证据：

- 默认拒绝：未授权写入 403。
- 同用户跨 Agent：A 写，B 读。
- 读写分离：B 只读，不能写/删。
- 撤销：B 撤销后立即 403/列表不可见。
- 解绑：A 全部授权撤销后回到 `notDetermined`。
- 未注册 Agent：授权返回 `MK_UNKNOWN_AGENT`。
- 审计：按 Agent + 动作过滤命中。
- 落盘：`NO_PLAINTEXT`。
- 控制台：截图可操作。

---

## 11. 本次优化 vs 基线

| 能力 | 基线 v1 | 本次 v1.1 |
|---|---|---|
| 类型目录 | ✅ | ✅ |
| 按类型读写授权 | ✅ | ✅ |
| 默认拒绝 / 撤销 | ✅ | ✅ |
| owner/agent 角色 | ✅ | ✅ |
| 审计 | 最近 N 条 | ✅ 可按 Agent/类型/动作/结果过滤 |
| Agent 目录 | ❌ | ✅ `GET /v1/mk/agents` |
| 未注册 Agent 校验 | ❌ | ✅ `MK_UNKNOWN_AGENT` |
| 一键解绑 | ❌ | ✅ `DELETE /v1/mk/agents/:id/grants` |
| 可视化授权 | ❌ | ✅ `/v1/mk/console` |
| 测试 | 15 | **21 本地 + 17 远程** |

---

## 12. 后续路线

### P0（商务/账号）

1. 企业账号 / 移动云号码认证应用报备。
2. KMS 订购，替换本地 `master.key`。
3. EOS 或企业 MySQL，替换本地磁盘。

### P1（安全工程）

1. HTTPS/WAF，关闭公网 8787。
2. OIDC + DPoP/mTLS；Redis 会话。
3. 登录限流、OTP 过期、失败锁定。
4. 审计哈希链 / 远端日志。
5. 密钥轮转、密文版本、备份/恢复演练。
6. 控制台 CSRF/XSS 加固。

### P2（产品）

1. 更细的类型子域（如 `mk.type.preference.travel.air`）。
2. 授权到期提醒、Agent 使用说明、风险评分。
3. 用户设备持钥的 MemoryKit（与 v2 Travel Vault 合并）。
4. TEE 内解密，达成严格 E2EE。
5. 多设备同步与冲突解决。

---

## 13. 结论

MemoryKit v1.1 已经是一个可运行的、HealthKit 风格的 Agent 记忆授权服务：

- 记忆属于用户，按类型授权给 Agent；
- 同一手机号下 Agent 可以跨 Agent 共享记忆，但必须经用户显式授权；
- 读写分离、默认拒绝、撤销即时、审计可查；
- 有 owner 可视化控制台；
- 在移动云 ECS 上部署并通过 105 项验收。

它仍然不是严格 E2EE，也不是生产加固版本；但作为“Agent 记忆的授权层”，模型和代码已经完整，后续可以平滑接入 KMS、EOS、真实号码认证和 TEE。