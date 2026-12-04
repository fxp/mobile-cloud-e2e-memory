# 努比亚 P0110 的 MemoryKit 全流程验收

2026 年 12 月 4 日，北京时间 13:26 至 13:31 完成登录和共享主流程，13:34 完成手机收尾。**通过。** 努比亚上的出行助手成功唤起 MemoryKit。用户给 A 只写、B 只读的出行偏好权限，B 在新进程中自动召回了 A 加密写入的合成偏好。随后在手机上关闭 B 的读取权限，B 的旧会话和新会话再次查询列表、读取详情均被拒绝。[下载四页图文 PDF](../output/pdf/nubia-memorykit-2026-12-04.pdf)

## 测试环境

| 位置 | 本轮配置和观测 |
| --- | --- |
| 努比亚 P0110 | Android 16，MemoryKit 1.2.1（构建号 4），独立「出行助手」App |
| 手机到云端 | USB 全程连接，用于操作与截图。公网默认路由为 Wi-Fi 接口 `wlan0`，ADB 反向转发为空，系统 HTTP 代理未设置。手机直接请求健康检查得到 HTTP 200，TLS 校验值为 0。[网络记录](proof/nubia-20261204/network.txt) |
| 云服务 | `https://memorykit.xiaopingfeng.com`，Cloudflare Worker 与 SQLite-backed Durable Object，内容模式为 `agent-envelope-v1` |
| 两个 Agent | 测试 Mac 上的独立 Linux 容器，各自只挂载本角色的配对凭据及内容密钥。B 的新规划进程只收到行程任务 |
| 数据 | 使用本轮生成的合成出行偏好。日志保留断言、状态码和密文摘要；截图保留应用界面 |

## 按操作顺序复核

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

## 复跑本轮验收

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
