# 端到端验收

## v2 出行偏好

在仓库根目录运行 `npm run test:travel`。9 个场景覆盖 A 仅写、B 仅读、跨会话自动召回、撤销生效、更新与重试、密文链路等。界面实测使用 macOS 钥匙串；自动化检查记录了 13 次 HTTP 请求、6 个落盘对象，合成明文标记命中 0。移动云 v2 分机验收需要对照目标 ECS 的服务日志与同一轮设备操作。[本机实测素材](TEST-JOURNAL.md) · [移动云现场验收步骤](MOBILE-CLOUD-V2.md#3-在目标-ecs-上验收)

### 云端助手 C

`npm run test:cloud-agent` 验证独立配对、设备侧受限使用、在途撤销、存储中断、凭证轮换及快速提交。真实移动云验收使用两台 ECS 分别运行 C 和密文 relay，Mac 运行 Vault。[现场测试矩阵](MOBILE-CLOUD-AGENT-E2E.md) · [本地 VM 回执证据](proof/cloud-agent-vm.txt)

## v1 既有 ECS 实验

> 目标：证明「手机号登录 → Agent 绑定 → 空间隔离 → Memory 加密写入 → 登录后解密 → 登出失效 → 密文落盘 → 重启后仍可解密」整条链路在移动云 ECS 上跑通。

---

## 1. 部署拓扑

```
[客户端 / Agent]
   │  HTTPS / SSH 隧道
   ▼
[移动云 ECS  Ubuntu 22.04  2C2G  <ECS_PUBLIC_IP>]
   │
   ├─ Node 20 + systemd: ecloud-poc
   │
   ├─ Auth Service（dev 手机号验证码 / 移动云号码认证适配器）
   │    └─ 签发短期 token（sub/agent/sid/scope/exp）
   │
   ├─ Key Service
   │    └─ 校验 token + 会话 + 空间权限后，发放 SpaceKey
   │
   ├─ Memory Service
   │    ├─ AES-256-GCM 信封加密
   │    └─ 私有空间 / 共享空间访问控制
   │
   └─ Storage
        └─ /opt/ecloud-poc/data（40GB 云盘，落盘只有密文）
```

---

## 2. 密钥层级

```
MK（/opt/ecloud-poc/data/master.key，0600）
 └─ UMK      = HKDF(MK, "umk:" + userId)
     └─ SpaceKey = HKDF(UMK, "space:" + spaceId)
         └─ ItemKey  = HKDF(SpaceKey, "item:" + memoryId)
             └─ AES-256-GCM(plaintext, AAD={u,s,m,v:1})
```

- `private:agent-a` / `private:agent-b`：每个 Agent 独立 SpaceKey。
- `shared:demo`：显式授权后共享。
- Key Service 只发 SpaceKey，ItemKey 由 Agent 本地派生。

---

## 3. 三套验收与结果

### 3.1 本地全链路（进程内）

```bash
cd /opt/ecloud-poc
npm run demo
```

结果：

```text
12 checks passed (store=local)
```

覆盖：登录、错误验证码、写私有、读私有、列表、跨 Agent 403、共享空间、登出失效、磁盘无明文。

### 3.2 远程 HTTP 全链路

```bash
npm run demo:remote -- http://127.0.0.1:8787
```

结果：

```text
RESULT: 18 passed, 0 failed
```

覆盖：

- 健康检查
- A/B 同一手机号登录
- A 写私有 Memory
- A 登录后解密读取
- 列表不泄露明文
- B 读/列 A 私有空间 → 403
- A 写共享空间，B 读
- B 写共享空间，A 读
- 篡改 token → 401
- A 登出 → token 立即失效
- B 会话不受 A 登出影响
- A 重新登录后仍能解密旧 Memory

### 3.3 号码认证适配器（mock 上游）

```bash
npm run demo:mobilecloud
```

结果：

```text
RESULT: 6 passed, 0 failed
```

覆盖：

- 前端只传 `phone_token`，服务端调用换号上游
- 同一手机号映射到同一 userId
- 无效 token → 401
- 缺少 token → 401
- 登录后写入/读取 Memory

> 这是用本地 mock 模拟运营商换号服务；真实移动云号码认证只需把 `PHONE_AUTH_URL` 换成真实换号接口。

### 3.4 Agent 侧解密（Key Service）

```bash
npm run demo:agent-decrypt -- http://127.0.0.1:8787
```

结果：

```text
RESULT: 13 passed, 0 failed
```

覆盖：

- A 登录
- A 申请 `private:agent-a` 的 SpaceKey（32 字节）
- A 拉取密文记录
- A 用 SpaceKey 派生 ItemKey，本地解密成功
- 密文记录不含明文
- B 申请 A 私有空间密钥 → 403
- B 拉取 A 私有空间密文 → 403
- 篡改 token 申请密钥 → 401
- B 可申请共享空间密钥
- A 登出后无法再申请密钥

---

## 4. 落盘无明文

在 ECS 上执行：

```bash
grep -R "E2E_SECRET_2026_1796228127422" /opt/ecloud-poc/data \
  && echo FOUND_PLAINTEXT || echo NO_PLAINTEXT
```

输出：

```text
NO_PLAINTEXT
```

密文对象示例：

```json
{"v":1,"alg":"A256GCM",
 "aad":{"u":"<USER_ID_HASH>","s":"private:agent-a","m":"<MEMORY_ID>","v":1},
 "iv":"+ZsWFyzD+I1UWvPW",
 "tag":"osJ75HHxmqsttd3CK5jdCw==",
 "data":"D88rjCsp9iHdtCgNKfg+B1fXfJawLT9cjuOP9ek=",
 "meta":{"createdAt":"...","agentId":"agent-a","bytes":29,"tags":["e2e"]}}
```

磁盘上只有 `iv/tag/data/aad/meta`，没有 `content`。

---

## 5. 重启后数据仍可解密

```bash
systemctl restart ecloud-poc
sleep 2
systemctl is-active ecloud-poc
# active

# 重新登录并读取旧 Memory
TOKEN=$(curl -s http://127.0.0.1:8787/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"agent_id":"agent-a","phone":"13800138000","code":"123456"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')

curl -s "http://127.0.0.1:8787/v1/memory/<MEMORY_ID>?space=private%3Aagent-a" \
  -H "Authorization: Bearer $TOKEN"
```

输出：

```json
{"id":"<MEMORY_ID>","space":"private:agent-a",
 "content":"E2E_SECRET_2026_1796228127422","createdAt":"...","agentId":"agent-a","tags":["e2e"]}
```

说明：master key 和密文都在持久化云盘上，服务重启不影响解密。

---

## 6. 当前真实边界

| 能力 | 状态 | 说明 |
|---|---|---|
| 手机号登录 | **dev 验证码** | `AUTH_MODE=dev`，用于本地/远程验收 |
| 移动云号码认证 | **适配器已用 mock 验证** | 真实取号需应用报备 + 商务开通，换 `PHONE_AUTH_URL` 即可 |
| 统一 token | 已实现 | 自定义 HS256 token，含 sub/agent/sid/scope/exp |
| Agent 注册表 | 已实现 | `data/agents.json`，私有/共享空间授权 |
| Key Service | 已实现（POC） | 登录 + 空间权限后发放 SpaceKey |
| Memory 加密 | 已实现 | AES-256-GCM + AAD 绑定 |
| 密文存储 | 已实现 | ECS 本地云盘；EOS 适配器已写但个人账号不可订购 |
| KMS | 未启用 | 未订购；当前用本地 master.key |
| systemd 常驻 | 已实现 | `ecloud-poc.service` |
| 审计/限流/TLS | 未实现 | 生产化待补 |

---

## 7. 复现命令

```bash
# 本地
cd ecloud-poc
npm run init
npm run demo
npm run demo:remote -- http://127.0.0.1:8787
npm run demo:agent-decrypt -- http://127.0.0.1:8787
npm run demo:mobilecloud

# 服务器
ssh -i ~/.ssh/ecloud_rsa root@<ECS_PUBLIC_IP>
cd /opt/ecloud-poc
systemctl status ecloud-poc --no-pager
curl -s http://127.0.0.1:8787/health
```

---

## 8. 结论

在移动云 ECS（Ubuntu 22.04 / 2C2G / 40GB）上，完整链路已跑通并用四套测试验证：

- 12 项本地检查
- 18 项远程 HTTP 检查
- 13 项 Agent 侧解密检查
- 6 项号码认证适配器检查（mock 上游）

合计 **49 项全部通过**。

真实移动云号码认证、EOS、KMS 因账号类型/商务报备限制未接入，但对应适配器和接口边界已留好；换成真实服务只需改环境变量或替换适配器实现。
