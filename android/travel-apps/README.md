# 行囊手记和周末路书

两款可分别安装的 Android App 连接北京移动云的两个 Agent。行囊手记调用 Agent A 保存交通、座位和时间偏好。周末路书把目的地交给 Agent B，每次点击「新建行程并规划」都创建一个新的服务端会话。B 按当前授权查询 Vault、解开记忆信封，App 将返回的交通偏好与所选目的地的一日游路线一起展示。路线景点为 App 内置建议。

## 在手机上体验

1. 打开「行囊手记」，选择交通方式、座位和最早出发时间。
2. 点「授权写入出行偏好」。MemoryKit 会显示 Agent A 的申请。勾选「写入出行偏好」，点「允许所选权限」返回手记，再点「保存到 MemoryKit」。
3. 打开「周末路书」，选择杭州或苏州。点「授权读取出行偏好」，在 MemoryKit 批准 Agent B 的读取申请。
4. 点「新建行程并规划」。交通安排显示刚保存的偏好，下面是一日路线。B 的业务输入只有目的地规划任务。点「更新当前行程」会沿用当前会话重新核验读取权限。
5. 在周末路书点「管理 MemoryKit 授权」，打开「出行偏好」，关闭 Agent B 的读取权限。返回路书，当前行程会重新请求授权状态。再次新建行程也会显示读取被拒。撤销只约束此后的访问，已经交付的正文无法远程收回。

## 在已授权的测试设备上安装

本版面向单用户 Vault 的受管测试设备。管理员预先登记安装实例，在手机使用时无需填写 URL、申请编号或配对密钥。手机上的 MemoryKit 授权中心需要登录同一个 Vault。使用 Java 21、Android SDK 35、ADB，在仓库根目录运行。下方三个域名应替换为本次部署的实际 HTTPS 地址。Agent 地址支持同一主机上的独立路径。

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
android/gradlew -p android \
  -PmemoryKitOrigin=https://vault.example.org \
  -PtravelWriterUrl=https://agent-a.example.org \
  -PtravelPlannerUrl=https://agent-b.example.org \
  :travel-apps:assembleWriterDebug :travel-apps:assemblePlannerDebug \
  :travel-apps:assembleWriterDebugAndroidTest
python3 android/travel-apps/enroll.py --serial "$ANDROID_SERIAL" --host "$ECS"
```

先按北京部署说明更新两个 Agent 的程序和 systemd 服务。登记命令需要已核验主机密钥的 ECS 管理 SSH 别名，可用 `--ssh-config` 指定独立配置。它核对 APK 摘要，为每个安装实例生成独立的请求密钥和响应密钥，原子更新该角色的登记表并重启对应服务。重复登记同一手机和角色会轮换旧密钥。首次打开 App 会把暂存在应用私有目录的密钥导入 Android Keystore 并删除暂存文件。该登记流程依赖可调试 APK 的 `run-as`。面向公开应用商店的发行还需要正式设备登记流程。[云端安装说明](../../deploy/mobilecloud/systemd/README.md)

## 云端数据路径

手机通过相应 Agent 的 `POST /mobile` 发起请求，应用层使用 AES-256-GCM 加密请求和响应。两个方向使用不同的密钥。认证数据包含协议版本、角色、设备登记标识和方向，响应另绑定原请求的随机数。Agent 校验两分钟时间窗口，并在自己独立的 SQLite 中持久记录已接收的请求随机数，重复提交会被拒绝。手机与 ECS 需启用自动校时。

HTTPS 反向代理可见角色域名、设备登记标识、流量长度和时序。偏好、任务、会话句柄与规划结果封装在密文内。只有对应 App 与 Agent 端点持有通道密钥。A 与 B 继续使用既有的配对、角色隔离、Vault 授权检查和类别密文信封。Vault 持久保存加密后的记忆，A 在加密之前、B 在解密之后可见正文。北京 ECS 的管理员属于信任边界。运维日志只记录固定操作名、状态码和会话模式。手机端的 MemoryKit 登录及授权仍使用原有 HTTPS 控制入口。

## 复跑真机场景

使用专用验收账号。先保证「出行偏好」为空、A/B 没有该类授权，手机已登录 MemoryKit。安装写入端的测试 APK。Android 11 及以上可在主屏或单独的 Android 显示区执行下面流程。

```sh
adb -s "$ANDROID_SERIAL" install -r android/travel-apps/build/outputs/apk/androidTest/writer/debug/travel-apps-writer-debug-androidTest.apk
adb -s "$ANDROID_SERIAL" shell am instrument -w -e display 0 \
  com.fxp.memorykit.travel.journal.test/com.fxp.memorykit.travel.TravelFlow
```

测试在真实界面依次检查授权前拒绝、A 只写、B 只读、新会话召回、手机撤销及两种会话被拒。成功时返回 `result=PASS`。测试操作在 A 写入一条合成记忆，并在最后撤销 B 的读取。自行复跑后，可通过 A 已获授权的删除接口清理本轮记录，再在 MemoryKit 关闭 A 的写入。管理员可从各自的 systemd 日志按 `mobile /remember`、`mobile /plan` 核对来源，不必导出正文。

## 在真机上录制三个 App 的切换

可用支持新建显示区的 scrcpy 在同一台 Android 手机上为演示开一个显示区。这样主屏上的通知和其他应用不会进入录像。下面的命令将原生界面写进本机视频，150 秒后自动停止。

```sh
scrcpy --serial "$ANDROID_SERIAL" --new-display=900x1800/360 \
  --no-vd-system-decorations --no-audio --no-playback --time-limit=150 \
  --record=travel-apps.mp4 --start-app=com.fxp.memorykit.travel.journal
```

看到 `New display` 后，记下该行的数字 ID。在第二个终端运行上一节的真机测试，把 `-e display 0` 改成这个 ID。授权页也会在同一个显示区打开。只需以首个手记页面为片头、撤销后路书的拒绝提示为片尾裁切即可。设备需要保持能访问三个 HTTPS 服务的网络。
