# 在 Android 上授权 MemoryKit

Agent 可以主动唤起 Android MemoryKit 申请访问某一类记忆，用户确认后返回助手。[调用方式、操作步骤和真机截图](AGENT-CONSENT.md)

日常版自动连接 Cloudflare。打开 MemoryKit，输入用户名和密码即可管理自己的授权。在助手里首次打开授权页时，登录成功会接着显示那份申请。账号会话有效期为七天，重开 App 会自动恢复；「更多 → 退出登录」可提前退出。

## 构建与安装

需要 JDK 17 或 21、Android SDK Platform 35、Android SDK Build Tools 和 ADB。实测机型包括 Android 16 的 Pixel 10a 和努比亚 P0110。APK 的最低版本为 Android 8.0，包名为 `com.fxp.memorykit`。以下命令从仓库根目录执行。

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
(cd android && ./gradlew assembleDebug lintDebug)
adb devices -l
```

在手机上打开 USB 调试，解锁并确认这台电脑的调试授权。下列命令中的设备序列号换成所选手机对应的值。多台设备连接时，每条设备命令均指定同一个序列号。[Android 官方 ADB 使用说明](https://developer.android.com/tools/adb)

```sh
DEVICE_SERIAL='<所选设备序列号>'
adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$DEVICE_SERIAL" shell am start -n com.fxp.memorykit/.MainActivity
```

## 登录与使用

1. 打开 MemoryKit，输入部署者交付的用户名和密码，点「登录」。该单用户实例和原来管理的记忆库共用身份，已有授权和记忆继续可用。密码输入框支持 Android 密码管理器自动填充。
2. 打开「记忆类别 → 出行偏好」管理 A 的写入和 B 的读取。也可以直接点出行助手发起的申请，在 MemoryKit 内选择允许的操作。[助手发起申请的完整步骤](AGENT-CONSENT.md)
3. 撤销授权后，B 的旧会话和新会话再次访问都会收到 403。到「活动记录」查看读写结果。登录过期或主动退出后，下一次操作会提示重新登录。

手机使用 Android Keystore 加密保存会话令牌，账号密码无需写进 APK。管理员部署另一个实例时，可在构建命令中指定 HTTPS 根地址，例如 `./gradlew -PmemoryKitOrigin=https://memory.example.org :app:assembleDebug`。密码由部署者在仓库外的专用配置目录内交付。[部署与账号维护](CLOUDFLARE.md#部署到另一个-cloudflare-账号)

## 验证账号登录和跨应用授权

[网页端登录截图](proof/account-login-web.png)和 [Pixel 登录后的原申请](proof/account-login-consent.png)展示了两个入口。Android 登录页启用了系统截屏保护，真机取证在成功登录后进行。A 只写、B 新会话只读的命令、密钥分发和结果见[公网出行偏好手册](CLOUDFLARE.md#授权并验证出行偏好)。可以对照[授权后](proof/android-memorykit-granted.png)、[撤销后](proof/android-memorykit-revoked.png)和[访问记录](proof/android-memorykit-audit.png)检查结果。

在部署者的 Mac 上运行下面的回归，可验证输错密码、登录后回到原申请、重启免登录。脚本使用同一调试签名的测试 APK，对两个合成申请都点拒绝，最后保留该手机的账号登录状态。测试结果包含脱敏记录与授权页截图。

```sh
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
python3 android/test-account.py --serial "$DEVICE_SERIAL" \
  --profile "$HOME/.memorykit-cloudflare/memorykit-shared" --out /tmp/memorykit-account-proof
```

Pixel 10a 已通过直连 HTTPS 的登录和进程重启验收。最终版本复验时，手机网络出现域名解析及 TLS 连接失败，使用仅对测试进程生效的 USB HTTPS CONNECT 转发完成同样的验证，证书仍由手机校验。测试脚本支持 `--device-proxy-port` 指定已经转发的本机代理端口。[本轮脱敏验收记录](proof/account-login-test.txt)

## 努比亚 P0110 公网直连

2026-12-04 在 USB 保持连接、手机走 Wi-Fi 的条件下，重新验证了从账号登录、助手唤起到手机撤销的完整流程。[本机容器验收的八张截图](REPORT-NUBIA-20261204.md#本机-agent-容器实测)。随后在相同手机上验证了两个已部署的云端 Worker，从逐项授权、跨会话召回到手机撤销后的首次访问拒绝。[云端 Agent 验收、七张新截图及脱敏日志](REPORT-NUBIA-20261204.md#云端-a-和-b-实测)

安装 1.2.1 或更新版本并登录。日常版自动使用 `https://memorykit.xiaopingfeng.com`，手机可以用自己的 Wi-Fi 访问它。从原域名升级后若看到登录页，使用原账号登录即可，手机无需配置 URL、代理或配对密钥。

1. 在出行助手内打开申请，核对申请者和「出行偏好」，分别允许 A 写入、B 读取。
2. A 在自己的进程里写入一条合成偏好，B 在新进程里规划行程并自动召回。
3. 在授权中心收回 B 的读取权限，B 的现有会话和新会话都应收到 403。

<img src="proof/nubia-direct-write.png" width="248" alt="努比亚上 A 的写入授权页"> <img src="proof/nubia-direct-read.png" width="248" alt="努比亚上 B 的读写申请页">

[直连验收的脱敏日志](proof/nubia-direct.txt)。若要在实验设备上复跑，先按上节命令安装测试 APK，确保测试账号没有已有出行授权，然后在仓库根目录执行下列命令。

```sh
python3 deploy/cloudflare/verify.py --url https://memorykit.xiaopingfeng.com \
  --profile "$HOME/.memorykit-cloudflare/memorykit-shared" --serial "$DEVICE_SERIAL" \
  --device-decisions unplugged --containers --out /tmp/memorykit-unplugged
```

看到 `ARMED` 后，保持手机解锁并拔掉 USB 线。手机上的测试程序会检查 USB 已断开且没有有线供电，然后在原生授权页操作。Mac 通过 HTTPS 查询两份请求的结果、执行两个 Agent 的任务、撤销测试授权并清理合成记录。申请有效期为五分钟，超时后重新运行命令。使用 `--device-decisions direct` 可在连接 USB 调试且无 ADB 反向转发时走同一公网流程并保存两张手机截图。

## 复跑同一套真机验收

USB 回归使用独立包名和回环测试版，日常版继续指向云服务。保持所选手机解锁。脚本需要 Python 3、Pillow、Node.js 和 ADB。若缺 Pillow，可在 Python 虚拟环境中安装 `python -m pip install Pillow`。脚本重启手机上的 MemoryKit 应用，用临时端口、独立目录、一次测试专用的用户和 Agent 密钥运行，结束后移除该转发与测试数据。不会修改日常服务的授权。

```sh
(cd android && ./gradlew -PmemoryKitUsbTest :app:assembleDebug)
adb -s "$DEVICE_SERIAL" install -r android/app/build-usb-test/outputs/apk/debug/app-debug.apk
python3 android/test-device.py --serial "$DEVICE_SERIAL" --out /tmp/memorykit-android-proof
```

脚本直接点击真机原生控件。截图来自 ADB 屏幕捕获，已裁去系统栏。日志只记录设备型号、系统版本和验收结果。仓库留有[初始类别截图](proof/android-memorykit-categories.png)、[脱敏验收记录](proof/android-memorykit-test.txt)和[验收脚本](../android/test-device.py)。
