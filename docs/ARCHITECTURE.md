# Shared Agent Memory 架构与流程

## v2 出行偏好 · 设备持钥，移动云保存密文

```mermaid
flowchart LR
  subgraph MAC["用户的 Mac"]
    USER["用户"] -->|按类别分别授予或撤销读写权限| VAULT["Memory Vault"]
    A["生活助手 A"] -->|写入出行偏好| VAULT
    B["旅行助手 B 的新会话"] -->|每次行程任务自动召回| VAULT
    VAULT -->|仍获授权时返回当前偏好| B
    KC["macOS 钥匙串"] -->|设备根密钥| VAULT
  end
  subgraph ECS["移动云 ECS"]
    RELAY["密文服务 · 回环 8792"] --> DISK["云盘 · v2 密文对象"]
  end
  VAULT <-->|SSH 隧道 · PUT / GET 密文| RELAY
```

当 A 保存偏好，Vault 为记录分配随机 ID，将类别、来源和内容一起加密，上传成功且授权仍有效才切换本机的最新记录指针。B 的 Worker 在新会话中只拿自己的会话凭证；规划行程时由 Vault 校验当前授权、下载并验证密文，再返回偏好。关闭读取开关会阻止后续交付，已展示的回答仍可见。

单个 ECS 密文进程服务一个用户 Vault，只持有同步凭证。设备控制凭证、授权和根密钥留在 Mac。v2 已通过本机分进程验收；目标移动云实例的分机验证步骤见部署方案。[移动云部署与验收](MOBILE-CLOUD-V2.md) · [本机使用与证据](TRAVEL-VAULT.md)

### 云端规划进程

C 在 Agent ECS 生成候选，使用独立凭证向 Mac 专用任务端口提交请求。用户按 C 的配对指纹授权在设备上使用出行偏好。C 获得回执后，Vault 才获取密文并进行本地选择。与回执匹配的结果只显示在用户控制台，C 的网络入口不提供查询结果与原文读取。[协议与时序](CLOUD-AGENT.md) · [真实移动云验收](MOBILE-CLOUD-AGENT-E2E.md)

## v1 手机号登录、空间隔离与受控发钥

> 图例：✅ 已完成并验证 ｜ 🟡 适配器已就绪、待真实服务 ｜ ⛔ 账号/商务受限
>
> 验证环境：移动云 ECS `<ECS_PUBLIC_IP>`，Ubuntu 22.04，2C2G / 40GB，systemd `ecloud-poc`。

---

## 1. 整体架构图

```mermaid
flowchart TB
  subgraph Client["客户端 / Agent"]
    A["Agent A<br/>private:agent-a"]
    B["Agent B<br/>private:agent-b"]
  end

  subgraph Auth["认证层 ✅"]
    PA["号码认证适配器<br/>dev OTP / mobilecloud mock 🟡"]
    TS["Token + Session<br/>sub / agent / sid / scope / exp ✅"]
    AR["Agent 注册表<br/>私有 / 共享空间授权 ✅"]
  end

  subgraph Key["Key Service ✅ POC"]
    KS["SpaceKey 发放<br/>校验 token + 会话 + 空间权限"]
  end

  subgraph Mem["Memory Service ✅"]
    ACL["空间访问控制<br/>A/B 私有空间隔离"]
    CR["AES-256-GCM 信封加密<br/>MK → UMK → SpaceKey → ItemKey"]
  end

  subgraph Store["存储层"]
    L["ECS 云盘<br/>/opt/ecloud-poc/data ✅"]
    E["移动云 EOS<br/>适配器已写 ⛔ 个人账号不可订购"]
    M["云数据库 MySQL<br/>适配器已写 ⛔ 互联网客户受限"]
  end

  subgraph Ops["运行环境 ✅"]
    S["systemd ecloud-poc"]
    SG["安全组 TCP 22"]
    T["SSH 隧道 8787"]
  end

  A -->|登录 / Bearer token| PA
  B -->|登录 / Bearer token| PA
  PA --> TS
  TS --> AR
  A -->|申请 SpaceKey| KS
  B -->|申请 SpaceKey| KS
  A -->|写 / 读 Memory| ACL
  B -->|写 / 读 Memory| ACL
  KS -->|SpaceKey| A
  KS -->|SpaceKey| B
  ACL --> CR
  CR --> L
  CR -.->|未接入| E
  CR -.->|未接入| M
  S --> Mem
  SG --> S
  T --> S

  classDef done fill:#d4f8d4,stroke:#2e7d32,stroke-width:2px,color:#1b5e20;
  classDef partial fill:#fff8e1,stroke:#f9a825,stroke-width:2px,color:#795548;
  classDef blocked fill:#f5f5f5,stroke:#9e9e9e,stroke-dasharray:5 5,color:#616161;
  class A,B,TS,AR,KS,ACL,CR,L,S,SG,T done;
  class PA partial;
  class E,M blocked;
```

### 1.1 纯文本版（不依赖 Mermaid 渲染）

```
┌──────────────────────┐        ┌──────────────────────────────┐
│  Agent A             │        │  Agent B                     │
│  private:agent-a     │        │  private:agent-b             │
└──────────┬───────────┘        └──────────────┬───────────────┘
           │ 登录 / Bearer token               │
           ▼                                   ▼
┌─────────────────────────────────────────────────────────────┐
│ Auth Service ✅                                             │
│  号码认证适配器 🟡  →  Token/Session ✅  →  Agent 注册表 ✅ │
└──────────────────────────┬──────────────────────────────────┘
                           │ 校验 token + 空间权限
                           ▼
┌─────────────────────────────────────────────────────────────┐
│ Key Service ✅（登录后才发放 SpaceKey）                     │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│ Memory Service ✅                                           │
│  空间 ACL ✅  →  AES-256-GCM 信封加密 ✅                    │
│  MK → UMK → SpaceKey → ItemKey                              │
└──────────────┬───────────────────────────────┬──────────────┘
               │                               │
               ▼                               ▼
┌──────────────────────────┐      ┌───────────────────────────┐
│ ECS 云盘 ✅              │      │ EOS / MySQL ⛔            │
│ /opt/ecloud-poc/data     │      │ 适配器已写，账号受限      │
│ 落盘只有密文             │      │ 未接入生产                │
└──────────────────────────┘      └───────────────────────────┘

运行环境：systemd ✅ ｜ 安全组 TCP22 ✅ ｜ SSH 隧道 8787 ✅
```

---

## 2. 时序图：登录 → 加密写入 → 登录后解密 → 登出

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户 / Agent A
  participant AUTH as Auth Service
  participant PA as 号码认证适配器
  participant KEY as Key Service
  participant MEM as Memory Service
  participant ST as ECS 云盘

  rect rgb(232,245,233)
  Note over U,PA: ✅ 已完成：手机号登录 / 号码认证换号
  U->>AUTH: POST /v1/auth/login<br/>(agent_id, phone_token 或 phone+code)
  AUTH->>PA: 换取手机号
  PA-->>AUTH: phone
  AUTH->>AUTH: 校验 Agent + 创建会话 + 签发 token
  AUTH-->>U: token（sub / agent / sid / scope / exp）
  end

  rect rgb(232,245,233)
  Note over U,ST: ✅ 已完成：Memory 加密写入
  U->>MEM: POST /v1/memory（Bearer token）
  MEM->>MEM: 空间 ACL + 派生 ItemKey + AES-256-GCM
  MEM->>ST: 写入密文 JSON（iv/tag/data/aad）
  ST-->>MEM: OK
  MEM-->>U: memoryId
  end

  rect rgb(232,245,233)
  Note over U,ST: ✅ 已完成：登录后取 SpaceKey，Agent 本地解密
  U->>KEY: POST /v1/keys/space（Bearer token, space）
  KEY->>KEY: 校验会话 + 空间权限
  KEY-->>U: SpaceKey（32 字节）
  U->>MEM: GET /v1/memory/:id/ciphertext
  MEM->>ST: 读取密文
  ST-->>MEM: 密文 JSON
  MEM-->>U: 密文 JSON
  U->>U: HKDF(SpaceKey, item:memoryId) → ItemKey → AES-GCM 解密
  end

  rect rgb(232,245,233)
  Note over U,AUTH: ✅ 已完成：登出立即失效
  U->>AUTH: POST /v1/auth/logout
  AUTH-->>U: session revoked
  U->>MEM: 再读 Memory（旧 token）
  MEM-->>U: 401
  end

  rect rgb(245,245,245)
  Note over AUTH,PA: ⛔ 待接真实：移动云号码认证需应用报备 + 商务开通
  Note over ST: ⛔ 待接真实：EOS / KMS 需企业账号或订购
  end
```

### 2.1 纯文本版

```
Agent A          Auth Service       Phone Auth      Key Service      Memory Service      ECS 云盘
   │                   │                 │                │                 │                 │
   │ 1. login          │                 │                │                 │                 │
   ├──────────────────>│                 │                │                 │                 │
   │                   │ 2. GetMobile    │                │                 │                 │
   │                   ├────────────────>│                │                 │                 │
   │                   │ 3. phone        │                │                 │                 │
   │                   │<────────────────┤                │                 │                 │
   │ 4. token          │                 │                │                 │                 │
   │<──────────────────┤                 │                │                 │                 │
   │                   │                 │                │                 │                 │
   │ 5. POST /memory（Bearer token）      │                │                 │                 │
   ├─────────────────────────────────────────────────────────────────────────>│                 │
   │                   │                 │                │   6. ACL + 加密  │                 │
   │                   │                 │                │                 ├────────────────>│
   │                   │                 │                │                 │  7. 密文落盘    │
   │ 8. memoryId       │                 │                │                 │<────────────────┤
   │<─────────────────────────────────────────────────────────────────────────┤                 │
   │                   │                 │                │                 │                 │
   │ 9. POST /keys/space（Bearer token）  │                │                 │                 │
   ├─────────────────────────────────────────────────────>│                 │                 │
   │                   │                 │  10. 校验会话+权限               │                 │
   │ 11. SpaceKey      │                 │                │                 │                 │
   │<─────────────────────────────────────────────────────┤                 │                 │
   │                   │                 │                │                 │                 │
   │ 12. GET /memory/:id/ciphertext      │                │                 │                 │
   ├─────────────────────────────────────────────────────────────────────────>│                 │
   │                   │                 │                │  13. 读密文      │                 │
   │                   │                 │                │                 ├────────────────>│
   │ 14. 密文 JSON     │                 │                │                 │<────────────────┤
   │<─────────────────────────────────────────────────────────────────────────┤                 │
   │ 15. HKDF → ItemKey → AES-GCM 解密   │                │                 │                 │
   │                   │                 │                │                 │                 │
   │ 16. logout        │                 │                │                 │                 │
   ├──────────────────>│                 │                │                 │                 │
   │ 17. 旧 token 再读 → 401              │                │                 │                 │
   ├─────────────────────────────────────────────────────────────────────────>│                 │
   │<─────────────────────────────────────────────────────────────────────────┤                 │
```

---

## 3. 已完成 / 待接真实 对照

| 模块 | 状态 | 证据 / 说明 |
|---|---|---|
| 手机号登录（dev OTP） | ✅ | `npm run demo` 12 项 |
| 移动云号码认证适配器 | 🟡 | `npm run demo:mobilecloud` 6 项，mock 上游 |
| Token + Session | ✅ | sub/agent/sid/scope/exp，登出立即失效 |
| Agent 注册与私有空间隔离 | ✅ | B 读/列 A 私有空间 → 403 |
| 共享空间授权 | ✅ | `shared:demo` 双向读写通过 |
| Memory AES-256-GCM 加密 | ✅ | 密文结构 `iv/tag/data/aad` |
| Key Service 发放 SpaceKey | ✅ | 登录 + 空间权限后才发放 |
| Agent 本地派生 ItemKey 解密 | ✅ | `demo:agent-decrypt` 13 项 |
| 落盘无明文 | ✅ | `NO_PLAINTEXT` |
| 重启后仍可解密 | ✅ | systemd 重启后读取旧 Memory 成功 |
| systemd 常驻 | ✅ | `ecloud-poc.service` active |
| SSH 隧道访问 | ✅ | `127.0.0.1:8787` |
| 移动云 EOS | ⛔ | 个人账号暂停订购；适配器已写 |
| 云数据库 MySQL | ⛔ | 互联网客户不支持；适配器已写 |
| KMS | ⛔ | 未订购；当前本地 master.key |
| 标准 OIDC Provider | ⛔ | 当前为自定义 HS256 token |
| 审计 / 限流 / TLS | ⛔ | 生产化待补 |

---

## 4. 关键设计说明

### 4.1 密钥层级

```
MK（本地 master.key，生产应放 KMS）
 └─ UMK      = HKDF(MK, "umk:" + userId)
     └─ SpaceKey = HKDF(UMK, "space:" + spaceId)
         └─ ItemKey  = HKDF(SpaceKey, "item:" + memoryId)
             └─ AES-256-GCM(plaintext, AAD={u,s,m,v:1})
```

- 私有空间 `private:<agentId>`：每个 Agent 一个 SpaceKey。
- 共享空间 `shared:<name>`：显式授权后共用 SpaceKey。
- Key Service 只发 SpaceKey，ItemKey 由 Agent 本地派生。
- AAD 绑定 `user + space + memory + v`，防止密文调包。

### 4.2 “登录后才能解密”的边界

- 控制的是**密钥发放/解密时刻**，不是持续控制。
- 登出会让 token 和 Key Service 申请立即失效。
- 已返回的明文或已派生的 ItemKey 无法远程收回；生产需短 TTL、不落盘、TEE 等。