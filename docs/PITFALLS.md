# 移动云 Agent Memory 踩坑记录

> 记录时间：2026-12-02
> 目标：在移动云上跑通「手机号登录 + Agent 隔离 + Memory 加密存储」最小通路。
> 结论先放前面：**个人/互联网账号在移动云能买 ECS，但 EOS、云数据库 MySQL 都被限制；ECS 下单还要求余额 ≥ ¥300。**

---

## 1. 移动云 OpenAPI 签名

### 1.1 Timestamp 必须是 UTC+8

**现象**

```json
{"errorMessage":"Invalid parameter Timestamp","errorCode":"INVALID_PARAMETER"}
```

**原因**：签名里的 `Timestamp` 要求东八区时间，格式 `YYYY-MM-DDTHH:MM:SSZ`，但 `Z` 后缀不代表 UTC。

**正确写法**

```js
Timestamp: new Date(Date.now() + 8 * 3600 * 1000)
  .toISOString()
  .replace(/\.\d{3}Z$/, 'Z')
```

**错误写法**：`new Date().toISOString()`（UTC，会被拒）。

### 1.2 签名算法是 HmacSHA1 + 固定前缀

```
StringToSign = HTTPMethod + "\n"
             + percentEncode(path) + "\n"
             + sha256hex(canonicalQueryString)

Signature = HMAC-SHA1(StringToSign, "BC_SIGNATURE&" + SecretKey)
```

- 公共参数（AccessKey / SignatureMethod / SignatureNonce / SignatureVersion / Timestamp / Version）放在 query。
- query 按参数名字典序排序，key/value 都做 RFC3986 编码。
- 最后 `Signature` 追加到 query，并 URL 编码。

可运行实现：`ecloud-poc/tools/ecloud.js`。

### 1.3 不同产品/资源池的 endpoint 不一样

- ECS/通用 OpenAPI：`https://api-<region>.cmecloud.cn:8443`
- 部分控制台/SDK：`https://console-<region>.cmecloud.cn:8443`
- 资源池 ID 与 region 的映射要看 SDK，例如：
  - `CIDC-RP-25` → `console-wuxi-1`（华东-苏州）
  - `CIDC-RP-29` → `console-beijing-2`（华北-北京3）
  - `CIDC-RP-33` → `console-shanghai-1`（华东-上海1）

**坑**：拿 `api-beijing-3` / `api-beijing-1` 去调北京3 会 `fetch failed`，实际要用 `api-beijing-2`。

---

## 2. 移动云 EOS（对象存储）

### 2.1 账号 AK ≠ EOS AK

**现象**

```xml
<Error><Code>InvalidAccessKeyId</Code></Error>
```

**原因**：移动云账号的 AccessKey 只能调 OpenAPI，EOS 有独立的 AccessKey。

**解决**：控制台 → 对象存储 EOS → AccessKey 管理 → 创建 AK/SK。

### 2.2 EOS 对互联网个人用户暂停订购

**控制台提示**

> 2024年10月27日起，移动云对象存储产品的订购服务将临时对互联网个人用户下线……
> 已开通对象存储产品服务的用户可正常使用不受影响，退订后将无法再次订购。

**影响**：个人账号无法新开 EOS；已有 EOS 的用户不受影响。

**可选路线**：
1. 企业实名认证后重新订购（最便宜，约 0.12 元/GB/月）。
2. 改用云数据库 MySQL 存密文（但见第 4 节，个人也被限制）。
3. 用 ECS + 本地磁盘存密文。
4. 换阿里云 OSS / 腾讯云 COS。

---

## 3. 移动云 KMS

**现象**

```json
{"state":"ERROR","errorCode":"Authority:CustomerNoOrder","errorMessage":"Customer did not order."}
```

**原因**：KMS 产品未订购，接口存在但账号没有开通。

**结论**：MVP 阶段不要依赖 KMS，先用本地主密钥 + 应用层信封加密；等要合规/轮转时再订购 KMS。

---

## 4. 云数据库 MySQL

### 4.1 个人/互联网客户无法下单

**现象**

```
下单失败
产品校验失败: 互联网客户暂不支持该功能，如需帮助请联系客服
```

**复现范围**（都失败）：
- 华东-苏州 / 华东-上海1
- 轻享版 / 标准版
- 按量计费 / 包月

**原因**：账号被判定为「互联网客户」，云数据库 MySQL 只对政企/线下签约客户开放。

**注意**：苏州选「标准版」时提示「请联系客服上架资源」，这是**无库存**，不要误判成配置错误。

### 4.2 SDK 的 MySQL 下单接口是控制台 BFF

`createMysqlOrderSimple` 需要：

- `measureId`（资费标识，非公开枚举）
- `originalAmount`（价格，要用价格计算器算）
- `masterAz` / `slaveAz`
- `bffPool` / `userId` / `productType` 等 BFF 头

**结论**：不要靠猜参数走 API 下单，容易下错规格；要么控制台，要么走商务。

### 4.3 MySQL 8 的 caching_sha2_password

**现象**

```
Server requested authentication using caching_sha2_password ...
code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED'
```

**解决**（本地/无 TLS）：

```js
mysql.createPool({ ..., allowPublicKeyRetrieval: true })
```

生产建议开 TLS（`MYSQL_SSL=true`），不要长期允许明文取公钥。

---

## 5. ECS 订购

### 5.1 下单要求余额 ≥ ¥300

**现象**

```
余额不足：您的账户余额需不低于300.00元，请充值后再操作。
```

**原因**：不是手续费，是下单前的账户可用余额门槛。余额 ¥100 时被拦。

**解决**：充值到 ¥300 以上；这 ¥300 仍是可用余额，按实际用量扣。

### 5.2 一键订购默认配置很贵

默认给的是：

- 计费方式：包年/包月
- 规格：计算型 `c6h.large.2` 2C4G
- 价格：**¥2794.80/年**

**正确做法**：

- 计费方式切「按量计费」
- 规格切「入门配置（2vCPU | 2G）」→ `s4.large.1`
- 镜像选普通 OS（BC-Linux / Ubuntu），不要选 Hermes Agent（会带模型服务费用）
- 系统盘 40GB，公网 IP 1Mbps

最终价格约 **¥0.426/小时**（含 1Mbps EIP）。

### 5.3 页面引导浮层会拦截点击

**现象**：按钮明明可见，`page.click` 报

```
element is not visible / <div> intercepts pointer events
```

**原因**：`el-dialog guide-start` / `.guide-start_wrapper` 覆盖层没关掉。

**解决**：

```js
document.querySelectorAll('.guide-start_wrapper, .guide-start').forEach(e => e.remove());
```

### 5.4 「确认订单」按钮点了没反应

**现象**：点击后页面只显示「加载中...」，没有下单请求。

**原因**：
- 按钮是 `.ec-button`，真正逻辑在 Vue 父组件的 `confirmOrder/createOrder`。
- 首次点击可能只触发「默认 VPC 创建中」。

**解决**：
1. 等默认 VPC 创建完成（`vpc_default`，约 30 秒）。
2. 直接调用 Vue 方法：

```js
const btn = [...document.querySelectorAll('.ec-button')]
  .find(e => e.textContent.trim() === '确认订单');
const parent = btn.closest('.order-foot').__vue__.$parent;
parent.createOrder();
```

下单接口：

```
POST /api/web/routes/console-openstack-compute/acl/v3/server/mop/order/unify/create
```

### 5.5 确认页在 iframe 里

下单后跳到 `/simple/vm/confirm?orderId=...`，内容在 iframe 中，需要点 iframe 里的「立即下单」。

### 5.6 公网 IP 显示「未绑定」是刷新问题

**现象**：实例列表显示「未绑定弹性公网IP」，但实际 EIP 已买。

**解决**：实例 → 更多 → 管理公网IP → 刷新，能看到 `portxxxx | IPv4 | x.x.x.x | 1 Mbps`。

本次实际公网 IP：`<ECS_PUBLIC_IP>`。

### 5.7 实例默认没有登录密码

一键订购不设置登录凭证，创建后必须：

- 控制台 → 重置密码，或
- 绑定 SSH 密钥对。

---

## 6. ECS 登录 / SSH / VNC

### 6.1 重置密码要短信验证

点击「重置密码」会弹「身份验证」，需要：

1. 点「获取验证码」
2. 输入手机短信验证码
3. 30 分钟内免二次验证

**自动化做不了**，必须用户本人收短信。

### 6.2 VNC 键盘映射错乱

**现象**：

- 输入 `<EXAMPLE_PASSWORD>`
- 终端显示 `<MISTYPED_PASSWORD>`

**原因**：VNC canvas 对 Shift/大写/符号的映射不可靠。

**表现**：
- 大写变小写
- `#` 变 `3`
- 粘贴对话框发送密码时，可能因为时序问题把密码当成用户名

**建议**：
- 优先用 SSH 密钥对，不要用 VNC 输密码。
- 必须用 VNC 时，密码尽量只用小写字母+数字，或改用「复制粘贴命令」并确认每一步的提示符。
- 粘贴后看清是 `login:` 还是 `Password:`，再发下一段。

### 6.3 SSH 握手被断开

**现象**

```
kex_exchange_identification: Connection closed by remote host
Connection closed by <ECS_PUBLIC_IP> port 22
```

**原因**：TCP 22 通，但实例里的 `sshd` 没启动/没监听，或安全组后面的服务没起来。

**排查**：
1. `nc -vz <ECS_PUBLIC_IP> 22` 能通 → 网络层没问题。
2. `ssh -vvv` 看到 `kex_exchange_identification` → 服务端主动断开。
3. 用 VNC / 云助手进系统：`systemctl status sshd`、`systemctl start sshd`、`systemctl enable sshd`。

### 6.4 SSH 密钥导入只认 ssh-rsa

**现象**：导入 `ssh-ed25519` 公钥，弹窗不关闭、无报错。

**提示原文**：

> 支持英文、“-”、“/”、“+”、“=”、“@”、“.”、“_”、数字的组合，需以 ssh-rsa 开始

**解决**：生成 RSA 2048：

```bash
ssh-keygen -t rsa -b 2048 -f ~/.ssh/ecloud_rsa -N ""
cat ~/.ssh/ecloud_rsa.pub
```

然后在控制台「SSH密钥对 → 导入」，名称用字母数字（如 `macdeploy`）。

### 6.5 云助手入口不好点

左侧「云助手」点击后不一定跳转；「远程登录」才是稳定的 VNC 入口。

### 6.6 【关键】安全组默认规则只允许同安全组，SSH 被重置

**现象**

```bash
nc -vz <ECS_PUBLIC_IP> 22
# Connection to ... port 22 [tcp/ssh] succeeded!

ssh root@<ECS_PUBLIC_IP>
# kex_exchange_identification: Connection closed by remote host
```

TCP 能连上，但 SSH 在握手阶段被断开；换 BC-Linux / Ubuntu、重启、重装都不解决。

**根因**：默认安全组的入向规则是 `aimSgid = 自己`，即只允许**同安全组内**的实例互访，不包含公网来源。EIP 的 TCP 握手能过，但后端策略把 SSH 会话重置。

**解决**：显式加一条入向规则：

```
方向: ingress
协议: TCP
端口: 22 - 22
来源: 0.0.0.0/0
```

用 OpenAPI 加规则（本次实际使用）：

```bash
POST /api/openapi-vpc/customer/v3/SecurityGroupRule
{
  "securityGroupId": "<SECURITY_GROUP_ID>",
  "remoteType": "cidr",
  "protocol": "TCP",
  "remoteIpPrefix": "0.0.0.0/0",
  "direction": "ingress",
  "etherType": "IPv4",
  "minPortRange": 22,
  "maxPortRange": 22,
  "description": "ssh-poc"
}
```

加完后 SSH 立即成功。

> 生产不要开 `0.0.0.0/0`，改成你的固定出口 IP，或只用内网/跳板机。

### 6.7 BC-Linux 镜像 sshd 不启动，换 Ubuntu 解决

**现象**：BC-Linux 21.10 U4 重装/重启后，22 端口 TCP 通但 SSH 握手被断开。

**处理**：ECS 控制台 → 重装操作系统 → 公共镜像 → **Ubuntu 22.04**，登录凭证选**密钥对** `macdeploy`。

重装后实例状态变为「运行中 / Ubuntu 22.04」，再配合 6.6 的安全组规则，SSH 正常。

**注意**：重装会清空系统盘；本次实例是新建的，没有数据，所以安全。

---

## 7. 本地 MySQL / Docker

### 7.1 Docker Hub 拉不到镜像

**现象**

```
failed to resolve reference "docker.io/library/mysql:8.0": EOF
```

**解决**：
- 本机已有 `mysql:latest`，直接用，不要重复拉。
- 或换国内镜像源。
- Colima 没启动时先 `colima start`。

### 7.2 用现成镜像起测试库

```bash
docker run -d --name agent-memory-mysql \
  -e MYSQL_ROOT_PASSWORD=test \
  -e MYSQL_DATABASE=agent_memory \
  -p 33306:3306 mysql:latest
```

---

## 8. 浏览器自动化（ego lite）

### 8.1 引导层/弹窗拦截

- 订购页的「改版焕新」引导层必须移除或关闭。
- 确认订单按钮可能被 `.el-popover__reference` 包裹，text 点击会命中 tooltip。
- 优先用 Vue 实例方法或 `elementFromPoint` 确认最上层元素。

### 8.2 iframe

确认订单页在 iframe 中，snapshot 里的 ref 可以直接点，但要注意 iframe 重新渲染后 ref 失效。

### 8.3 风控脚本

页面加载了：

```
https://yewufengkong.cmecloud.cn/did/fp/payegisIfm.jsp
```

如果风控脚本失败，按钮可能无响应。此时人工点一下通常能过。

### 8.4 任务空间交接

- 用户操作（短信验证码、支付）必须 `task.handOff()`。
- 用户完成后 `takeOverTaskSpace(id)` 继续。

---

## 9. 架构 / 安全上的坑

### 9.1 「端到端加密」不能乱叫

如果 Memory 服务端能解密，就不是严格 E2EE，而是「服务端信封加密 + 登录后受控解密」。

- 严格 E2EE：密钥只在用户设备，服务端零知识。
- 本方案：`MK → UMK(user) → SpaceKey → ItemKey`，服务端在授权后可解密。
- 要真 E2EE：用户设备持 UMK，或 Agent 在 TEE 内解密。

### 9.2 登出不能收回已发出的明文

「登录后才能解密」控制的是密钥发放时刻，不是持续控制。必须叠加：

- 会话 TTL 短
- Agent 不落盘、不缓存明文
- 高敏数据逐条在线解密
- TEE/机密计算

### 9.3 多 Agent 隔离

实际实现是按「空间」派生密钥，私有空间天然按 Agent 隔离：

```
UMK       = HKDF(MK, "umk:" + userId)
SpaceKey  = HKDF(UMK, "space:" + spaceId)
ItemKey   = HKDF(SpaceKey, "item:" + memoryId)
```

- `private:<agentId>` 让每个 Agent 拿到不同的 SpaceKey，A 推不出 B 的 key。
- 共享空间 `shared:demo` 需要显式授权，两个 Agent 才能拿到同一个 SpaceKey。
- AAD 必须绑定 `user_id + space_id + memory_id + v`，防止密文调包。

### 9.4 号码认证的限制

- 必须蜂窝数据；Wi-Fi 下取号失败。
- token 2 分钟、单次有效。
- 同一号码 10 分钟内未使用 token ≤ 30 个。
- 必须展示授权页，不能隐藏/破解。
- 需要应用报备（包名/签名/BundleID 或 H5 域名）+ 商务开通。
- 不适合服务端 Agent、语音来电场景。

### 9.5 SpaceKey 不能直接解密单条 Memory

**现象**

```text
Unsupported state or unable to authenticate data
```

**原因**：Memory 不是用 SpaceKey 直接加密，而是再派生一层 ItemKey：

```
ItemKey = HKDF(SpaceKey, salt="item:"+memoryId, info="agent-memory/item/v1")
```

只拿 Key Service 返回的 SpaceKey 直接 AES-GCM 解密，会认证失败。

**正确做法**（Agent 侧）：

1. 用 SpaceKey + `item:<memoryId>` 派生 ItemKey。
2. AAD 用 `{u, s, m, v:1}`，且 `v` 不能漏。
3. AES-256-GCM 解密。

本次测试第一版就漏了 ItemKey 和 AAD 的 `v:1`，报的就是这个错。

---

## 10. 成本坑

| 项 | 坑 |
|---|---|
| EOS | 个人账号无法订购 |
| KMS | 未订购，调用报 `CustomerNoOrder` |
| MySQL | 个人账号无法订购 |
| ECS | 下单要求余额 ≥ ¥300 |
| ECS 默认规格 | 2C4G 包年 ¥2794.8，必须手动切按量 + 2C2G |
| ECS 计费 | 创建即开始按小时计费，不用要及时关机/退订 |
| 公网 IP | 1Mbps EIP 单独计费，约 ¥0.02/小时 |

---

## 11. 快速排查表

| 现象 | 优先检查 |
|---|---|
| `Invalid parameter Timestamp` | 是否用了 UTC，改成 UTC+8 |
| `InvalidAccessKeyId`（EOS） | 是否用了账号 AK，改用 EOS AK |
| `CustomerNoOrder` | 产品是否订购 |
| `互联网客户暂不支持该功能` | 账号类型限制，需企业认证/商务 |
| `余额需不低于300` | 充值到 ¥300+ |
| 按钮点了没反应 | 是否有引导层/iframe，改用 Vue 方法 |
| `kex_exchange_identification` | 优先查安全组是否放行公网 22；再看实例内 sshd |
| `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` | mysql2 加 `allowPublicKeyRetrieval` 或开 TLS |
| VNC 密码错误 | 键盘映射，改用 SSH 密钥 |

---

## 12. 当前状态（2026-12-02，已跑通）

- 账号：`<ACCOUNT_ID>`，已实名，余额 ¥300。
- ECS：`<INSTANCE_NAME>` / `<INSTANCE_ID>`，运行中。
- 系统：**Ubuntu 22.04 64位**（BC-Linux 的 sshd 不可用，已重装）。
- 公网 IP：`<ECS_PUBLIC_IP>`（1Mbps），内网 `<PRIVATE_IP>`。
- 规格：2C2G / 40GB，按量 ¥0.426/小时。
- SSH：RSA 2048 密钥 `~/.ssh/ecloud_rsa`，root 登录成功。
- 安全组：已加 `ingress TCP 22 ← 0.0.0.0/0`（POC 用，生产请收窄）。
- 部署：`/opt/ecloud-poc`，systemd 服务 `ecloud-poc` 已 active。
- 验证：四套共 **49 项**全部通过（本地 12 + 远程 18 + Agent 解密 13 + 号码认证适配器 6）；Mac 通过 SSH 隧道访问 `/health`、登录、写/读 Memory、登出全部成功。
- 访问方式：未对公网开放 8787，使用 `ssh -L 8787:127.0.0.1:8787`。
- 待办：
  1. 轮换最初泄露的账号 AK/SK。
  2. POC 结束关机/退订，避免持续计费。
  3. 生产化：KMS、OIDC、TLS、审计、限流、密钥轮转。