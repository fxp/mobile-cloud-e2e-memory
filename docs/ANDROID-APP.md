# 在 Android 上授权 MemoryKit

Agent 可以主动唤起 Android MemoryKit 申请访问某一类记忆，用户确认后返回助手。[授权操作和 SDK 接口](AGENT-CONSENT.md)

日常版自动连接构建时指定的 HTTPS 服务。打开 MemoryKit，输入用户名和密码即可管理自己的授权。在助手里首次打开授权页时，登录成功会接着显示那份申请。账号会话有效期为七天，重开 App 会自动恢复；「更多 → 退出登录」可提前退出。

## 构建与安装

需要 JDK 17 或 21、Android SDK Platform 35、Android SDK Build Tools 和 ADB。APK 的最低版本为 Android 8.0，包名为 `com.fxp.memorykit`。以下命令从仓库根目录执行。

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
# 构建方设为目标服务的可信 HTTPS 根地址。
export MEMORYKIT_PUBLIC_ORIGIN="https://memory.example.org"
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

1. 打开 MemoryKit，输入部署者交付的用户名和密码，点「登录」。密码输入框支持 Android 密码管理器自动填充。
2. 打开「记忆类别 → 出行偏好」管理 A 的写入和 B 的读取。也可以直接点出行助手发起的申请，在 MemoryKit 内选择允许的操作。[助手发起申请的完整步骤](AGENT-CONSENT.md)
3. 撤销授权后，B 的旧会话和新会话再次访问都会收到 403。到「活动记录」查看读写结果。登录过期或主动退出后，下一次操作会提示重新登录。

手机使用 Android Keystore 加密保存会话令牌，账号密码无需写进 APK。管理员部署另一个实例时，可在构建命令中指定 HTTPS 根地址，例如 `./gradlew -PmemoryKitOrigin=https://memory.example.org :app:assembleDebug`。密码由部署者在仓库外的专用配置目录内交付。[部署与账号维护](CLOUDFLARE.md#部署自己的实例)

## 验证账号登录和跨应用授权

在部署者的 Mac 上运行下面的回归，可验证输错密码、登录后回到原申请、重启免登录。脚本使用同一调试签名的测试 APK，对两个合成申请都点拒绝，最后保留该手机的账号登录状态。测试结果包含脱敏记录与授权页截图。

```sh
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
python3 android/test-account.py --serial "$DEVICE_SERIAL" \
  --url "$MEMORYKIT_PUBLIC_ORIGIN" --profile "$HOME/.memorykit-cloudflare/my-memorykit" --out /tmp/memorykit-account-proof
```

## 复跑同一套真机验收

USB 回归使用独立包名和回环测试版，日常版继续指向云服务。保持所选手机解锁。脚本需要 Python 3、Pillow、Node.js 和 ADB。若缺 Pillow，可在 Python 虚拟环境中安装 `python -m pip install Pillow`。脚本重启手机上的 MemoryKit 应用，用临时端口、独立目录、一次测试专用的用户和 Agent 密钥运行，结束后移除该转发与测试数据。不会修改日常服务的授权。

```sh
(cd android && ./gradlew -PmemoryKitUsbTest :app:assembleDebug)
adb -s "$DEVICE_SERIAL" install -r android/app/build-usb-test/outputs/apk/debug/app-debug.apk
python3 android/test-device.py --serial "$DEVICE_SERIAL" --out /tmp/memorykit-android-proof
```

脚本直接点击真机原生控件。截图来自 ADB 屏幕捕获，已裁去系统栏。日志只记录设备型号、系统版本和验收结果。
