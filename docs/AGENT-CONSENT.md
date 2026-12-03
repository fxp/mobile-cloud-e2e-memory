# 从 Agent 打开 MemoryKit，授权出行偏好

在出行助手里点「打开 MemoryKit 授权」，手机会切换到独立的 MemoryKit App。用户可以看到是哪一个 Agent、要访问哪一类记忆、打算怎样使用，再逐项勾选「读取」或「写入」。确认后回到助手。云端 Agent 也可以生成申请链接，让用户在 Android 手机上打开。

## 在手机上试用

1. 准备已配对的 MemoryKit 服务。现有 Cloudflare 实例的服务地址是 `https://memorykit-shared.fxp007.workers.dev`。用户使用自己的 `owner.key`，每个 Agent 使用各自的 `pairing.key`。如需部署自己的实例，按[Cloudflare 部署与配对说明](CLOUDFLARE.md)生成独立凭据。
2. 在已开启 USB 调试的 Android 手机上安装 MemoryKit 和示例「出行助手」。从仓库根目录执行以下命令。需要 JDK 17 或 21、Android SDK 35 和 ADB。

   ```sh
   export ANDROID_HOME="$HOME/Library/Android/sdk"
   export JAVA_HOME="$(/usr/libexec/java_home -v 21)"   # macOS
   (cd android && ./gradlew assembleDebug)
   adb devices -l
   DEVICE_SERIAL='<所选手机的序列号>'
   adb -s "$DEVICE_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
   adb -s "$DEVICE_SERIAL" install -r android/agent-demo/build/outputs/apk/debug/agent-demo-debug.apk
   ```

3. 在手机上打开 MemoryKit，检查服务地址，输入用户配对密钥，点「打开授权中心」。App 记住上次成功连接的地址。用户令牌只在进程内存中保存，过期时会再次提示登录。手机直接通过 HTTPS 访问 Cloudflare。
4. 在 Agent 所在机器运行下方命令。命令使用 **B 自己的配对文件**，输出一条手机链接和一个申请编号，并等待用户决定。用途会展示给用户和服务，填写功能说明即可。

   ```sh
   export MEMORYKIT_URL=https://memorykit-shared.fxp007.workers.dev
   profile="$HOME/.memorykit-cloudflare/memorykit-shared"
   MEMORYKIT_AGENT_KEY_FILE="$profile/agent-b/pairing.key" \
     node examples/request-authorization.js agent-b mk.type.preference.travel read,write "根据出行偏好规划行程"
   ```

5. 在「出行助手」中填入申请编号，点「打开 MemoryKit 授权」。也可以把命令输出的 HTTPS 链接发给用户，用户在 Android Chrome 打开后点同名按钮。云端 Agent 通过自己的产品界面交付链接；HTTPS 页面只负责唤起手机上的 Kit。
6. 在 MemoryKit 核对 **Agent B · agent-b**、服务域名和「出行偏好」。只勾选「读取出行偏好」，点「允许所选权限」。调用方回到前台。终端应输出 `"status":"approved"` 和 `"approved":["read"]`。新申请里的操作均默认未选。点「拒绝申请」会结束这次申请；按系统返回键会退出授权页，未决定的申请在签发五分钟后失效。

   <img src="proof/agent-consent-prompt.png" width="300" alt="Pixel 10a 上 Agent B 申请读写，用户只选读取">  <img src="proof/agent-consent-return.png" width="300" alt="MemoryKit 处理后返回出行助手">

7. 把第 4 步命令中的配对文件换成 `agent-a/pairing.key`，参数换成 `agent-a mk.type.preference.travel write "保存用户选择的交通方式"`。通过手机同意写入。A 的后端可以执行 `remember`，B 的新会话执行 `plan` 后会自动召回并解密这条偏好。实际执行命令和两端内容密钥的配置见[出行示例](CLOUDFLARE.md#授权并验证出行偏好)。
8. 回到 MemoryKit 首页，进入「记忆类别 → 出行偏好」，关闭 B 的读取开关。此后 B 的已有会话和新登录会话在下一次列表或详情请求立即收到 403。以前批准的申请仍可查询到历史决定，重复提交会返回 409。已经交付给 B 的明文副本需要由 B 自行管理。

   <img src="proof/agent-consent-revoked.png" width="300" alt="撤销 B 后，A 仍然只写">

## 自己的 Agent 如何接入

**Agent 后端创建申请。** 使用该用户对应的 Agent 会话令牌。每份申请选一个目录类别，可同时申请读取和写入。用户可同意其中任意一项。需要多个类别时分别发起。

```http
POST /v1/mk/requests
Authorization: Bearer <agent-session>
Content-Type: application/json

{"type":"mk.type.preference.travel","operations":["read","write"],"purpose":"根据出行偏好规划行程"}
```

创建成功返回 201，包含 `id`、`agentId`、`type`、`operations`、`expiresAt`、`status` 和 `launchUri`。服务从认证会话取得 Agent 身份，从注册目录取得名称。把申请编号交给自己的移动前端，或把可信服务根地址与 `/memorykit/open.html#<id>` 拼成手机链接。编号只定位申请，持有编号仍需独立登录才能读取或决定。用途和授权元数据对服务可见。

**Android 前端唤起 Kit。** 引入仓库的 `:client` 模块，或将构建出的 `android/client/build/outputs/aar/client-debug.aar` 加入宿主项目。示例 App 直接依赖该模块。下例使用 AndroidX Activity Result API；普通 Activity 也可使用 `MemoryKit.requestAuthorization(activity, id, requestCode)`。

```java
import com.fxp.memorykit.client.MemoryKit;

// launchForResult 是宿主注册的 StartActivityForResult launcher。
launchForResult.launch(MemoryKit.authorizationIntent(requestId));

// 在 result callback 中，与当前申请编号匹配。
String decision = MemoryKit.decision(requestId, result.getResultCode(), result.getData());
```

SDK 将 Intent 指向 `com.fxp.memorykit`。调用前端应处理未安装时的 `ActivityNotFoundException`。申请编号可在前端保存以应对系统重建。回调只有申请编号和状态，取消时 SDK 返回 `null`。用户令牌、Agent 配对密钥、内容私钥和记忆正文都不经过回调。[完整可运行的调用方](../android/agent-demo/src/main/java/com/fxp/memorykit/demo/TripActivity.java)

**Agent 后端查询结果并访问记忆。** 使用申请者自己的令牌轮询 `GET /v1/mk/requests/<id>`。终态为 `approved`、`denied` 或 `expired`，部分同意时检查 `approved` 数组。每次记忆 API 调用仍检查当前权限。要查看当前有效范围，读取 `GET /v1/mk/status`。拒绝新申请会保留此前已有的权限。

| 操作 | 预期结果 |
| --- | --- |
| 已认证的申请者或对应用户读取申请 | 200 |
| 其他 Agent 查询这份申请 | 404 |
| Agent 提交审批 | 403 |
| 用户提交超出申请范围的权限 | 400 |
| 用户通过 Kit 提交 `POST /v1/mk/requests/<id>/decision`，正文为 `{"approved":["read"]}` 或 `{"approved":[]}` | 200 |
| 同一申请再次提交，或给过期申请授权 | 已决定返回 409，过期返回 410 |

## 实测与复跑

2026 年 12 月 3 日在 Pixel 10a 上验证。服务运行在公网 Cloudflare Worker 和 Durable Object。手机运行两个不同包名的 App，通过系统 Intent 切换。Cloudflare 版本使用 Agent 端信封加密，A 持有加密公钥，B 持有内容私钥。用户批准新的读取方时，内容私钥的配置仍需按部署手册完成。Node 本机配对服务也支持同一申请协议，本机版本由服务解密记忆，适用于信任该主机的场景。本机服务重启后需要重新发起待批申请，已授予的权限会保留。

在专用实例上复跑，先安装两个 APK。验收脚本会检查测试前 A、B 都没有出行授权，使用合成数据，结束后删除本轮记忆和测试授权。脚本需要 Python 3、Pillow、ADB、Node.js；启用容器选项还需 Docker 和 `node:20-alpine` 镜像。

```sh
python3 deploy/cloudflare/verify.py --url "$MEMORYKIT_URL" --profile "$profile" \
  --serial "$DEVICE_SERIAL" --agent-consent --containers --out /tmp/memorykit-consent-proof
```

[脱敏验收日志](proof/agent-consent-acceptance.txt) · [真机访问记录](proof/agent-consent-audit.png) · [本机协议回归测试](../test/memorykit-app.test.js)
