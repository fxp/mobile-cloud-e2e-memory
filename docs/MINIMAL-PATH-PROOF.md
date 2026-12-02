# 最小通路可行性证明

> 结论：在移动云 ECS（Ubuntu 22.04 / 2C2G / 40GB）上，「手机号登录 → Agent 隔离 → Memory 加密写入 → 登录后发放密钥 → Agent 本地解密 → 登出失效」已经跑通。
>
> 证据：四套验收共 **49 项全部通过**；密文落盘无明文；服务重启后仍能解密。

---

## 1. 证明环境

| 项 | 值 |
|---|---|
| 云平台 | 移动云 |
| 资源 | ECS，2 vCPU / 2 GB / 40 GB |
| 系统 | Ubuntu 22.04 64位 |
| 运行时 | Node.js 20 |
| 服务 | systemd `ecloud-poc`，监听 `127.0.0.1:8787` |
| 访问 | SSH 隧道（未对公网开放 8787） |
| 存储 | ECS 本地云盘，应用层 AES-256-GCM 信封加密 |

> 截图和命令输出中的账号、公网 IP、实例 ID、用户哈希均已替换为占位符。

---

## 2. 证明一：四套验收 49 项全部通过

![四套验收 49 项](proof/tests.png)

| 套件 | 命令 | 结果 |
|---|---|---|
| 本地全链路 | `npm test` | **12 passed** |
| 远程 HTTP 全链路 | `npm run test:remote` | **18 passed, 0 failed** |
| Agent 侧解密 | `npm run test:agent-decrypt` | **13 passed, 0 failed** |
| 号码认证适配器 | `npm run test:mobilecloud` | **6 passed, 0 failed** |
| **合计** | | **49 项全部通过** |

关键断言：

- A/B 同一手机号登录，userId 一致。
- A 写私有 Memory，A 登录后可解密读取。
- B 读/列 A 的 `private:agent-a` → **403**。
- A 写 `shared:demo`，B 可读；B 写，A 可读。
- 篡改 token → **401**。
- A 登出后旧 token 立即 **401**。
- B 的会话不受 A 登出影响。
- A 重新登录后仍能解密旧 Memory。
- A 申请 `private:agent-a` 的 SpaceKey → 32 字节。
- A 用 SpaceKey 派生 ItemKey 本地解密成功。
- B 申请 A 的 SpaceKey / 拉取 A 的密文 → **403**。
- A 登出后无法再申请密钥。

---

## 3. 证明二：服务运行、落盘无明文、重启后可解密

![运行时证明](proof/runtime.png)

实际输出（已脱敏）：

```text
== service
active

== health
{"ok":true,"store":"local","authMode":"dev","time":"..."}

== at rest
NO_PLAINTEXT

== ciphertext
{"v":1,"alg":"A256GCM",
 "aad":{"u":"<USER_ID_HASH>","s":"private:agent-a","m":"<MEMORY_ID>","v":1},
 "iv":"...","tag":"...","data":"...",
 "meta":{"createdAt":"...","agentId":"agent-a","bytes":...}}

== restart
active

== relogin read
{"id":"<MEMORY_ID>","space":"private:agent-a",
 "content":"<TEST_SECRET>","agentId":"agent-a","tags":["e2e"]}
```

证明点：

1. 服务由 systemd 常驻，健康检查返回 `ok: true`。
2. 用测试明文 secret 在数据目录中搜索 → **NO_PLAINTEXT**。
3. 磁盘上的对象只有 `iv / tag / data / aad / meta`，没有 `content`。
4. 重启服务后重新登录，同一条 Memory 仍能解密 → master key 和密文持久化正常。

---

## 4. 证明三：Agent 只有登录后才能拿到 Key

`test/e2e-agent-decrypt.js` 的流程：

```text
A 登录
  -> POST /v1/keys/space (private:agent-a)
  -> 200, SpaceKey = 32 bytes
  -> GET /v1/memory/:id/ciphertext
  -> Agent 本地 HKDF 派生 ItemKey
  -> AES-256-GCM 解密成功

B 登录（同一用户）
  -> POST /v1/keys/space (private:agent-a) -> 403
  -> GET /v1/memory/:id/ciphertext       -> 403

A 登出
  -> POST /v1/keys/space -> 401
```

对应 PASS 行（节选）：

```text
PASS: A 登录后申请到 SpaceKey
PASS: A 拉取到密文记录
PASS: A 用 SpaceKey 本地解密成功
PASS: 密文记录不含明文
PASS: B 申请 A 私有空间密钥被拒绝
PASS: B 拉取 A 私有空间密文被拒绝
PASS: A 登出后无法再申请密钥
```

---

## 5. 证明四：号码认证适配器可替换

`test/e2e-mobilecloud.js` 用本地 mock 模拟运营商换号服务：

```text
POST /v1/auth/login { agent_id, phone_token }
  -> 服务端 POST PHONE_AUTH_URL { token }
  -> 上游返回 { phone }
  -> 服务端签发 token
  -> 写/读 Memory 成功
```

对应 PASS 行：

```text
PASS: 号码认证 token 换号登录
PASS: 同一手机号映射到同一 userId
PASS: 无效号码认证 token 被拒绝
PASS: 缺少 token 被拒绝
PASS: 登录后写入 Memory
PASS: 登录后读取并解密 Memory
```

> 真实移动云号码认证只需把 `PHONE_AUTH_URL` 换成真实换号接口；应用报备和商务开通是外部前置条件。

---

## 6. 复现命令

在服务器或本地服务已启动的前提下：

```bash
cd /opt/ecloud-poc   # 或本地仓库目录

npm test
npm run test:remote
npm run test:agent-decrypt
npm run test:mobilecloud

systemctl is-active ecloud-poc
curl -s http://127.0.0.1:8787/health
```

落盘检查：

```bash
grep -R "<测试明文>" /opt/ecloud-poc/data && echo FOUND || echo NO_PLAINTEXT
```

---

## 7. 这份证明没有覆盖什么

- **不是严格 E2EE**：服务端持有 MK，服务端读取接口可以解密；准确说法是「服务端信封加密 + 登录后受控密钥释放」。
- **真实号码认证未接**：当前是 dev OTP + mock 适配器；真实取号需要应用报备/商务开通。
- **移动云 EOS/MySQL/KMS 未接**：个人/互联网账号受限；当前用 ECS 本地云盘。
- **生产加固未做**：无 TLS/WAF、审计、限流、Redis 会话、密钥轮转、备份/多可用区。

这些差距的详细分析见 [GAP-ANALYSIS.md](GAP-ANALYSIS.md)。

---

## 8. 证据文件

```
docs/proof/tests.png        # 四套验收截图
docs/proof/runtime.png      # 服务/落盘/重启截图
docs/proof/local.txt        # 本地 12 项原始输出
docs/proof/remote.txt       # 远程 18 项原始输出
docs/proof/agent-decrypt.txt# Agent 解密 13 项原始输出
docs/proof/mobilecloud.txt  # 号码认证 6 项原始输出
docs/proof/runtime.txt      # 运行时/落盘/重启原始输出
```