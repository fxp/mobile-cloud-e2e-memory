# OAS 上的部署架构

> **访问状态（2026-12-06）**：UAT 控制台返回 `418`（WAF 拦截），Ingress `oasrt-test.139.com` TLS 被重置，云上复跑受阻；详见 [REPORT-OAS-20261206.md](REPORT-OAS-20261206.md)。

本文说明 `mobile-cloud-e2e-memory` 在移动云 OAS（Open Agent Space）上的两种落地形态、网络与端口约束，以及在平台实测得到的运维事实。

相关文档：[MemoryKit 标准](MEMORYKIT.md) · [双 Agent 验收报告](REPORT-OAS-LATEST.md) · [镜像部署说明](../deploy/oas/README.md)

## 1. 组件

```
┌────────────────────── 移动云 OAS ───────────────────────┐
│                                                        │
│  Agent A（容器）          Agent B（容器）                │
│  ┌──────────────┐        ┌──────────────────────┐      │
│  │ 业务进程      │        │ Memory 服务 :18789    │      │
│  │ + SDK/curl   │──内网──►│ · 授权判定            │      │
│  └──────────────┘        │ · 信封加密            │      │
│                          │ · 审计                │      │
│  用户（owner 会话）──────►│                      │      │
│                          └──────────┬───────────┘      │
│                                     │                  │
│                             PVC /mnt/data              │
│                          (密文 + master.key)           │
│                                                        │
│  Ingress ──► 实例 18789（固定端口）                     │
└────────────────────────────────────────────────────────┘
```

- **Agent**：手机号认证的业务方，只通过 HTTP 访问 Memory 服务，不直接接触存储。
- **用户（owner）**：只做授权与撤销，不能读写记忆内容。
- **Memory 服务**：唯一策略执行点，持有 MK，负责加密、过滤、审计。
- **PVC**：`/mnt/data`，存密文对象与 `master.key` / `auth.secret`。

## 2. 两种落地形态

| | A. 自定义镜像（目标形态） | B. 实例内安装（本轮验收形态） |
| --- | --- | --- |
| 做法 | 构建 `deploy/oas` 镜像 → 推送 → 新建智能体 | 在已有实例里 `git clone` + `node server.js` |
| 服务与 OpenClaw | 分离，互不影响 | 共用 18789，需临时停 OpenClaw |
| 公网入口 | 新实例自己的域名 | 借用该实例的域名 |
| 前置条件 | Harbor 推送/拉取凭证 | 无（但需要 `sudo`） |
| 适合 | 长期运行 | 验收、演示 |

## 3. 端口与网络（实测）

| 路径 | 结果 | 说明 |
| --- | --- | --- |
| Pod → 自己的 Ingress 域名 | ❌ 连接被拒 | 出网白名单不含 Ingress IP，不能回环 |
| Pod → 另一个 Pod 的 IP:18789 | ✅ 200 | 跨 Agent 走集群内网 |
| 公网 → 实例域名 | ✅ 200 | 平台 Ingress 正常 |
| 控制台「服务端口」字段 | ⚠️ 不生效 | 实测 Ingress 固定指向 18789 |

结论：

1. 跨 Agent 调用必须走内网地址；生产化需要稳定的服务发现（固定 Service 名），目前只能用 Pod IP，重启会变。
2. 自定义镜像要让服务可访问，必须让服务监听 **18789**，或在平台侧获得端口映射能力（当前未开放）。

## 4. 存储与密钥

| 项 | 位置 | 生命周期 |
| --- | --- | --- |
| 密文对象 | `/mnt/data/objects/` | 随实例停止/释放保留，删除实例时清除 |
| `master.key` | `/mnt/data/master.key` | 首次启动生成；丢失则历史密文不可解 |
| `auth.secret` | `/mnt/data/auth.secret` | 会话签名；删实例后旧 token 全部失效 |
| 授权记录 | `/mnt/data/memorykit-grants.json` | 与实例同生命周期 |
| 审计 | `/mnt/data/memorykit-audit.jsonl` | 追加写，建议定期导出 |

> 生产建议：`MEMORY_MASTER_KEY` 从 KMS 注入，PVC 只存密文；审计日志外送。

## 5. 认证链路

1. 用户手机号 → 号码认证 → `phone_token`（真实环境）或 dev OTP（POC）
2. `userId = SHA256("phone:"+phone)[:20]`，不落明文手机号
3. Agent 登录 → `role=agent` 会话；用户登录 → `role=owner` 会话
4. 所有记忆操作经 Memory 服务按 `(userId, agentId, type)` 判定

详见 [MEMORYKIT.md](MEMORYKIT.md)。

## 6. 运维命令（容器内）

| 命令 | 说明 |
| --- | --- |
| `sudo oas-ctl list` | 服务状态 |
| `sudo oas-ctl stop openclaw` | 停服务（需要 sudo） |
| `sudo oas-ctl start openclaw` | 启动；`restart` 不清 stop 标记，会超时 |
| `sudo oas-ctl logs openclaw 100` | 日志 |

OpenClaw 冷启动约 20 秒才监听 18789。

## 7. 容量与限制

- 单实例：会话在进程内存，多实例互不认 token。
- PVC 默认 1G，可在创建时调整。
- 规格：1–3 vCPU / 2–10G 内存 / 5–50G 缓存。
- 删除实例 = 删数据（`release` 才保留）。

## 8. 上线清单

- [ ] 拿到 Harbor 推送凭证，构建并推送 `deploy/oas` 镜像
- [ ] 新建专用智能体：自定义镜像、端口 18789、启用本地磁盘、实例数 1
- [ ] `MEMORY_MASTER_KEY` 走 KMS 或首次生成后备份
- [ ] 用公网域名跑 `curl $BASE/health` 与授权流程
- [ ] 接入真实号码认证（应用报备 + 商务开通）
- [ ] 为跨 Agent 调用准备稳定服务发现（Service 名 / 内部 DNS）