# 手机号登录与设备自助登记

本功能适用于 Node 24 + SQLite 的移动云独立 Vault，以及本仓库的 Android 授权 App、游记手帐（Agent A）和周末路书（Agent B）。它与 v1 开发服务器的固定验证码完全独立。部署须显式开启 `MEMORYKIT_SELF_SERVICE=1`，并配置真实短信应用；未配置时拒绝发送，不返回开发验证码。

验证状态见[本轮报告](SELF-SERVICE-ONBOARDING-REPORT.md)。公开服务配置仅包含 HTTPS 地址和登记公钥，不能据此认为线上已经启用了本功能。

## 用户操作

服务运营者完成下方部署后，用户只需安装三个同一发布者签名的 App，无需管理员生成安装配对文件。

1. 打开「游记手帐」，输入一段旅途随记，例如“今天去了杭州。我优先坐高铁，喜欢靠窗，上午十一点以后出发”，点击「帮我写成随记」。
2. App 自动打开 MemoryKit。填写手机号，点击「获取验证码」，输入收到的六位验证码后登录。首次登录自动创建账号，设备签名密钥由 Android Keystore 生成，设备自动登记。
3. 在「连接游记手帐」页核对用途，勾选「写入出行偏好」，点击「允许并连接」。勾选框默认关闭。
4. 自动回到游记手帐，检查或修改生成的文章，点击「保存随记」。已批准的类别权限持续有效，后续保存不再逐次询问。
5. 打开「周末路书」，输入出行需求，点击「生成我的行程」。在 MemoryKit 勾选「读取出行偏好」，点击「允许并连接」。同一手机已经登录时无需再次输入验证码。
6. 路书显示已参考的出行习惯；再次生成会建立新会话，仍能自动召回已获准的偏好。明确写在当前需求中的出发时间优先于历史偏好。
7. 点击「隐私与记忆权限」，进入「出行偏好」，关闭「Agent B 读取」。返回路书后已有会话重新检查权限，新会话也会拒绝读取；用户可选择不用记忆继续规划。
8. 在 MemoryKit「更多 → 我的设备」可查看登记设备。移除设备会立即使该设备的所有者会话、关联 Agent 登记凭据和未兑换票据失效。该手机再次使用前必须重新验证手机号、连接助手。

退出登录只结束授权 App 的登录会话；要停止助手访问，请撤销对应类别权限或移除设备。切换手机号后，助手须重新连接当前账号，不会自动把旧账号的未完成请求提交到新账号。

## 运营者首次部署

前置条件：已有[移动云 Vault 和 Agent 的 systemd 部署](../deploy/mobilecloud/systemd/README.md)，独立服务用户、加密数据卷、现有 A/B 内容密钥和配对校验配置正常；管理机使用已核对主机指纹的 SSH 别名。不要让用户处理这些部署参数。

### 1. 准备真实短信应用

当前适配器支持 CMCC OneAPI 模板短信 `SendTemplate`。云资源 AccessKey 与短信应用 `appId/appSecret` 是不同凭据。需在实际已订购的短信产品中确认应用、签名/报备内容、模板审批及发送地址。若账号购买的是云 MAS 等其他产品，应先按该产品文档增加适配器及测试，不能把 ECS AccessKey 填作应用 Secret。

在管理机的仓库外以 `0600` 保存配置，例如 `~/.memorykit-mobilecloud/sms.json`：

```json
{
  "provider": "cmcc-oneapi",
  "endpoint": "https://SMS_GATEWAY/oneapi/sms/v1/SendTemplate",
  "appId": "SMS_APP_ID",
  "appSecret": "SMS_APP_SECRET",
  "templateId": "APPROVED_TEMPLATE_ID",
  "message": "【已审批签名】验证码 {code}，五分钟内有效。"
}
```

将占位符替换为运营者实际获批的配置，不要提交该文件。适配器只接受 HTTPS，禁止重定向，收到供应商 HTTP 201 才视为发送成功；供应商原始响应不会进入日志。真实手机收到短信并成功建立会话，才算短信登录验收通过。参见[运营商开通说明](https://ct.open.10086.cn/portal/developer/getHtml.action?eaId=1&nodeId=1&number=0)及[模板接口](https://ct.open.10086.cn/portal/developer/getHtml.action?eaId=1&nodeId=3&number=0)。

### 2. 安装同版本代码

先备份加密数据卷和凭据。将本版本的 Vault 源码安装至新的 `/opt/memorykit/releases/<版本>`；至少包含 `deploy/mobilecloud/service.js`、`lib/` 全部模块及原有 `app/memorykit/` 静态文件。验证后将 `/opt/memorykit/current` 指向新版本，保留上一版本供回滚。不要覆盖数据目录或生成新的所有者校验配置。

按 systemd 手册更新 A/B 源码包。本次必须新增 `deploy/mobilecloud/agents/enrollment.mjs`，并同步更新 `service.mjs`、`mobile.mjs`、`deploy/cloudflare/agents/worker.mjs` 、`lib/cloud-envelope.js`、`lib/memory-schema.js` 与 `schemas/memorykit-2.schema.json`；这些模块是 ECS 上运行的共享 Agent 逻辑。沿用既有 A/B 内容密钥和服务凭据。

若入口仍经过 Cloudflare，还需发布 `deploy/mobilecloud/ingress/worker.mjs`，确保四个 `X-MK-*` 设备证明头被转发。Agent 入口须转发 `/enroll`。变更入口不会把内容私钥放到边缘。

### 3. 生成登记公钥并开启服务

在仓库根目录运行，`ECS` 是管理员已经配置好的 SSH 别名：

```sh
python3 deploy/mobilecloud/configure-self-service.py --host "$ECS" --prepare-only
```

脚本在主机上一次性生成 root `0400` 的 `/etc/memorykit/identity.key` 和两个 Agent 的 `enrollment.pem`，只导出公开登记公钥至 `android/public-service.json`。已有密钥保持不变，`--prepare-only` 不会重启或开启服务。先检查该公开配置的三个地址属于自己的部署且全部为 HTTPS。

安装新源码且配置真实短信后，再运行：

```sh
python3 deploy/mobilecloud/configure-self-service.py --host "$ECS" \
  --sms-file "$HOME/.memorykit-mobilecloud/sms.json"
```

必要时增加 `--ssh-config /安全路径/ssh.conf`。配置通过 SSH stdin 送入主机，不放在命令行中。脚本写入 systemd `LoadCredential` 配置并重启三个服务，逐一核对状态和就绪响应。若失败，检查主机上源代码版本、短信应用配置及服务状态；不能继续对外宣称自助登录可用。

`GET /health` 应返回 `authMode: phone-device`；`GET /v1/phone/config` 应返回 `enabled: true`。这只能证明功能配置完成，不能代替真实短信登录验证。

### 4. 构建和分发

确保 Android SDK、Java 21 已安装，语音模型资产按原有 Android 手册准备。即使本轮只测试文字，现有构建仍包含该离线能力。

```sh
JAVA_HOME="$(/usr/libexec/java_home -v 21)" \
ANDROID_HOME="$HOME/Library/Android/sdk" \
android/gradlew -p android :app:assembleDebug \
  :travel-apps:assembleWriterDebug :travel-apps:assemblePlannerDebug
```

默认读取 `android/public-service.json`。三个 APK 必须使用同一可信签名证书；正式分发应改用同一发布证书构建 release。不得在 APK 中加入管理员配对密钥、短信凭据、私钥或 `provision.json`。原配对模式仍支持旧用户，但不能用它替代新用户验收。

## 协议与代码位置

| 环节 | 实现 |
| --- | --- |
| OTP、用户、设备证明、一次性票据、撤销 | `lib/self-service.js` |
| 逐用户持久化 Vault | `lib/tenant-vaults.js` |
| 真实短信发送 | `lib/sms-provider.js` |
| 移动云可选模式与凭据装载 | `deploy/mobilecloud/service.js` |
| Agent RSA 登记与加密凭据库 | `deploy/mobilecloud/agents/enrollment.mjs` |
| Android 设备签名 | `android/client/.../DeviceIdentity.java` |
| 原生登录及设备页 | `android/app/.../MainActivity.java`、`MemoryService.java` |
| 调起授权 App / 验证调用者 | `MemoryKit.java`、`EnrollmentActivity.java` |
| 助手自动连接与账号隔离 | `MobileAgent.java`、`TravelActivity.java` |

OTP 五分钟有效、最多五次尝试且一次消费。手机号按服务端秘密 HMAC 建立索引，数据库仅留掩码。发送限制为同号一分钟一次、每小时六次，另有入口 peer 和全局每小时上限。当前参考部署的全局上限为每小时 100 次，生产扩容应按业务量调整并监控；共享回环入口会共用 peer 限额。

所有者请求以 Android Keystore P-256 密钥签名，签名覆盖方法、路径、原始请求体摘要、时间、随机 nonce 和 bearer 摘要。允许两分钟时钟偏差，nonce 持久化防重放。手机号验证绑定该安装公钥，bearer 单独泄露不能操作该用户的授权。

原生助手生成独立 AES 请求/响应密钥，RSA-3072 OAEP SHA-256 加密登记信封，只有指定云端 Agent 能拆开。用户明确同意后，MemoryKit 发放两分钟、一次性的票据，绑定 Agent、安装 ID 和密文摘要。Agent 使用后端凭据兑换，长期刷新凭据留在 Agent 加密库中。原生 App 只得到其安装的加密通道及用户 ID，不得到后台配对秘密。票据或登记信封泄漏不能建立可用的明文调用通道。

所有者会话最长 30 天、Agent 刷新凭据最长 90 天，服务访问会话为 15 分钟；每次访问仍检查设备、登记及实时类别授权。当前原生调起只接纳同发布者签名的两个示例 App。接入第三方发布者须增加经过审核的包名/证书登记机制；这版并非允许任意第三方应用自动入驻。

## 安全边界

- Vault 只存记忆密文信封，内容密钥由 A/B 持有。新用户的正文 AAD 额外绑定随机用户 ID，复制到另一个租户不能正常解密。每个用户有独立 SQLite 文件，授权、请求和审计相互隔离。
- 手机与云端 Agent 的正文继续使用应用层加密通道，Cloudflare 入口不能从这些载荷读出原始随记、记忆或规划结果。手机号、验证码、授权类别和请求时间属于登录/控制元数据，仍可能被终止 HTTPS 的入口看到，不能称为全系统零知识。当前登录控制面未做应用层加密，必须信任 HTTPS 终止方：恶意终止方若使用截获的有效验证码，可能冒用账号登记自己的设备并申请 Agent 访问；如需排除该信任，应先使用直达可信移动云的 HTTPS 入口或增加经过审查的端到端登录通道。
- A 在加密前、B 在解密后需要处理记忆正文；当前选用的 BigModel 也会接收生成文章和行程所需的文字。用户已授权该模型方案，授权页有说明。原始录音不作为本轮文字测试的内容。
- Vault 数据目录在 LUKS 加密卷上；身份 HMAC 密钥、短信凭据、Agent 登记私钥和内容私钥分别由 systemd 凭据提供。同机 root 能读取 B 的私钥，沿用已经接受的主机信任边界。加密不能防御这一主机管理员。
- 撤销阻止后续服务访问，无法收回 Agent 曾经看到或另存的正文。恢复旧备份时必须重放撤销并使旧会话失效。
- 首次 OTP 本身只验证号码控制权，未包含 Android 硬件证明或运营商实名能力。请保护解锁手机、短信通道与发布签名；不能把设备公钥登记等同于不可克隆硬件证明。

## 隔离复现与真实云端验收

后端自动测试：`npm run check && npm run test:local`。新增套件也可单独执行 `npm run test:self-service`。

原生隔离测试必须显式启动仅绑定 Mac 回环端口的 fixture：

```sh
MEMORYKIT_LOCAL_FIXTURE=1 node test/fixtures/self-service-http.mjs .scratch/local-fixture
```

另开终端构建独立测试包（测试私有文件只在忽略目录中）：

```sh
JAVA_HOME="$(/usr/libexec/java_home -v 21)" \
ANDROID_HOME="$HOME/Library/Android/sdk" \
android/gradlew -p android -PmemoryKitAppSuffix=.selftest -PmemoryKitUsbTest \
  -PmemoryKitUsbPort=19794 -PmemoryKitUsbWriterPort=19795 \
  -PmemoryKitUsbPlannerPort=19796 \
  -PmemoryKitProfile="$PWD/.scratch/local-fixture/profile.json" \
  :app:assembleDebug :app:assembleDebugAndroidTest \
  :travel-apps:assembleWriterDebug :travel-apps:assemblePlannerDebug

python3 android/test-onboarding.py --fixture .scratch/local-fixture \
  --scrcpy /本机路径/scrcpy
```

脚本选择已授权的努比亚型号 P0110，安装专用 `.selftest.localtest` 包，使用虚拟屏幕及专用 adb reverse19794–19796，不修改原 App、既有转发或 Wi-Fi；完成后移除测试包及自己的转发。多个目标时通过 `--serial` 在本机指定，不要将设备序列号放入公开记录。每次重跑须停止并重启 fixture，得到零用户的新运行。

隔离测试使用合成号码、随机测试短信和确定性模型，不访问真实短信供应商，也不是云端验收。测试收件箱接口只存在于这个独立 fixture，生产服务没有该接口。私有录屏保留在 `.scratch/`，登录页按安全窗口规则不可录制，不发布为无保护效果的产品演示。

真实云端验收须另行完成：

1. 确认新版本已部署至移动云，实际短信产品可发送；取得可接收验收短信的手机号。
2. 使用干净的生产 HTTPS 构建，不带 USB 测试标志、`provision.json` 或预填账号。禁用本轮的 adb reverse，业务请求直接走公网 HTTPS。
3. 按用户操作步骤完成真实短信首次登录、设备自动登记、A 写两次、B 两个新会话召回、已有会话/新会话撤销拒绝，再验证设备移除。
4. 用第二个已验证号码确认记忆、授权、请求及 App 本地草稿隔离；核对生产数据库中只有加密信封，Agent 凭据库只有加密记录。
5. 仅记录固定操作名、状态、会话模式和脱敏结果；截图不得含真实号码、验证码、令牌、设备序列号或管理员地址。保留首次授权、保存、新会话召回、撤销失败及设备移除证据。
6. 报告同时注明云端版本/公开摘要、APK SHA-256、网络路径和短信供应商验收结果。真实全流程通过、脱敏检查及 CI 通过后再合并 main。
