# MemoryKit：Agent 记忆的统一标准（v1）

Agent 可以主动唤起 Android MemoryKit 申请访问某一类记忆，用户确认后返回助手。[授权操作和 SDK 接口](AGENT-CONSENT.md)

> 参照 Apple HealthKit 的「对象类型 + 按类型授权」模型，把 Agent 记忆抽象成**属于用户**的结构化对象，并让用户按类型决定哪个 Agent 能读、哪个能写。
>
> 实现见 [`lib/memorykit.js`](../lib/memorykit.js)，验收见 [`test/memorykit.test.js`](../test/memorykit.test.js)，可运行演示见 [`examples/memorykit-demo.sh`](../examples/memorykit-demo.sh)。

授权 App 的启动方式、配对、手机接入和实测操作见[用户手册](MEMORYKIT-APP.md)。

## 1. 为什么照搬 HealthKit

HealthKit 解决的是同一个问题：多个 App 都要读写用户的健康数据，用户必须能精细控制「谁能读、谁能写、读到哪一类」。Agent 记忆面临的局面完全一样——出行助手、客服、工作助手都要记东西，但用户不希望客服看到身份资料。

因此直接沿用它的四个核心决定：

1. **数据属于用户，不属于 App。** Agent 是数据源，不是数据所有者。
2. **类型是第一等公民。** 没有类型就没有可授权的粒度。
3. **授权按 (App, 类型) 二元组。** 读与写分开，默认拒绝。
4. **撤销即时生效。** 用户改完开关，下一次请求就按新规则执行。

## 2. 概念对照

| HealthKit | MemoryKit | 说明 |
| --- | --- | --- |
| `HKObjectType` | `MKMemoryType`（`mk.type.*`） | 记忆的分类，标准统一维护 |
| `HKSample` | `MKMemoryRecord` | 一条记忆对象 |
| `HKSource`（App） | Agent（手机号认证登录） | 写入方与身份 |
| Health App / 用户 | owner 会话 | 只能授权，不能读写内容 |
| `sharingAuthorized` | `grant.write = true` | 允许写入 |
| `authorizationStatus(for:)` | `GET /v1/mk/status` | 三态：authorized / denied / notDetermined |
| Revoke in Health | `DELETE /v1/mk/grants` | 立即生效 |
| `HKMetadataKey*` | `meta.tags` / `meta.metadata` | 检索与溯源 |
| Anchored query | 按类型列举（v1 简化为全量+排序） | 后续可加锚点分页 |

## 3. 类型标识

命名规则：`mk.type.<domain>.<name>`，小写、点分隔、由标准注册，Agent 不能自造（未注册返回 `400 MK_UNKNOWN_TYPE`）。

v1 目录（`GET /v1/mk/types`）：

| 类型 | 名称 | 类别 | 敏感度 |
| --- | --- | --- | --- |
| `mk.type.profile.identity` | 身份资料 | profile | high |
| `mk.type.profile.contact` | 联系方式 | profile | high |
| `mk.type.preference.travel` | 出行偏好 | preference | medium |
| `mk.type.preference.food` | 饮食偏好 | preference | medium |
| `mk.type.preference.communication` | 沟通偏好 | preference | low |
| `mk.type.context.project` | 项目上下文 | context | medium |
| `mk.type.context.schedule` | 日程安排 | context | high |
| `mk.type.activity.web` | 浏览与操作记录 | activity | high |
| `mk.type.health.measurement` | 健康指标 | health | high（预留） |

`sensitivity` 只用于授权界面的风险提示与排序，**不参与鉴权**——鉴权只看显式 grant。

## 4. 记录模型

新写入的记录使用 [`memorykit/2` 明文 schema](MEMORY-SCHEMA-RESEARCH.md)，将正文与来源、证据、时间和可选置信度一起加密。旧的 `memorykit/v1` 正文记录仍可读取。`GET /v1/mk/schema` 提供可机读 JSON Schema，`GET /v1/mk/types` 的 `recordSchema` 指向当前写入版本；`schema: memorykit/v1` 仍表示类型目录版本。

以下是历史 v1 存储对象示意（落盘即密文，`meta` 为明文元数据）：

```json
{
  "v": 1,
  "alg": "A256GCM",
  "aad": { "u": "u_...", "s": "user", "m": "mem_...", "v": 1 },
  "iv": "...", "tag": "...", "data": "...",
  "meta": {
    "schema": "memorykit/v1",
    "type": "mk.type.preference.travel",
    "sensitivity": "medium",
    "agentId": "agent-a",
    "bytes": 96,
    "tags": ["rail"],
    "metadata": {},
    "createdAt": "2026-12-02T18:12:15.195Z"
  }
}
```

要点：

- **空间固定为 `user`**：同一 `userId`（手机号哈希）下所有 Agent 共用一份记忆库，跨 Agent 访问因此成为可能。
- 密钥层级沿用 v1：`MK → UMK(userId) → SpaceKey("user") → ItemKey(memoryId)`，AAD 绑定 `user/space/memory`，密文不可跨用户或跨空间搬运。
- `meta.type` 与 `meta.tags` 是明文（用于服务端过滤），**内容本身永远加密**。若连类型都不愿暴露，需要把类型也放进密文并全量下发——v1 不做。

## 5. 授权模型

### 5.1 记录

```json
{
  "<userId>": {
    "<agentId>": {
      "mk.type.preference.travel": {
        "read": true,
        "write": false,
        "grantedAt": "2026-12-02T18:12:15.368Z",
        "updatedAt": "2026-12-02T18:12:15.368Z",
        "expiresAt": null
      }
    }
  }
}
```

### 5.2 三态

| 状态 | 条件 | 行为 |
| --- | --- | --- |
| `notDetermined` | 无记录 / 已过期 | 读、写都拒绝；列表中不可见 |
| `denied` | 有记录但 read 与 write 均为 false | 同上，但用户已明确拒绝 |
| `authorized` | read 或 write 为 true | 按具体位执行 |

### 5.3 规则

1. **默认拒绝**：新 Agent 接入不做任何事，看不到任何类型。
2. **读、写分离**：`write=true` 不代表能读回自己写的（HealthKit 的 share 与 read 同样独立）。这一点在验收里专门测了。
3. **只有 owner 能改授权**：Agent 调 `PUT /v1/mk/grants` 返回 403。
4. **撤销即时生效**：下一次请求就按新规则，无需等缓存过期（无缓存）。
5. **可带过期时间**：`expires_in` 秒；到期后自动回到 `notDetermined`。
6. **授权粒度 = 类型**，不是单条记录。需要「只共享某一条」时，用更细的类型（如 `mk.type.context.project` 再拆域）而不是按 id 授权——这与 HealthKit 一致，避免出现无法枚举的授权集合。

### 5.4 为什么不做「按记录授权」

按记录授权会让「用户到底授权了什么」无法被枚举、无法被审计，也无法在列表接口里高效过滤。HealthKit 用类型解决同一问题，这里沿用。示例中的「选择性授权某部分」= 选择类型子集。

## 6. 端到端流程

```
用户(手机号)                 Memory 服务                       Agent A / B
    |                             |                                 |
    |-- owner login ------------->|  签发 owner 会话（只授权）        |
    |                             |                                 |
    |                             |<-- agent login (同一手机号) -----|
    |                             |    userId = H(phone)            |
    |-- PUT grants(A, travel, w) ->|                                 |
    |                             |<-- POST /v1/mk/memories --------| A 写
    |                             |   校验 write，加密落盘           |
    |                             |                                 |
    |                             |<-- GET /v1/mk/memories ---------| B 列
    |                             |   过滤未授权类型 → 空            |
    |-- PUT grants(B, travel, r) ->|                                 |
    |                             |<-- GET /v1/mk/memories ---------| B 列
    |                             |   命中 travel → 返回密文并解密   |
    |-- DELETE grants(B, travel) ->|                                 |
    |                             |<-- GET /v1/mk/memories ---------| B 列 → 空
```

关键点：**Agent 之间从不直接通信**，全部经过 Memory 服务；服务是唯一的策略执行点（PDP + PEP）。

## 7. HTTP 接口

| 方法 | 路径 | 角色 | 说明 |
| --- | --- | --- | --- |
| POST | `/v1/owner/login` | 匿名 | 手机号 + 验证码 → owner 会话 |
| GET | `/v1/mk/console` | 公开页面 | owner 授权控制台（v1.1） |
| GET | `/v1/mk/types` | 任意登录 | 类型目录（标准） |
| GET | `/v1/mk/status` | Agent | 自己的三态授权 |
| GET | `/v1/mk/agents` | owner | 已注册 Agent + 授权摘要（v1.1） |
| GET | `/v1/mk/grants?agent_id=` | owner | 查看某 Agent（或全部）授权 |
| PATCH | `/v1/mk/grants` | owner | 修改单项读取或写入权限，保留另一项和原有效期 |
| PUT | `/v1/mk/grants` | owner | `{agent_id,type,read,write,expires_in}` |
| DELETE | `/v1/mk/grants` | owner | `{agent_id,type}` 撤销 |
| DELETE | `/v1/mk/agents/:agentId/grants` | owner | 撤销该 Agent 全部授权（v1.1） |
| GET | `/v1/mk/schema` | 任意登录 | 当前明文记录的 JSON Schema |
| POST | `/v1/mk/memories` | Agent | `{type,content,tags,metadata,annotations}` → 201 |
| GET | `/v1/mk/memories?type=` | Agent | 仅返回已授权类型 |
| GET | `/v1/mk/memories/:id` | Agent | 需该类型 read |
| DELETE | `/v1/mk/memories/:id` | Agent | 需该类型 write |
| GET | `/v1/mk/audit?agent_id=&type=&action=&result=&limit=` | owner | 访问与授权审计（v1.1 支持过滤） |

错误码：`MK_UNKNOWN_TYPE`(400)、`MK_UNKNOWN_AGENT`(400)、`MK_EMPTY_CONTENT`(400)、`MK_TOO_LARGE`(413)、`MK_READ_NOT_AUTHORIZED`(403)、`MK_WRITE_NOT_AUTHORIZED`(403)、`MK_NOT_FOUND`(404)、`MK_INVALID_ID`(400)。

## 8. 审计

每次授权变更、每次读/写/删（含被拒绝的）都追加到 `memorykit-audit.jsonl`：

```json
{"at":"2026-12-02T18:12:15.368Z","userId":"u_...","agentId":"agent-b","actor":"owner","action":"grant","type":"mk.type.preference.travel","read":true,"write":false,"result":"OK"}
```

`result` 为 `OK` / `DENIED` / `NOOP`。用户可在 `GET /v1/mk/audit` 查看，用于回答「谁在什么时候读了我的什么」。

## 9. 安全边界（诚实版）

**已保护**

- 记忆内容静态加密（AES-256-GCM），磁盘/对象存储上无明文。
- 跨用户隔离由密钥层级 + 存储键双重保证。
- 未授权类型在列表与详情都取不到（含枚举 id 的情况）。
- 授权与访问可审计。

**未保护**

- 服务端持有 MK，可解密——**不是严格 E2EE**（与 v1 的定位一致）。
- 撤销只阻止后续访问；已被取走的明文无法远程擦除。
- `meta.type` / `tags` / `agentId` 明文可见。
- 没有速率限制与异常检测；`MK_READ_NOT_AUTHORIZED` 用 403 明示，生产可改为 404 以避免存在性泄露。

## 10. v1.1 优化

在 v1 的授权语义之上，补了 5 个可交付能力：

1. **Owner 控制台**：`/v1/mk/console`，可视化 Agent × 类型矩阵，读/写独立开关，一键撤销全部，审计过滤。
2. **Agent 目录**：`GET /v1/mk/agents`，owner 能看到已注册 Agent 的名称/scopes/授权摘要。
3. **未注册 Agent 校验**：给不存在的 `agent_id` 授权/解绑返回 `400 MK_UNKNOWN_AGENT`。
4. **一键解绑**：`DELETE /v1/mk/agents/:agentId/grants`，撤销该 Agent 的全部类型授权并写 `revoke_agent` 审计。
5. **审计过滤**：`GET /v1/mk/audit?agent_id=&type=&action=&result=`，先过滤再取最后 N 条。

验收：

```text
npm run test:memorykit          # 本机授权回归
npm run test:memorykit:remote   # 17 passed（部署后远程）
```

[本地及 HTTP 验收命令](../CONTRIBUTING.md)

## 11. 版本与演进

- 类型目录保持 `schema: memorykit/v1`；新记录为 `memorykit/2`，同一存储和密钥派生可读取旧记录。详见[标注研究与字段契约](MEMORY-SCHEMA-RESEARCH.md)。
- 待办：锚点分页与增量同步、订阅/回调（对应 HKObserverQuery）、按标签的二级过滤、授权代际（grant revision）与设备级撤销、把 `meta.type` 一并加密。
