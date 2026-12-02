# 实验记录：移动云 Agent Memory 最小通路

> 实验时间：北京时间 2026-12-02 23:43 — 2026-12-03 00:19
> 实验目标：在移动云上跑通「手机号登录 → Agent 隔离 → Memory 加密存储 → 登录后解密」完整链路。
> 最终结果：**四套验收 49 项全部通过**。

---

## 1. 实验环境

| 项 | 值 |
|---|---|
| 云平台 | 移动云 |
| 账号 | `<ACCOUNT_ID>`（已实名，余额 ¥300） |
| 资源池 | 华北-北京3（`CIDC-RP-29`） |
| 实例 | `<INSTANCE_NAME>` / `<INSTANCE_ID>` |
| 规格 | 通用型 `s4.large.1`，2C2G，40GB 系统盘 |
| 公网 IP | `<ECS_PUBLIC_IP>`（1Mbps EIP） |
| 系统 | Ubuntu 22.04 64位（由 BC-Linux 重装而来） |
| 运行时 | Node.js v20.20.2 / npm 10.8.2 |
| 服务 | systemd `ecloud-poc`，监听 `127.0.0.1:8787` |
| 访问方式 | SSH 隧道 `-L 8787:127.0.0.1:8787` |
| 代码位置 | 本地 `ecloud-poc/`，服务器 `/opt/ecloud-poc/` |

---

## 2. 实验过程时间线

### 2.1 资源开通

| 时间 | 动作 | 结果 |
|---|---|---|
| 23:43 | 首次提交 ECS 订单，自动创建默认 VPC | `vpc_default` 创建成功 |
| 23:50 | ECS 创建成功 | `<INSTANCE_NAME>` 运行中 |
| 23:50 | 公网 IP 绑定 | `<ECS_PUBLIC_IP> / 1Mbps` |
| 23:53 | 重置 root 密码 | 需要短信验证，用户配合完成 |
| 23:56 | 导入 RSA 2048 公钥 | 密钥对 `macdeploy` 创建成功 |
| 23:58 | 绑定密钥对到实例 | 成功 |

### 2.2 登录与 SSH 排障

| 时间 | 动作 | 结果 |
|---|---|---|
| 23:58 | 尝试 SSH（BC-Linux） | `kex_exchange_identification: Connection closed` |
| 00:00 | 重启实例 | 仍然被断开 |
| 00:02 | 重装操作系统为 Ubuntu 22.04 | 成功，绑定 `macdeploy` |
| 00:05 | 再次 SSH | 仍然被断开 |
| 00:07 | 检查安全组规则 | 默认入向只允许同安全组 |
| 00:08 | 新增 `ingress TCP 22 ← 0.0.0.0/0` | **SSH 立即成功** |

### 2.3 部署与验收

| 时间 | 动作 | 结果 |
|---|---|---|
| 00:10 | 安装 Node 20 | `v20.20.2` |
| 00:11 | 上传代码到 `/opt/ecloud-poc` | 成功 |
| 00:12 | `npm run init` + `npm run demo` | 12 项通过 |
| 00:12 | 配置 systemd 并启动 | `active`，`/health` 正常 |
| 00:13 | Mac 通过 SSH 隧道访问 | 登录 / 写 / 列 / 登出成功 |
| 00:15 | `npm run demo:remote` | **18 项通过** |
| 00:16 | 新增 Key Service + Agent 本地解密 | **13 项通过** |
| 00:17 | 落盘无明文检查 | `NO_PLAINTEXT` |
| 00:18 | 重启服务后读旧 Memory | 解密成功 |
| 00:19 | 号码认证适配器 mock 验收 | **6 项通过** |

---

## 3. 失败尝试与关键决策

### 3.1 被账号类型挡住的云产品

| 尝试 | 结果 | 决策 |
|---|---|---|
| 移动云 EOS | 个人用户暂停订购 | 放弃 EOS，改用 ECS 本地云盘 |
| 云数据库 MySQL（苏州/上海，轻享/标准，按量/包月） | `互联网客户暂不支持该功能` | 放弃 MySQL，改用本地文件存储 |
| KMS | `CustomerNoOrder` | MVP 用本地 master.key |
| ECS | 余额需 ≥ ¥300 | 充值到 ¥300 后下单成功 |

### 3.2 ECS 规格选择

一键订购默认是：

- 2C4G 计算型
- 包年
- ¥2794.80/年

手动切换到：

- 按量计费
- 入门配置 2C2G（`s4.large.1`）
- 40GB 系统盘
- 1Mbps EIP
- 约 **¥0.426/小时**

### 3.3 系统镜像选择

- BC-Linux 21.10 U4：22 端口 TCP 通，但 SSH 握手被断开，重启无效。
- 重装为 **Ubuntu 22.04** 后，配合安全组规则，SSH 正常。
- 重装时选择「密钥对」`macdeploy`，避免 VNC 密码输入。

### 3.4 SSH 密钥

- 导入 `ssh-ed25519` 公钥：弹窗不关闭、无报错。
- 控制台提示「需以 ssh-rsa 开始」。
- 改用 RSA 2048 后导入成功。

### 3.5 VNC 输入

- VNC 键盘把 `<EXAMPLE_PASSWORD>` 打成 `<MISTYPED_PASSWORD>`。
- Enter 键也难以送达。
- 最终放弃 VNC 密码登录，改用 SSH 密钥 + 安全组放行。

---

## 4. 实验结果

### 4.1 四套验收

| 套件 | 命令 | 结果 |
|---|---|---|
| 本地全链路 | `npm run demo` | **12 passed** |
| 远程 HTTP 全链路 | `npm run demo:remote` | **18 passed, 0 failed** |
| Agent 侧解密 | `npm run demo:agent-decrypt` | **13 passed, 0 failed** |
| 号码认证适配器 | `npm run demo:mobilecloud` | **6 passed, 0 failed** |
| **合计** | | **49 项全部通过** |

服务器最后一次执行输出：

```text
== local
12 checks passed (store=local)
== remote
RESULT: 18 passed, 0 failed
== agent-decrypt
RESULT: 13 passed, 0 failed
== mobilecloud
RESULT: 6 passed, 0 failed
```

### 4.2 服务状态

```text
systemctl is-active ecloud-poc
active

curl http://127.0.0.1:8787/health
{"ok":true,"store":"local","authMode":"dev","time":"2026-12-02T16:19:06.052Z"}
```

### 4.3 落盘无明文

```text
grep -R "E2E_SECRET_2026_1796228127422" /opt/ecloud-poc/data
NO_PLAINTEXT
```

密文对象：

```json
{"v":1,"alg":"A256GCM",
 "aad":{"u":"<USER_ID_HASH>","s":"private:agent-a","m":"<MEMORY_ID>","v":1},
 "iv":"+ZsWFyzD+I1UWvPW",
 "tag":"osJ75HHxmqsttd3CK5jdCw==",
 "data":"D88rjCsp9iHdtCgNKfg+B1fXfJawLT9cjuOP9ek=",
 "meta":{"createdAt":"2026-12-02T16:15:27.544Z","agentId":"agent-a","bytes":29,"tags":["e2e"]}}
```

### 4.4 重启后仍可解密

```text
systemctl restart ecloud-poc
active

GET /v1/memory/<MEMORY_ID>?space=private:agent-a
{"id":"<MEMORY_ID>","space":"private:agent-a",
 "content":"E2E_SECRET_2026_1796228127422","agentId":"agent-a","tags":["e2e"]}
```

---

## 5. 成本

| 项 | 费用 |
|---|---|
| ECS 2C2G + 40GB + 1Mbps EIP | 约 ¥0.426/小时 |
| EOS | ¥0（未订购） |
| MySQL | ¥0（未订购） |
| KMS | ¥0（未订购） |
| 本次实验时长 | 约 40 分钟，约 ¥0.3 |

> 实例仍在运行，POC 结束请退订实例和 EIP。

---

## 6. 结论

1. **核心链路已跑通**：登录、Agent 隔离、加密写入、登录后取密钥、Agent 本地解密、登出失效、落盘无明文、重启持久化。
2. **49 项验收全部通过**，有服务器端可复现命令和输出。
3. **真实移动云号码认证、EOS、KMS 未接入**，原因是账号类型/商务报备，不是代码问题；适配器和接口边界已留好。
4. 当前存储为 ECS 本地云盘，应用层已做 AES-256-GCM 信封加密；生产建议接 KMS + EOS。

详细架构与图见 [ARCHITECTURE.md](ARCHITECTURE.md)，部署见 [DEPLOY.md](DEPLOY.md)，踩坑见 [PITFALLS.md](PITFALLS.md)。