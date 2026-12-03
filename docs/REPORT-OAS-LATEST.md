# 最新方案在 OAS 上的可完成性验收

- 日期：2026-12-03
- 代码：`fxp/mobile-cloud-e2e-memory` 分支 `memorykit`（含 `dc2c076` 的镜像修复）
- 平台：移动云 OAS（UAT）
- 方式：ego lite 驱动控制台 + 两个实例的 SSH 终端，全程截屏

## 1. 结论

| 能力 | 在 OAS 上能否完成 | 证据 |
| --- | --- | --- |
| MemoryKit 类型/授权模型 | ✅ 是 | 最新代码 15/15 通过 |
| 两个**独立 Agent** 跨容器读写 | ✅ 是 | A 写入 `mem_a3c6…`，B 读到同一内容 |
| 用户按类型授权 / 撤销即时生效 | ✅ 是 | 撤销后列表空、按 id 读 403 |
| 审计留痕 | ✅ 是 | 6 条记录含 DENIED |
| 数据持久化（PVC） | ✅ 是 | `/mnt/data` 可写，`master.key`/`objects` 落盘 |
| **自定义镜像交付**（`deploy/oas`） | ❌ 未完成 | 仓库 `401`，且容器内无 Docker |
| 不打断 OpenClaw 就能对外提供服务 | ❌ 当前不能 | Ingress 固定指向 18789 |

**一句话**：运行层（记忆的写、读、授权、审计）在 OAS 上已经完整可完成；交付层（把服务做成独立镜像/实例）还差 Harbor 凭证。

## 2. 验收环境

| 项 | Agent A | Agent B |
| --- | --- | --- |
| 智能体 | openclaw智能体 | memory-agent-b |
| 实例 | 7471ba31…（3C/10G） | 7327630e…（1C/2G） |
| 公网 | oas-26bkbmnf.chuizi.tech | oas-o2kqfw9k.chuizi.tech |
| 内网 IP | 172.19.84.168 | 172.19.239.18 |
| 角色 | 写方 | Memory 服务 + 读方 |

两个智能体同时在线：

![两个智能体](proof/oas-latest/01-agents.png)

## 3. 最新代码的验证

容器里无法 `git clone`（`github.com` 超时），改用可达的 `codeload.github.com` 拉取分支 tarball：

![最新代码测试](proof/oas-latest/02-latest-tests.png)

```
34:COPY deploy/oas/rootfs/ /     ← dc2c076 的修复已包含
ℹ tests 15
ℹ pass 15
ℹ fail 0
```

这说明 `deploy/oas` 的构建上下文修复已经进入分支，并且 MemoryKit 的 15 项验收在 OAS 的运行环境里（Ubuntu 24.04 / Node 24）全部通过。

## 4. 端到端流程

### 4.1 在 Agent B 上启动 Memory 服务

![服务启动](proof/oas-latest/03-service-on-b.png)

```
openclaw: stopped
{"ok":true,"store":"local","authMode":"dev","time":"2026-12-02T18:47:12.415Z"}
fd22:... 172.19.239.18
```

### 4.2 用户授权 Agent A 写入

![owner 授权](proof/oas-latest/04-owner-grant.png)

### 4.3 Agent A 跨容器写入

![A 写入](proof/oas-latest/05-agent-a-write.png)

```
[A] host=oas-26bkbmnf-69b74bc58b-5rx7d  peer=http://172.19.239.18:18789
[A] write -> {"id":"mem_a3c6c359f3c157a274f782b4","type":"mk.type.preference.travel",...}
```

### 4.4 Agent B 未授权时看不到

![B 未授权](proof/oas-latest/06-agent-b-denied.png)

```
[B] 未授权时列表: {"items":[],"total":0}
[B] travel 三态: mk.type.preference.travel=notDetermined
```

### 4.5 授权后 B 读到 A 的内容

![B 读取](proof/oas-latest/07-agent-b-read.png)

```
[B] 授权后列表: {... "agentId":"agent-a" ...} total=1
[B] 读取: {"content":"偏好高铁二等座，靠窗，周五晚出发","agentId":"agent-a"}
```

### 4.6 撤销后立即失效

![撤销](proof/oas-latest/08-agent-b-revoked.png)

```
{"revoked":true,"status":"notDetermined"}
[B] 撤销后列表: total=0
[B] 再按 id 读: MK_READ_NOT_AUTHORIZED
审计: write OK / read OK / revoke OK / read DENIED
```

## 5. 为什么自定义镜像还没完成

在 Agent B 容器内探测交付链路：

![交付链路探测](proof/oas-latest/09-image-path-probe.png)

```
[probe] harbor:  HTTP/1.1 401 Unauthorized
[probe] docker:  no docker in pod
```

- `deploy/oas/Dockerfile` 的 `FROM cis-hub-jinan-1.cmecloud.cn/oas-common/oas-common:0.0.8` 需要 Harbor 拉取凭证；
- 平台侧拉取镜像也需要控制台填写的仓库账号；
- 容器内没有 Docker，构建必须发生在平台之外（本机或 CI）。

因此「用一个自定义镜像创建独立的 Memory 服务智能体」这一步目前无法闭环，属于**凭证缺失**，不是代码或平台能力问题。

## 6. 运行形态的替代方案（已验证）

由于 Ingress 固定指向 18789，当前把 Memory 服务跑在 Agent B 的 18789 上，需要临时停掉该实例的 OpenClaw。验收后已恢复：

- `sudo oas-ctl start openclaw`
- 两个公网域名都回到 OpenClaw Control UI
- 临时文件与演示数据已清理

这只适合验收，不适合长期运行；长期方案仍应走自定义镜像（服务与 OpenClaw 分离）。

## 7. 本轮新增的操作经验

| 现象 | 结论 |
| --- | --- |
| `github.com` 在容器内超时 | 用 `codeload.github.com` 拉 tarball 代替 `git clone` |
| 长命令偶尔丢字符 / 触发翻译弹窗 | 用粘贴式输入（insertText），避免逐字输入 |
| `oas-ctl stop` 无权限 | 需要 `sudo` |
| `oas-ctl restart` 超时 | stop 标记未清除，应使用 `start` |
| 公网回环不通 | 跨 Agent 走 Pod 内网 IP |

## 8. 现场状态

- 两个智能体各 1 个运行中实例；
- Agent A 的 OpenClaw 全程未中断；
- Agent B 的 OpenClaw 已重启恢复；
- 未新增计费资源，未删除任何实例。