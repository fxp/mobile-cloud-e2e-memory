# 努比亚 P0110 的 MemoryKit 全流程验收

## 云端 A 和 B 实测

2026 年 12 月 4 日，北京时间 16:36 至 16:38，**端云全流程通过**。A 与 B 的部署均承载 100% 线上流量。测试 Mac 通过两个 HTTPS 入口提交任务、核对返回值。手机使用 Wi-Fi，USB 用于操作和截图。测试期间未在 Mac 启动 Agent 进程或容器。[七页 PDF（前三页为本轮，附录为本机容器验收）](../output/pdf/nubia-memorykit-2026-12-04.pdf)

| 执行位置 | 角色与实测证据 |
| --- | --- |
| `memorykit-agent-a.xiaopingfeng.com` | 云端写入方，部署版本 `e9aeb636-c4c6-421c-9e63-67762d0e774f`。独立签发 A 的授权申请，使用本角色公钥加密，再向 MemoryKit 写入。 |
| `memorykit-agent-b.xiaopingfeng.com` | 云端读取方，部署版本 `dbb1a624-c57b-4eb1-b670-2882175c71cc`。独立签发 B 的申请，新登录后查询记忆列表及详情，在 B 内解密并生成规划。 |
| `memorykit.xiaopingfeng.com` | 既有 MemoryKit Worker 与 Durable Object，逐次核对当前授权。两个 Agent 通过私有服务绑定访问它。 |

部署信息取自 Cloudflare 控制面，并与实际 HTTPS 响应中的部署版本比对。交叉使用 A/B 的调用凭据均返回 401。[部署记录](proof/nubia-cloud-agents-20261204/deployment.txt) · [手机网络记录](proof/nubia-cloud-agents-20261204/network.txt)

| 步骤 | 结果 | 本轮证据 |
| --- | --- | --- |
| 1. 首次登录、默认拒绝 | 努比亚正确登录后回到原申请，Kit 重启后恢复会话。未授权时，云端 A 写入和 B 规划均为 403。 | [登录后的申请](proof/nubia-cloud-agents-20261204/01-login-resumed.png) · [账号日志](proof/nubia-cloud-agents-20261204/account.txt) |
| 2. 努比亚逐项授权 | 云端签发申请，测试通过 Android SDK 的授权入口打开手机原生页。A 只批准写入，B 申请读写，仅批准读取。两份申请的云端审批结果与手机选项一致。 | [A 写入](proof/nubia-cloud-agents-20261204/02-agent-a-write.png) · [B 只选读取](proof/nubia-cloud-agents-20261204/03-agent-b-read.png) · [生效权限](proof/nubia-cloud-agents-20261204/04-grants.png) |
| 3. A 写入、B 新会话自动召回 | A 的 `/remember` 返回 201。给 B 的 `/plan` 仅传入行程任务，未传记录 ID 或偏好。B 在新会话中自动取回 A 的记录，返回 200，解密值逐字匹配本轮随机生成的合成偏好。B 保留这次会话用于撤销验证。 | [Worker 端到端断言和密文摘要](proof/nubia-cloud-agents-20261204/flow.txt) |
| 4. 手机撤销 B | 在出行偏好面板关闭 B 的读取权限。B 复用刚才成功召回的会话，首次重试得到 403；重新登录后，首次规划仍为 403。两次均只返回 `MK_READ_NOT_AUTHORIZED`。 | [撤销后的面板](proof/nubia-cloud-agents-20261204/05-revoked.png) · [拒绝访问的活动记录](proof/nubia-cloud-agents-20261204/06-audit.png) |
| 5. 权限边界与收尾 | A 读、B 写及 B 跨类别读为 403。撤销后，旧、新 MemoryKit 凭据请求列表和详情均为 403，重放原批准为 409。合成记录及测试授权已清理，努比亚保持登录。 | [清理后四个开关](proof/nubia-cloud-agents-20261204/07-clean.png) · [收尾记录](proof/nubia-cloud-agents-20261204/closeout.txt) |

**撤销计时。** 以验收程序收到手机撤销确认并取回该页截图为零点，顺序发出两次 HTTPS 请求。旧会话在 **+641 ms** 收到 403，新会话在 **+1352 ms** 收到 403。数值包含网络往返以及第二次请求等待第一次完成的时间。两次均在第一次请求被拒绝，没有轮询等待授权失效。

**明文边界。** MemoryKit 存储接口返回密文信封，响应与审计中均未发现这次的测试正文。A 加密前、B 解密后会在各自云端运行内存中处理明文。两者运行在 Cloudflare，该平台属于 Agent 运行环境的信任边界。撤销阻止后续读取，已经交付给 Agent 的内容无法收回。

**复跑。** 先按[云端 Agent 部署说明](CLOUDFLARE.md#把-a-和-b-部署成云端服务)准备专用配对目录和两个调用密钥，确保没有既有出行授权。连接并解锁努比亚。请从本提交重新构建并覆盖安装测试 APK，以便在手机上截取授权、撤销和活动记录。日常版和示例助手的安装步骤见下方原验收记录。运行以下命令，第二条使用部署的 Worker 处理授权请求、记忆和会话。

```sh
export DEVICE_SERIAL='<努比亚 ADB 序列号>'
profile="$HOME/.memorykit-cloudflare/memorykit-shared"
out="$(mktemp -d)"
(cd android && ./gradlew :app:assembleDebugAndroidTest)
adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
python3 android/test-account.py --serial "$DEVICE_SERIAL" \
  --profile "$profile" --out "$out/account" &&
python3 deploy/cloudflare/verify.py --url https://memorykit.xiaopingfeng.com \
  --profile "$profile" --serial "$DEVICE_SERIAL" --device-decisions direct \
  --deployed-agents --out "$out/flow"
```

联调中先修正了服务绑定的重定向模式，又在 Workers 运行时用合成数据复现并修正了保留 B 会话时的字符串编码问题。由于同机其他应用抢占前台，最终验收用测试 APK 操作 MemoryKit 自身的原生控件并截取窗口，云端验证实际决定。此次没有把独立助手回调列为通过项。以上截图、版本和日志均取自修正后的完整复跑。另有 29 项 MemoryKit 回归和 9 项 Agent 回归通过。

## 本机 Agent 容器实测

2026 年 12 月 4 日，北京时间 13:26 至 13:31 完成登录和共享主流程，13:34 完成手机收尾。**通过。** 努比亚上的出行助手成功唤起 MemoryKit。用户给 A 只写、B 只读的出行偏好权限，B 在新进程中自动召回了 A 加密写入的合成偏好。随后在手机上关闭 B 的读取权限，B 的旧会话和新会话再次查询列表、读取详情均被拒绝。[查看合订 PDF 的本机容器附录](../output/pdf/nubia-memorykit-2026-12-04.pdf)

### 原测试环境

| 位置 | 本轮配置和观测 |
| --- | --- |
| 努比亚 P0110 | Android 16，MemoryKit 1.2.1（构建号 4），独立「出行助手」App |
| 手机到云端 | USB 全程连接，用于操作与截图。公网默认路由为 Wi-Fi 接口 `wlan0`，ADB 反向转发为空，系统 HTTP 代理未设置。手机直接请求健康检查得到 HTTP 200，TLS 校验值为 0。[网络记录](proof/nubia-20261204/network.txt) |
| 云服务 | `https://memorykit.xiaopingfeng.com`，Cloudflare Worker 与 SQLite-backed Durable Object，内容模式为 `agent-envelope-v1` |
| 两个 Agent | 测试 Mac 上的独立 Linux 容器，各自只挂载本角色的配对凭据及内容密钥。B 的新规划进程只收到行程任务 |
| 数据 | 使用本轮生成的合成出行偏好。日志保留断言、状态码和密文摘要；截图保留应用界面 |

### 原操作顺序

| 步骤 | 操作 | 观察结果与证据 |
| --- | --- | --- |
| 1. 登录 | 在 B 的原生申请页测试错误密码，然后用正确的用户名和密码登录 | 错误密码被拒绝，正确登录回到同一份 B 申请。强制停止并重启 Kit 后，下一份申请免登录打开。登录表单有系统截屏保护，从成功后开始取图。[登录后原申请](proof/nubia-20261204/01-login-resumed.png) · [账号日志](proof/nubia-20261204/account.txt) |
| 2. 默认拒绝 | 在授予权限前尝试 A 写入、B 读取。分别在 B 的授权页按系统返回键和「拒绝申请」 | A、B 初始访问均为 403。返回键让申请保持待处理；明确拒绝则回到出行助手，云端记录拒绝，B 再次访问仍为 403。[流程日志](proof/nubia-20261204/flow.txt) |
| 3. 给 A 授权 | 在出行助手点「打开 MemoryKit 授权」，核对 Agent A 和类别，仅勾选「写入出行偏好」后确认 | A 获得写权限，读取同一条记忆仍为 403。努比亚出现跨应用系统提示时，测试选择「Allow only once」。[A 授权截图](proof/nubia-20261204/02-agent-a-write.png) |
| 4. 给 B 授权 | 重启 Kit。B 申请读写，只勾选「读取出行偏好」，确认后返回助手 | 助手显示「用户已批准」，服务端查询确认 B 只读。手机授权中心显示 A「只写」、B「只读」。[B 授权](proof/nubia-20261204/03-agent-b-read.png) · [助手回调](proof/nubia-20261204/04-callback.png) · [生效权限](proof/nubia-20261204/05-grants.png) |
| 5. 共享与保密 | A 加密写入合成偏好。启动新的 B 容器执行规划任务，并分别检查云端详情与审计 | B 自动召回并解密出原值。授权读取的响应只有内容信封及元数据，响应和审计均未发现测试正文明文。A 读取、B 写入、B 跨类别读取全部为 403。[云端与 Agent 日志](proof/nubia-20261204/flow.txt) |
| 6. 在手机撤销 | 打开「记忆类别 → 出行偏好」，关闭 B 的「允许读取」。重新运行 B 的任务 | B 的新旧会话访问列表、详情均为 403；新规划采用默认行程。重复提交此前的批准得到 409。授权面板显示 A 仍然只写，B 未授权。[撤销截图](proof/nubia-20261204/06-revoked.png) · [手机活动记录](proof/nubia-20261204/07-audit.png) |
| 7. 清理与恢复 | 删除合成记忆、移除两份测试授权，验证退出登录。随后恢复手机登录，再从手机核对权限 | 记录查询返回 404，两个 Agent 均已移除出行授权；已注销的测试用户会话返回 401。手机最终保留登录，A/B 四个出行开关均关闭，已回到类别首页。[清理后手机截图](proof/nubia-20261204/08-clean.png) · [收尾记录](proof/nubia-20261204/closeout.txt) |

首次跨应用操作停在努比亚系统的跳转确认框。验收脚本现会核对提示中的两个应用，再选择仅本次允许。上表使用从头发起并完整通过的授权运行和同日重新执行的账号测试。云端关于明文的结论来自接口返回、审计和客户端解密比对。已被 B 下载的内容不属于撤销后的云端访问检查。

### 复跑本机容器验收

准备本实例的专用测试配置，确认出行偏好当前没有既有授权。手机保持 USB 连接并解锁，Wi-Fi 能访问上述公网域名。Mac 需有 Python 3、Pillow、ADB 和 Docker，以同一调试签名安装日常版 APK、测试 APK 和「出行助手」。[构建与安装](ANDROID-APP.md) · [示例助手安装](AGENT-CONSENT.md)

在仓库根目录执行，将 `DEVICE_SERIAL` 设为这部手机的 ADB 序列号。第一条 Python 命令从冷登录开始，验证错误密码、登录后回到原申请和重启免登录。第二条延续该手机会话，实际跨 App 授权、在手机撤销、验证容器行为并退出登录。

```sh
export DEVICE_SERIAL='<努比亚的 ADB 序列号>'
profile="$HOME/.memorykit-cloudflare/memorykit-shared"
out="$(mktemp -d)"
adb -s "$DEVICE_SERIAL" reverse --list
adb -s "$DEVICE_SERIAL" shell settings get global http_proxy
python3 android/test-account.py --serial "$DEVICE_SERIAL" \
  --profile "$profile" --out "$out/account" &&
python3 deploy/cloudflare/verify.py --url https://memorykit.xiaopingfeng.com \
  --profile "$profile" --serial "$DEVICE_SERIAL" --agent-consent \
  --reuse-device-login --containers --out "$out/flow"
```

第一条 ADB 检查应无转发表项，第二条应显示未设置代理。成功的云端日志最后记录清理和注销后的 401。两条测试命令分别把本次截图和日志写进 `$out/account` 和 `$out/flow`。如要恢复手机登录，可在 Kit 输入原账号密码。本轮另有 29 项 MemoryKit 本地回归和 8 项云端 Agent 本地回归通过。
