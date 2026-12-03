# 在 Android 上授权 MemoryKit

Agent 可以主动唤起 Android MemoryKit 申请访问某一类记忆，用户确认后返回助手。[调用方式、操作步骤和真机截图](AGENT-CONSENT.md)

MemoryKit 是可独立安装的 Android 原生应用。手机管理授权，Mac 运行 MemoryKit Service 并执行鉴权。出行示例中的 A 和 B 分别是 Mac 上的两个 Agent 进程。App 只调用用户配对、类别、授权和活动记录接口。记忆正文留在服务与获准读取它的 Agent 之间。

## 构建与安装

需要 JDK 17 或 21、Android SDK Platform 35、Android SDK Build Tools 和 ADB。测试使用 Android 16 的 Pixel 10a。APK 的最低版本为 Android 8.0，包名为 `com.fxp.memorykit`。以下命令从仓库根目录执行。

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
(cd android && ./gradlew assembleDebug lintDebug)
adb devices -l
```

在手机上打开 USB 调试，解锁并确认这台电脑的调试授权。下列命令中的设备序列号换成所选手机对应的值。多台设备连接时，每条设备命令均指定同一个序列号。[Android 官方 ADB 使用说明](https://developer.android.com/tools/adb)

```sh
DEVICE_SERIAL='<所选设备序列号>'
adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$DEVICE_SERIAL" reverse tcp:8794 tcp:8794
adb -s "$DEVICE_SERIAL" shell am start -n com.fxp.memorykit/.MainActivity
```

## 连接自己的服务

1. 在 Mac 的仓库根目录运行 `npm run memorykit:service`。如果已有服务运行，直接执行 `curl -fsS http://127.0.0.1:8794/health`，确认返回 `ok=true` 和 `authMode=paired`。
2. 在手机打开 MemoryKit，保留默认服务地址 `http://127.0.0.1:8794`。USB 反向转发将手机上的这个端口接到 Mac 上的同一端口。重新插拔 USB 后，可重做上面的 `adb reverse`。
3. 在“用户配对密钥”输入框填入服务启动时提示的 `owner.key` 内容，点击“打开授权中心”。Mac 默认文件为 `~/.memorykit/pairing/owner.key`。Android 登录页隐藏输入并限制截屏，App 的短期令牌保存在进程内存中。应用进程退出或令牌过期后重新登录。
4. 使用远程服务时，填入该配对服务的 HTTPS 根地址，如 `https://memory.example.org`。App 校验系统信任的证书，明文 HTTP 仅开放给 `127.0.0.1`。服务端解密正文，部署位置决定哪个主机有能力读取它。[服务端 HTTPS 配置](MEMORYKIT-APP.md#在手机上使用)

## 验证出行偏好

1. **手机授权。** 打开“记忆类别 → 出行偏好”。打开 Agent A 的“允许写入”和 Agent B 的“允许读取”。两个卡片应分别显示“只写”和“只读”。新用户的其余权限默认关闭。

   <img src="proof/android-memorykit-granted.png" width="320" alt="Pixel 10a 上 A 只写、B 只读">

2. **Mac 上启动两个 Agent。** 在仓库根目录执行下列命令。每次执行都会创建新的 Agent 会话，B 从服务中查找获准读取的最新出行偏好。

   ```sh
   MEMORYKIT_AGENT_KEY_FILE=~/.memorykit/pairing/agents/agent-a.key \
     node examples/paired-travel.js remember "优先铁路"
   MEMORYKIT_AGENT_KEY_FILE=~/.memorykit/pairing/agents/agent-b.key \
     node examples/paired-travel.js plan "周五去杭州"
   ```

   B 的输出应包含“规划时采用的出行偏好：优先铁路”。

3. **手机撤销。** 关闭 B 的“允许读取”。再次运行 B 的命令，应显示“使用默认行程，没有可用偏好”。已登录的 B 会话访问旧记录也会收到 HTTP 403，A 仍可写入。已交付给 Agent 的副本由该 Agent 持有。

   <img src="proof/android-memorykit-revoked.png" width="320" alt="Pixel 10a 撤销 B 后 A 仍可写">

4. **核对访问。** 返回首页，打开“活动记录”，可看到助手、类别、时间和结果。“已注册助手 → Agent A → 撤销该助手的全部授权”会弹出确认框，确认后 A 的后续写入也会收到 HTTP 403。两个客户端同时更改同一授权时，过时的操作会被拒绝，点“重新获取权限”可加载最新设置。

   <img src="proof/android-memorykit-audit.png" width="320" alt="真机活动记录显示实际读取、写入与拒绝">

## 复跑同一套真机验收

先安装上面的 APK，保持所选手机解锁。脚本需要 Python 3、Pillow、Node.js 和 ADB。若缺 Pillow，可在 Python 虚拟环境中安装 `python -m pip install Pillow`。脚本重启手机上的 MemoryKit 应用，用临时端口、独立目录、一次测试专用的用户和 Agent 密钥运行，结束后移除该转发与测试数据。不会修改日常服务的授权。

```sh
python3 android/test-device.py --serial "$DEVICE_SERIAL" --out /tmp/memorykit-android-proof
```

脚本直接点击真机原生控件。截图来自 ADB 屏幕捕获，已裁去系统栏。日志只记录设备型号、系统版本和验收结果。仓库留有[初始类别截图](proof/android-memorykit-categories.png)、[脱敏验收记录](proof/android-memorykit-test.txt)和[验收脚本](../android/test-device.py)。
