# 游记手帐和周末路书

两款 Android 助手使用本机离线中文转写和云端 BigModel 生成文字。游记手帐把口述片段整理成可编辑的随记，保存到本机并支持分享。周末路书接受自由描述的出行需求，在读取授权有效时，结合已记下的习惯生成行程建议。

[真机验收结果与已知限制](../../docs/TRAVEL-VOICE-ACCEPTANCE.md)。本轮按文字输入复验；完整真人口述尚未验收。

## 口述一篇随记

1. 打开「游记手帐」，点「口述旅途」。首次使用允许麦克风，等待「正在本机听写」。
2. 讲述去过的地方、见闻和感受，讲完点「结束口述」。转写文字会进入「旅途片段」，可以修正同音字、补充标点，或直接键盘输入。第一次准备本机模型需要稍等。
3. 点「帮我写成随记」。文字通过加密通道交给 Agent A，再发送给配置的 BigModel，返回标题和分段正文。用户可以编辑标题和正文。
4. 点「保存随记」，随记与原始片段保存到本机「我的随记」。A 从用户原话里提取明确的出行习惯，按有效授权自动写入 MemoryKit。模型生成的句子不会直接作为长期偏好保存。
5. 首次没有写入授权时，App 说明用途并调起 MemoryKit。只勾选写入，确认后自动继续保存。选择暂时不用时，本机随记已经保存。以后保存无需重复确认。
6. 可通过「我的随记」重新打开已保存的文章，或用「分享随记」打开系统分享面板。保存后点「写下一篇」开始新随记。

## 规划一次实际出行

1. 打开「周末路书」，口述或输入目的地、天数、同行人和具体要求。例如「周末带父母去杭州两天，想逛西湖和博物馆，不要太赶，尽量减少步行」。
2. 点「生成我的行程」。首次缺少读取权限时，在 MemoryKit 批准读取后自动继续。获准的 B 会自行召回偏好，将本次需求和偏好交给 BigModel 生成分段路线。
3. 页面会列出已参考的出行习惯和生成的路线，可更新当前会话或生成新行程，也可以通过系统分享面板分享行程。
4. 从「隐私与记忆权限」打开 MemoryKit 并撤销 B，返回 App 时重新检查原会话。再次生成行程也会被拒并提示重新设置权限。
5. 输入和草稿会在生成失败时保留，可稍后重试。模型输出属于路线建议，当前没有接入实时班次、票价或预订服务。

首日出发时刻由服务端安排：优先采用本次需求中明确的出发时间，再采用记忆中的时间，例如「上午十一点以后出发」「11:30 后出发」「下午两点半出发」。模型只返回有序活动与预计分钟数，服务端从约束时刻生成连续时间表。模型夹带钟点、返回非法时长或活动超出当天时，会拒绝该结果。没有明确钟点时使用标明可调整的建议时间，像「午饭后」这样的模糊表述暂未转换成强制时间约束。交通耗时仍是估算，需要按实际车次调整。

## 语音、模型与记忆边界

语音使用 Vosk 中文小模型在本机转写，最长单次两分钟。App 不保存原始录音，也不上传音频。中文转写可能有同音错误，生成前可编辑。

待整理的文字、规划需求和获准使用的偏好会由 Agent 交给 BigModel 处理，模型提供方是新增的正文处理端点。API Key 仅通过 systemd 凭据传给云 Agent，手机里不包含该 Key。随记正文和列表保存在手机私有目录，系统备份和设备迁移已排除。

MemoryKit Vault 仍只持久保存类别记忆密文。A 的明确习惯规则负责写入，B 负责获准读取及生成，生成完成后再次核验读取权限，防止撤销后仍交付在途结果。已交付的文本无法远程收回。

Vosk Android 与模型许可说明随 APK 打包，版本和模型下载 SHA-256 见 speech-model.json。[Vosk 模型来源](https://alphacephei.com/vosk/models) · [SDK](https://github.com/alphacep/vosk-api)

## 在已授权的测试设备上安装

本版面向单用户 Vault 的受管测试设备。管理员预先登记安装实例，在手机使用时无需填写 URL、申请编号或配对密钥。手机上的 MemoryKit 授权中心需要登录同一个 Vault。使用 Java 21、Python 3、Android SDK 35、ADB，在仓库根目录运行。下方三个域名应替换为本次部署的实际 HTTPS 地址。Agent 地址支持同一主机上的独立路径。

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

先按北京部署说明更新两个 Agent 的程序和 systemd 服务。Gradle 会通过 prepare-speech.py 准备并校验已固定版本的中文离线模型，初次构建需要下载约 42 MB。模型文件不进入 Git。登记命令需要已核验主机密钥的 ECS 管理 SSH 别名，可用 `--ssh-config` 指定独立配置。它核对 APK 摘要，为每个安装实例生成独立的请求密钥和响应密钥，原子更新该角色的登记表并重启对应服务。重复登记同一手机和角色会轮换旧密钥。首次打开 App 会把暂存在应用私有目录的密钥导入 Android Keystore 并删除暂存文件。该登记流程依赖可调试 APK 的 `run-as`。面向公开应用商店的发行还需要正式设备登记流程。[云端安装说明](../../deploy/mobilecloud/systemd/README.md)

## 配置模型

通过已授权的 ECS SSH 别名配置模型，Key 可以是纯文本或配置赋值行。此命令通过 SSH 标准输入传送密钥，存入 root 所有的 0400 文件，再通过 systemd LoadCredential 提供给独立 Agent 用户。两个服务会重启。下方文件位于管理员本机，替换为自己的路径。

```sh
python3 deploy/mobilecloud/agents/configure-model.py \
  --key-file /private/path/to/model-credential \
  --host "$ECS" --model glm-4-flash-250414
```

可用 --ssh-config 指定独立 SSH 配置。当前模型服务为 BigModel 的标准对话补全接口。没有配置模型时，生成端点返回 MODEL_NOT_CONFIGURED，已有记忆 API 继续工作。只有显式请求生成的客户端才调用模型。

## 云端数据路径

手机通过相应 Agent 的 `POST /mobile` 发起请求，应用层使用 AES-256-GCM 加密请求和响应。两个方向使用不同的密钥。认证数据包含协议版本、角色、设备登记标识和方向，响应另绑定原请求的随机数。Agent 校验两分钟时间窗口，并在自己独立的 SQLite 中持久记录已接收的请求随机数，重复提交会被拒绝。手机与 ECS 需启用自动校时。

HTTPS 反向代理可见角色域名、设备登记标识、流量长度和时序。偏好、任务、会话句柄与规划结果封装在密文内。只有对应 App 与 Agent 端点持有通道密钥。A 与 B 继续使用既有的配对、角色隔离、Vault 授权检查和类别密文信封。Vault 持久保存加密后的记忆，A 在加密之前、B 在解密之后可见正文。北京 ECS 的管理员属于信任边界。运维日志只记录固定操作名、状态码、会话模式和固定模型错误码，不记录正文或凭据。手机端的 MemoryKit 登录及授权仍使用原有 HTTPS 控制入口。

## 复跑真机场景

使用专用验收账号。先保证「出行偏好」为空、A/B 没有该类授权，手机已登录 MemoryKit。安装写入端的测试 APK。Android 11 及以上可在主屏或单独的 Android 显示区执行下面流程。

```sh
adb -s "$ANDROID_SERIAL" install -r android/travel-apps/build/outputs/apk/androidTest/writer/debug/travel-apps-writer-debug-androidTest.apk
adb -s "$ANDROID_SERIAL" shell am instrument -w -e display 0 \
  com.fxp.memorykit.travel.journal.test/com.fxp.memorykit.travel.TravelFlow
```

测试在真实界面检查模型生成随记、保存到本机、首次授权、A 连续两次写入仅申请一次授权、B 连续两次新会话生成仅申请一次授权、手机撤销及两种会话被拒。成功时返回 `result=PASS`。测试操作在 A 写入两条合成记忆，并在最后撤销 B 的读取。自行复跑后，可通过 A 已获授权的删除接口清理本轮记录，再在 MemoryKit 关闭 A 的写入。管理员可从各自的 systemd 日志按 `mobile /compose`、`mobile /journal`、`mobile /plan` 核对来源，不必导出正文。

## 在真机上录制三个 App 的切换

可用支持新建显示区的 scrcpy 在同一台 Android 手机上为演示开一个显示区。这样主屏上的通知和其他应用不会进入录像。下面的命令将原生界面写进本机视频，150 秒后自动停止。

```sh
scrcpy --serial "$ANDROID_SERIAL" --new-display=900x1800/360 \
  --no-vd-system-decorations --no-audio --no-playback --time-limit=150 \
  --record=travel-apps.mp4 --start-app=com.fxp.memorykit.travel.journal
```

看到 `New display` 后，记下该行的数字 ID。在第二个终端运行上一节的真机测试，把 `-e display 0` 改成这个 ID。授权页也会在同一个显示区打开。只需以首个手记页面为片头、撤销后路书的拒绝提示为片尾裁切即可。设备需要保持能访问三个 HTTPS 服务的网络。
