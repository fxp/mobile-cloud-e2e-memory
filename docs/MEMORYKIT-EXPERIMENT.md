# MemoryKit 实验记录

> 目标：在移动云上构建一个 HealthKit 风格的 Agent 记忆安全服务——记忆属于用户，Agent 在用户显式授权下按类型读写；同一手机号下的不同 Agent 共享用户记忆，但默认互相不可见。
>
> 环境：移动云 ECS，Ubuntu 22.04，2C2G / 40GB，systemd `ecloud-poc`。
>
> 最终结果：**7 套验收共 105 项通过**，MemoryKit 专项 21 项本地 + 17 项远程。

---

## 1. 起始基线

仓库里已经有两套相关实现：

- **v1 Memory**：手机号登录、私有/共享空间、AES-256-GCM 信封加密、登录后发 SpaceKey。
- **v2 Travel Vault**：设备持钥、Mac Keychain、Agent A 写 / Agent B 读、即时撤销。
- **MemoryKit v1**：HealthKit 风格的类型目录、按 `(Agent, 类型)` 的读写授权、owner/agent 双角色、审计日志。

MemoryKit 已有 15 项测试，核心语义已经正确：

- 类型是标准的一部分（`mk.type.*`）。
- 默认拒绝。
- 读写分离。
- 同一手机号下 Agent 共享 `user` 空间。
- 撤销即时生效。
- 审计落 JSONL。

但距离「可交付给用户体验的安全服务」还有 5 个缺口：

1. 没有 owner 可视化授权界面，只能调 API。
2. owner 看不到已注册 Agent 的名称/描述，只能看到裸 `agent_id`。
3. 可以给未注册 Agent 授权，产生孤儿 grant。
4. 没有「一键解绑某 Agent 全部类型」的入口。
5. 审计只能看最近 N 条，不能按 Agent/类型/动作/结果过滤。

---

## 2. 本次优化

| # | 优化 | 文件 | 验收 |
|---|---|---|---|
| 1 | Owner 授权控制台：登录、Agent × 类型矩阵、读写勾选、撤销全部、审计 | `lib/mk-console.html`、`lib/mk-console.js`、`server.js` | 截图 + 6 项新测试 |
| 2 | Agent 目录：owner 查看已注册 Agent 及授权摘要 | `server.js` `GET /v1/mk/agents` | 测试 2 |
| 3 | 未知 Agent 校验：未注册 `agent_id` 不能授权/解绑 | `server.js` | 测试 3、6 |
| 4 | 一键解绑：撤销某 Agent 的全部类型授权 | `lib/memorykit.js` `revokeAgent`、`DELETE /v1/mk/agents/:id/grants` | 测试 4 |
| 5 | 审计过滤：`agent_id` / `type` / `action` / `result` | `lib/memorykit.js` `AuditLog.tail`、`GET /v1/mk/audit` | 测试 5 |

新增接口：

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/v1/mk/console` | 公开页面 | owner 授权控制台 |
| GET | `/v1/mk/agents` | owner | 已注册 Agent + 授权摘要 |
| DELETE | `/v1/mk/agents/:agentId/grants` | owner | 撤销该 Agent 全部授权 |
| GET | `/v1/mk/audit?agent_id=&type=&action=&result=` | owner | 审计过滤 |

---

## 3. 实验过程

### 3.1 代码修改

1. `lib/memorykit.js`
   - `AuditLog.tail(limit, filter)` 支持过滤。
   - 新增 `revokeAgent({ userId, agentId })`，写入 `revoke_agent` 审计。
   - `audit()` 支持对象参数。
2. `server.js`
   - 引入 `agents` 和 `mkConsoleHtml`。
   - 新增控制台路由、Agent 目录、解绑路由。
   - 授权前校验 `agents[agent_id]`，未知 Agent 返回 `400 MK_UNKNOWN_AGENT`。
   - 审计路由解析过滤参数。
3. `lib/mk-console.html` / `lib/mk-console.js`
   - 单页控制台，无外部依赖。
   - owner 登录后拉取类型、Agent、审计。
   - 勾选读/写即调用 `PUT /v1/mk/grants`。
   - 撤销全部调用 `DELETE /v1/mk/agents/:id/grants`。
   - 审计按 Agent/动作过滤。
4. `test/memorykit-console.test.js`
   - 新增 6 项测试。
5. `test/memorykit-remote.js`
   - 新增 17 项远程验收，覆盖 owner/agent、默认拒绝、跨 Agent 读取、只读不能写/删、撤销、解绑、审计过滤。

### 3.2 部署到移动云 ECS

```bash
# 同步代码（保留 data/ 和 .env）
tar czf - -C . --exclude='node_modules' --exclude='data' --exclude='.env' --exclude='.git' . \
  | ssh root@<ECS_PUBLIC_IP> "tar xzf - -C /opt/ecloud-poc"

cd /opt/ecloud-poc
npm ci --omit=dev
systemctl restart ecloud-poc
systemctl is-active ecloud-poc
curl -s http://127.0.0.1:8787/health
```

结果：

```text
active
{"ok":true,"store":"local","authMode":"dev"}
```

### 3.3 验收

| 套件 | 命令 | 结果 |
|---|---|---|
| v1 本地 | `npm test` | 12 passed |
| v1 远程 HTTP | `npm run test:remote` | 18 passed |
| v1 Agent 解密 | `npm run test:agent-decrypt` | 13 passed |
| 号码认证适配器 | `npm run test:mobilecloud` | 6 passed |
| MemoryKit 本地 | `npm run test:memorykit` | **21 passed** |
| MemoryKit 远程 | `npm run test:memorykit:remote` | **17 passed** |
| Travel Vault | `npm run test:travel` | 10 passed |
| Cloud Agent | `npm run test:cloud-agent` | 8 passed |
| **合计** | | **105 项通过** |

MemoryKit 本地输出（节选）：

```text
# tests 21
# pass 21
# fail 0
```

MemoryKit 远程输出（节选）：

```text
PASS: owner 控制台可访问
PASS: 默认拒绝：A 初始全部 notDetermined
PASS: A 获得 write 后写入成功
PASS: B 获得 read 后能看到 A 写的同用户记忆
PASS: 只读授权不能写
PASS: 只读授权不能删
PASS: 撤销后 B 立即不可读
PASS: owner 可一键撤销 A 全部授权
PASS: 未注册 Agent 授权被拒绝
PASS: 审计可按 Agent + 动作过滤
RESULT: 17 passed, 0 failed
```

### 3.4 授权控制台截图

![MemoryKit owner 控制台](proof/memorykit-console.png)

截图展示了：

- 同一用户下两个 Agent（agent-a / agent-b）。
- Agent A 对「出行偏好」只有 **写** 权限（读未勾选）。
- Agent B 对「出行偏好」只有 **读** 权限（写未勾选）。
- 每种类型带敏感度标签（high / medium / low）。
- 审计区展示 grant / read / write / revoke / revoke_agent 及 OK/DENIED。
- 右上角用户哈希已替换为 `<USER_ID_HASH>`。

### 3.5 落盘无明文

在 ECS 上搜索远程测试写入的明文：

```text
NO_PLAINTEXT
```

密文对象（已脱敏）：

```json
{"v":1,"alg":"A256GCM",
 "aad":{"u":"<USER_ID_HASH>","s":"user","m":"<MEMORY_ID>","v":1},
 "iv":"...","tag":"...","data":"...",
 "meta":{"schema":"memorykit/v1","type":"mk.type.preference.travel",
         "sensitivity":"medium","agentId":"agent-a"}}
```

审计尾部：

```json
{"at":"...","userId":"<USER_ID_HASH>","agentId":"agent-b","action":"read","type":"mk.type.preference.travel","result":"DENIED"}
{"at":"...","userId":"<USER_ID_HASH>","agentId":"agent-b","action":"list","type":"mk.type.preference.travel","result":"DENIED"}
{"at":"...","userId":"<USER_ID_HASH>","agentId":"agent-a","actor":"owner","action":"revoke_agent","result":"OK"}
```

---

## 4. 遇到的问题与处理

| 问题 | 处理 |
|---|---|
| 未注册 Agent 也能生成 grant | 服务端校验 `agents[agent_id]`，返回 `MK_UNKNOWN_AGENT` |
| 没有 owner UI | 新增单页控制台，复用现有 API，CSP 只允许 self + inline |
| 审计过滤在尾部切片后过滤会漏记录 | 先读全量、过滤、再取最后 N 条 |
| 控制台显示用户哈希 | 截图前替换为 `<USER_ID_HASH>` |
| 部署覆盖 data/.env | tar 排除 `data`、`.env`，只覆盖代码 |
| 旧 v1 测试回归 | 全量跑 105 项，全部通过 |

---

## 5. 证据文件

```text
docs/proof/memorykit-local.txt     # MemoryKit 本地 21 项
docs/proof/memorykit-remote.txt    # ECS 本机远程 17 项
docs/proof/memorykit-tunnel.txt    # Mac 经 SSH 隧道 17 项
docs/proof/memorykit-at-rest.txt   # 服务/NO_PLAINTEXT/密文/审计
docs/proof/memorykit-console.png   # owner 控制台截图
```

---

## 6. 结论

MemoryKit 从「有正确授权语义的 API」升级成「用户可操作的授权服务」：

- 用户能在控制台看到每个 Agent 对每类记忆的读/写状态。
- 默认拒绝、读写分离、撤销即时生效仍然成立。
- 未注册 Agent、越权读写、撤销后访问都返回明确错误。
- 审计可按 Agent/动作过滤，能回答「谁在什么时候读了我的什么」。
- 105 项回归全部通过，部署在移动云 ECS 上可复现。

详细设计与安全边界见 [MEMORYKIT-REPORT.md](MEMORYKIT-REPORT.md)。