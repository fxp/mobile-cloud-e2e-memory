# 双 Agent 端到端验收报告 · MemoryKit on OAS

- 日期：2026-12-03
- 平台：移动云 OAS（UAT，`uat-cloud.139.com/agentkit-op`）
- 代码：`fxp/mobile-cloud-e2e-memory` 分支 `memorykit`（`43dd2b6`）
- 标准：[MEMORYKIT.md](MEMORYKIT.md)
- 执行方式：ego lite 驱动控制台 + 平台 SSH 终端，全程截屏

## 1. 结论

在 OAS 上创建了**两个相互独立的智能体实例**：

- **Agent A**（`openclaw智能体`）把记忆写入 Memory 服务；
- **Agent B**（`memory-agent-b`）用**同一个手机号**登录，在用户授权后读到 A 写入的内容；
- 用户撤销授权后，B **立即**看不到，直接按 id 读也返回 403。

三个角色（用户 / A / B）全程分离，A 与 B 是两台独立容器，通过集群内网调用 Memory 服务，未共享进程或磁盘。

## 2. 环境

| 项 | Agent A | Agent B |
| --- | --- | --- |
| 智能体 | openclaw智能体 | memory-agent-b |
| AIC | 1.2.156.3088.1.CMIC.I.R.0.15W9 | 1.2.156.3088.1.CMIC.I.T.0.07HP |
| 实例 ID | 7471ba3178bf48d59fd89e06c4fad569 | 7327630e629a465f9548be1b77aaa43c |
| 规格 | 3C / 10G | 1C / 2G |
| 公网地址 | https://oas-26bkbmnf.chuizi.tech | https://oas-o2kqfw9k.chuizi.tech |
| 主机名 | oas-26bkbmnf-69b74bc58b-5rx7d | oas-o2kqfw9k-744d7cb9b7-kl8rc |
| 内网 IP | 172.19.84.168 | 172.19.239.18 |
| 角色 | Agent A（写） | Memory 服务 + Agent B（读） |

两个 Agent 用同一手机号 `138****6621` 登录，服务端因此得到同一个 `userId`，这是"跨 Agent 读同一份记忆"的前提。

> Memory 服务部署在 B 的 **18789**（平台 Ingress 实际指向的端口），临时接管 B 的 OpenClaw；验收结束后已恢复。

## 3. 拓扑

```
        ┌──────────── OAS 集群 ────────────┐
        │                                  │
用户 ──►│  owner 会话（授权/撤销）           │
        │        │                         │
Agent A │        │  HTTP 172.19.239.18:18789│
(172.19.84.168) ─┼──────► Memory 服务        │
        │        │      (Agent B 容器)       │
Agent B │        │        │                 │
(172.19.239.18) ◄┴────────┘                 │
        │                                  │
        └──────────────────────────────────┘
```

## 4. 过程与截图

### 4.1 创建第二个智能体

控制台 → 创建智能体 → 基础镜像 OpenClaw → 命名 `memory-agent-b`：

![创建配置](proof/two-agents/01-create-agent.png)

四步确认后提交，平台返回 AIC 并开始部署：

![创建成功](proof/two-agents/03-created.png)

此时列表里已经有两个智能体：

![两个智能体](proof/two-agents/13-two-agents-list.png)

### 4.2 启动实例

确认启动 1 个实例（1C/2G）：

![启动中](proof/two-agents/06-agent-b-starting.png)

实例运行中，入口为 `oas-o2kqfw9k.chuizi.tech`：

![实例概览](proof/two-agents/07-agent-b-overview.png)

### 4.3 用户授权 Agent A 写入

在 B 的终端里用 owner 会话授权（owner 只能授权，不能读写内容）：

![owner 授权写](proof/two-agents/08-owner-grant-write.png)

### 4.4 Agent A 写入记忆

A 在自己容器里通过内网调用 Memory 服务，写入一条出行偏好：

![A 写入](proof/two-agents/09-agent-a-write.png)

```
[A] host=oas-26bkbmnf-69b74bc58b-5rx7d  peer=http://172.19.239.18:18789
[A] write -> {"id":"mem_06360656e6ca4b0ef57b644b","type":"mk.type.preference.travel",...}
```

### 4.5 Agent B 未授权时看不到

B 同号登录，列表为空，三态为 `notDetermined`：

![B 未授权](proof/two-agents/10-agent-b-before-grant.png)

```
[B] 未授权时列表: {"items":[],"total":0}
[B] 三态: mk.type.preference.travel=notDetermined
```

### 4.6 授权后 B 读到 A 的记忆

用户只把 `mk.type.preference.travel` 的**读**权限给 B：

![B 读取](proof/two-agents/11-agent-b-read.png)

```
[B] 授权后列表: {"items":[{"id":"mem_0636...","agentId":"agent-a",...}],"total":1}
[B] 读取: {"content":"偏好高铁二等座，靠窗，周五晚出发","agentId":"agent-a",...}
```

### 4.7 撤销后立即失效

![B 撤销](proof/two-agents/12-agent-b-revoked.png)

```
[B] 撤销后列表: {"items":[],"total":0}
[B] 再按 id 读: {"code":"MK_READ_NOT_AUTHORIZED"}
```

审计日志（节选）：

```
18:27:20 agent-a grant mk.type.preference.travel OK
18:29:43 agent-a write mk.type.preference.travel OK
18:30:14 agent-b grant mk.type.preference.travel OK
18:30:14 agent-b read  mk.type.preference.travel OK
18:30:32 agent-b revoke mk.type.preference.travel OK
18:30:32 agent-b read  mk.type.preference.travel DENIED
```

## 5. 网络路径的实测结论

| 路径 | 结果 |
| --- | --- |
| A → B 的公网域名 `https://oas-o2kqfw9k.chuizi.tech` | ❌ 连接被拒（容器出网白名单，不包含 Ingress IP） |
| A → B 的内网 IP `http://172.19.239.18:18789` | ✅ 200，跨 Agent 的实际链路 |
| 我的电脑 → B 的公网域名 | ✅ 200（Ingress 正常） |

结论：**Agent 之间的调用走集群内网，不走公网回环。** 生产化需要稳定的服务发现（固定 Service 名/DNS），目前只能依赖 Pod IP，实例重启后会变。

## 6. 局限与后续

1. Memory 服务与 Agent B 同机（镜像仓库凭证缺失，无法为服务单独建实例）。
2. 单实例部署：会话在进程内存，多实例会互不认 token。
3. 认证是 `AUTH_MODE=dev` 固定验证码；真实号码认证需应用报备与商务开通。
4. 服务端持有 MK，不是严格 E2EE；撤销只阻止后续访问。
5. 验收后已恢复现场：B 的 OpenClaw 重新启动，A 未受影响；`/tmp` 临时文件已清理。

## 7. 复现步骤

```bash
# 两个实例内各自执行
git clone -b memorykit https://github.com/fxp/mobile-cloud-e2e-memory.git
# 在服务端（B）
PORT=18789 DATA_DIR=/mnt/data/mk node server.js
# 在 A 侧把 BASE 指向 B 的内网 IP
BASE=http://<B-pod-ip>:18789
```

完整脚本化版本见 `examples/memorykit-demo.sh`（单机版）与本次报告第 4 节的命令。

## 8. 证据清单

| 文件 | 内容 |
| --- | --- |
| `proof/two-agents/01-create-agent.png` | 创建向导：基础镜像 + 名称 |
| `proof/two-agents/03-created.png` | 创建成功，AIC 已分配 |
| `proof/two-agents/06-agent-b-starting.png` | 实例启动中（1C/2G） |
| `proof/two-agents/07-agent-b-overview.png` | 实例概览与公网地址 |
| `proof/two-agents/08-owner-grant-write.png` | owner 授权 A 写入 |
| `proof/two-agents/09-agent-a-write.png` | A 跨容器写入成功 |
| `proof/two-agents/10-agent-b-before-grant.png` | B 未授权，列表为空 |
| `proof/two-agents/11-agent-b-read.png` | B 读到 A 的内容 |
| `proof/two-agents/12-agent-b-revoked.png` | 撤销后立即失效 + 审计 |
| `proof/two-agents/13-two-agents-list.png` | 两个智能体并存 |
| `proof/two-agents/14-agent-b-running.png` | B 实例运行中 |