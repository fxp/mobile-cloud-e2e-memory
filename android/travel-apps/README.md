# 游记手帐和周末路书

游记手帐围绕旅途随记工作。用户输入旅途片段，点击「整理成游记」，App 保留原文、整理分段并保存到本机。写入 Agent 会提取其中明确表达的出行习惯，供下次规划使用。周末路书围绕目的地生成一日游，把读取 Agent 召回的习惯放进交通安排。景点路线采用内置建议。

## 日常使用

1. 在「游记手帐」写下旅途片段，比如「周六去了杭州，沿苏堤慢慢散步。我通常优先坐高铁，喜欢靠窗，上午十一点以后出发。」点「整理成游记」。
2. 首次发现可保存的出行习惯、且尚未获得权限时，App 提示记忆用途。点「前往授权」，在 MemoryKit 勾选写入并确认。返回后自动完成本次保存。也可以选择「暂时不用」，游记已保存在本机。
3. 以后整理游记时，Agent 根据服务端仍有效的写入授权自动保存明确的出行习惯，无需逐条批准。单次「今天坐了飞机」和否定表达不作为本版提取的习惯。
4. 在「周末路书」选择目的地，点「生成我的行程」。首次读取需要授权，确认后自动继续规划。之后生成新行程会在新会话中自动召回。
5. 两款 App 均可通过「隐私与记忆权限」打开 MemoryKit。撤销 B 后，返回现有行程会重新校验并隐藏已显示的偏好。再次生成行程时会提示重新设置权限。撤销 A 后，下次游记仍保存在本机，自动同步被拒并提示重新授权。

权限由服务端逐次检查。App 不把首次授权保存成永久允许，也不在每次写入时弹窗。确认只发生在首次缺少权限、权限过期或用户撤销之后。用户拒绝后，App 等待下一次主动操作。

游记正文在手机私有存储持久保存。为提取习惯，正文通过加密通道交给 A 临时处理，Vault 仅保存提取出的类别记忆密文。当前提取使用中文显式习惯规则，游记整理保留原文字句。该版未接入生成式模型。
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

测试在真实界面依次检查首次授权、A 连续两次写入仅申请一次授权、B 连续两次新会话召回仅申请一次授权、手机撤销及两种会话被拒。成功时返回 `result=PASS`。测试操作在 A 写入两条合成记忆，并在最后撤销 B 的读取。自行复跑后，可通过 A 已获授权的删除接口清理本轮记录，再在 MemoryKit 关闭 A 的写入。管理员可从各自的 systemd 日志按 `mobile /remember`、`mobile /plan` 核对来源，不必导出正文。

## 在真机上录制三个 App 的切换

可用支持新建显示区的 scrcpy 在同一台 Android 手机上为演示开一个显示区。这样主屏上的通知和其他应用不会进入录像。下面的命令将原生界面写进本机视频，150 秒后自动停止。

```sh
scrcpy --serial "$ANDROID_SERIAL" --new-display=900x1800/360 \
  --no-vd-system-decorations --no-audio --no-playback --time-limit=150 \
  --record=travel-apps.mp4 --start-app=com.fxp.memorykit.travel.journal
```

看到 `New display` 后，记下该行的数字 ID。在第二个终端运行上一节的真机测试，把 `-e display 0` 改成这个 ID。授权页也会在同一个显示区打开。只需以首个手记页面为片头、撤销后路书的拒绝提示为片尾裁切即可。设备需要保持能访问三个 HTTPS 服务的网络。
