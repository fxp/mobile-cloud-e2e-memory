# 在 Cloudflare 上使用 MemoryKit

[线上授权中心](https://memorykit.xiaopingfeng.com/memorykit/) · [服务健康检查](https://memorykit.xiaopingfeng.com/health)

这是一个独立的单用户实例，已注册 Agent A 和 Agent B。Worker 提供 HTTPS API 和授权网页，SQLite-backed Durable Object 持久保存授权、短期会话、密文信封和审计。每次访问都从同一个对象检查当前授权。Mac 关机后云服务仍然可用。示例 Agent 可在拥有对应密钥的其他主机上运行。[Cloudflare Durable Objects 文档](https://developers.cloudflare.com/durable-objects/get-started/)

Android 日常版和 Agent 的申请链接使用 `memorykit.xiaopingfeng.com`。该域名绑定在同一个 Worker 上，已有账号、授权和密文记录继续使用原来的 Durable Object。旧版客户端仍可通过原 workers.dev 入口访问。切换到新域名的 APK 后，首次使用可能需要重新登录一次。[Cloudflare 自定义域名机制](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

## 把 A 和 B 部署成云端服务

线上有三个独立 Worker。手机继续连接 `memorykit.xiaopingfeng.com`。A 在 `memorykit-agent-a.xiaopingfeng.com` 接收写入任务，B 在 `memorykit-agent-b.xiaopingfeng.com` 接收行程任务。两个 Agent 通过 Service Binding 访问已有 MemoryKit Worker，每次读写都会检查当前授权。Mac 可以在部署后退出。[Cloudflare Service Bindings](https://developers.cloudflare.com/workers/wrangler/configuration/#service-bindings)

A 只持有自己的配对凭据、调用密钥和出行类别公钥。B 只持有自己的配对凭据、调用密钥和类别私钥。三者使用不同的 Worker 配置，MemoryKit 存储服务收到的是密文信封。云端 A 加密前、云端 B 解密后会在各自的运行内存处理正文；采用同一云厂商时，该厂商仍属于 Agent 的运行环境信任边界。服务关闭应用可观测日志，响应均设置为 `no-store`。[Cloudflare Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

先部署 MemoryKit，再把 `deploy/cloudflare/agents/agent-{a,b}.jsonc` 中的域名和服务绑定名称调整到目标实例。用已有配对目录逐个发布。

```sh
profile="$HOME/.memorykit-cloudflare/memorykit-shared"
python3 deploy/cloudflare/agents/deploy.py agent-a --profile "$profile"
python3 deploy/cloudflare/agents/deploy.py agent-b --profile "$profile"
```

部署程序在对应角色目录生成并复用 `invoke.key`，通过临时文件一次上传这个角色的三个 Secrets。把调用密钥通过安全渠道交给对应的调用后端。调用方使用 HTTPS POST、JSON 和 `Authorization: Bearer <本角色的调用密钥>`，禁止将密钥放入请求 URL 或前端 App。

| 服务和路径 | 请求体 | 响应 |
| --- | --- | --- |
| A 或 B 的 `/authorize` | `{"purpose":"根据出行偏好规划行程","operations":["read"]}`，按 Agent 需要指定操作 | 201，返回原生唤起地址 `launchUri` 及短期申请 ID。出行助手使用 Android SDK 唤起 Kit，用户在手机确认。 |
| A 的 `/remember` | `{"preference":"优先铁路"}` | 授权后 201，A 加密后提交并返回记录 ID。 |
| B 的 `/plan` | `{"task":"规划周五行程"}` | 每次默认新登录。授权后 200，B 自动查找最新一条偏好并解密。没有记录时使用默认行程，读取权限被撤销时返回 403。 |
| B 的 `/session/close` | `{}` 并携带 `X-Agent-Session` | 200，注销持续会话。 |

同一对话要复用 B 会话时，在首次 `/plan` 的请求体中增加 `"keepSession":true`，以后的请求将返回的 `session` 放入 `X-Agent-Session`。此句柄为短期加密凭据，十分钟内有效，调用方仍需自己的调用密钥。B 每次都重新检查读取权限。手机撤销后，旧会话的下一次规划也只返回拒绝码。[努比亚云端双 Agent 实测与复跑命令](REPORT-NUBIA-20261204.md#云端-a-和-b-实测)

## 授权并验证出行偏好

1. 打开线上授权中心或 Android MemoryKit，使用部署者交付的用户名和密码登录。Android 日常版自动连接本实例，登录页只有这两个输入框。现有账号仍管理同一份 A、B 授权。
2. 进入「记忆类别 → 出行偏好」，在 A 下启用写入，在 B 下启用读取。

   ![线上授权，A 只写、B 只读](proof/cloudflare-memorykit-grant.png)

3. 从仓库根目录运行两个独立的 Agent 进程。A 加密并上传一条出行偏好；B 只收到行程任务，在新会话中查询最新获准读取的记录，并在本地解密。

   ```sh
   profile="$HOME/.memorykit-cloudflare/memorykit-shared"
   export MEMORYKIT_URL=https://memorykit.xiaopingfeng.com
   MEMORYKIT_AGENT_KEY_FILE="$profile/agent-a/pairing.key" \
   MEMORYKIT_ENVELOPE_KEY_FILE="$profile/agent-a/travel.public.pem" \
     node examples/paired-travel.js remember "优先铁路"

   MEMORYKIT_AGENT_KEY_FILE="$profile/agent-b/pairing.key" \
   MEMORYKIT_ENVELOPE_KEY_FILE="$profile/agent-b/travel.private.pem" \
     node examples/paired-travel.js plan "周五去杭州"
   ```

   预期由 B 输出“周五去杭州 · 规划时采用的出行偏好：优先铁路”。分机运行时，A、B 各自接收对应子目录；用户配对密钥由用户保管。

4. 在网页关闭 B 的“允许读取”。再次运行 B 的命令，它将使用默认行程。旧会话再次读取原记录也会收到 HTTP 403。打开“活动记录”可查看授权变更及被拒绝的读取。

   ![线上撤销 B 的读取权限](proof/cloudflare-memorykit-revoke.png)

## 云端可以看到什么

| 位置 | 可见内容 |
|---|---|
| Agent A | 自己输入的正文、该类别的 RSA 公钥、自己的配对密钥 |
| Cloudflare | 类型、随机记录 ID、Agent、时间、访问结果、密文长度和加密信封；通过 HTTPS 验证登录凭据，持久配置保存加盐密码校验值及配对摘要 |
| Agent B | 自己的配对密钥、该类别的 RSA 私钥，以及服务按当前授权返回的信封及其解密结果 |
| 用户授权 App | 权限、类别和审计元数据 |

A 为每条记忆随机生成 AES-256-GCM 密钥和 IV，使用 RSA-3072 OAEP/SHA-256 封装该密钥。认证数据绑定协议版本、记录 ID 和类别。B 解密前核对类别和 ID。Cloudflare 不持有类别私钥，读取接口返回信封。已下载的信封与已取得的明文可被 Agent 留存，撤销阻止后续云端读取。

云实例复用 9 类记忆目录和已有授权客户端。随附配对工具只为本次“出行偏好”生成内容密钥；扩展其他类别或读取方时，须另外向相应 Agent 安全分发该类别的内容密钥。网页上的授权开关控制服务端读写权限。

## 本次实测

2026-12-03，用户在公网网页上完成授权与撤销。A、B 分别在本机 Docker 的两个独立 Linux 容器中运行，每个容器只挂载自己的配对密钥和该角色的内容密钥。B 跨会话召回后，撤销使 B 的新旧会话均收到 403。验收结束后已删除合成记忆，A、B 的测试授权均已清除。随后在 Pixel 10a 上完成了独立 Agent 唤起 Kit、逐项授权、公网召回和撤销的真机验收。[操作步骤与真机日志](AGENT-CONSENT.md)

努比亚 P0110 在同一 Wi-Fi 下访问旧入口时 TCP 连接超时。切换到自定义域名后，手机通过了 HTTPS 证书校验、账号登录和逐项授权。两个独立的 Agent 容器完成了共享与撤销验收。[努比亚操作步骤、截图与日志](ANDROID-APP.md#努比亚-p0110-公网直连)

## 复跑公网验收

在没有既有出行授权的专用实例上执行。脚本分别启动 A 和 B，校验新会话召回、反向越权、跨类别拒绝、撤销及注销，并在结束时删除测试记录和测试授权。测试审计保留在服务中。日志只记录检查结果与密文摘要。

```sh
docker pull node:20-alpine
python3 deploy/cloudflare/verify.py \
  --url "$MEMORYKIT_URL" --profile "$profile" \
  --containers --out /tmp/memorykit-cloud-proof
```

加入 `--manual-consent` 可按照终端提示在网页上实际授权和撤销。去掉 `--containers` 则在本机使用独立 Node.js 进程。[公网脱敏验收记录](proof/cloudflare-memorykit-acceptance.txt) · [线上审计截图](proof/cloudflare-memorykit-audit.png)

## 部署到另一个 Cloudflare 账号

先将 `wrangler.jsonc` 中的 `routes[].pattern` 换成自己 Cloudflare 活跃区域下的空闲主机名，并在 Android 构建时用 `-PmemoryKitOrigin=https://你的主机名` 指向它。若只使用 workers.dev，可移除自定义域名项并使用该实例的实际地址。Wrangler 需具备目标账号 Workers 和 Durable Objects 的部署权限。每个独立实例保留各自的本地密钥目录。

```sh
profile="$HOME/.memorykit-cloudflare/my-memorykit"
node deploy/cloudflare/init-profile.cjs "$profile"
npx wrangler@4.169.1 login
npx wrangler@4.169.1 deploy --config deploy/cloudflare/wrangler.jsonc \
  --secrets-file "$profile/worker-secrets.json"
```

新配置目录中会生成仅当前系统用户可读的 `owner-login.json`，包含初始用户名与随机密码。部署者私下交付登录信息。要迁移已有实例，在其原配置目录运行以下命令，再用上面的 Wrangler 部署命令发布。同一目录也可更新账号，在私有文件中改好用户名、密码后重复执行。密码支持 12 到 128 个字符。重新部署新校验值后，原密码登录签发的会话失效，原有 Agent 和授权继续可用。

```sh
node scripts/owner-account.js "$profile"
```

Cloudflare Secrets 只接收配对摘要和加盐密码校验值。首次部署时在配置中选定自己的 Worker 名称。内容私钥由获准读取的 Agent 持有。[Cloudflare Worker Secrets 文档](https://developers.cloudflare.com/workers/configuration/secrets/)
