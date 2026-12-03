# MemoryKit 用户授权 App 使用手册

用户可以管理 9 类记忆，逐项决定每位助手能否读取或写入，也可以收回某位助手的全部权限。界面只请求类型、授权和活动元数据。服务在处理 Agent 写入或已授权读取时会接触记忆正文。

## 在自己的电脑上打开

1. 在仓库根目录运行以下命令。需要 Node.js 18 或更高版本。这个启动方式将单用户服务绑定到本机，首次启动会创建一个用户和两个示例 Agent 的独立配对密钥。

   ```sh
   npm run memorykit:service
   ```

2. 打开 [本机授权中心](http://127.0.0.1:8794/memorykit/)，输入用户名和密码，点击「登录」。本机实例的初始账号在服务启动时提示的 `owner-login.json` 中，默认位于 `~/.memorykit`。密码通过私下方式交给用户。

3. 首次使用时所有权限均关闭。默认目录为 `~/.memorykit`。环境变量 `MEMORYKIT_DIR` 可指定独立数据目录，`MEMORYKIT_PORT` 可指定端口。每个目录运行一个服务实例。停止前台服务可按 Ctrl+C；以同一目录重新启动会保留授权和记忆，用户与 Agent 需要重新登录。

## 走一遍出行偏好

1. 选择 **按记忆类别 → 个人偏好 → 出行偏好**。在 Agent A 下仅打开“允许写入”，在 Agent B 下仅打开“允许读取”。每个开关都在服务确认后更新。此时两张卡片应分别显示“只写”和“只读”。

   ![桌面授权页显示 A 只写、B 只读](proof/mk-app-permissions.png)

2. 在仓库根目录运行下面两条命令。第一个进程作为 A 写入一条合成偏好。第二个进程作为 B 接收行程任务，登录新会话、按类型查询最新记录并读取。B 的输入只包含任务。

   ```sh
   MEMORYKIT_AGENT_KEY_FILE=~/.memorykit/pairing/agents/agent-a.key \
     node examples/paired-travel.js remember "优先铁路，尽量直达"
   MEMORYKIT_AGENT_KEY_FILE=~/.memorykit/pairing/agents/agent-b.key \
     node examples/paired-travel.js plan "周五去杭州"
   ```

   预期输出为“已保存出行偏好。”以及“周五去杭州 · 规划时采用的出行偏好：优先铁路，尽量直达”。这是演示 Agent 的本地输出。接入自己的 Agent 时，只向它交付对应的配对文件；使用 `MEMORYKIT_URL` 指定回环 HTTP 或受信任的 HTTPS 服务地址。

3. 回到 App，关闭 Agent B 的“允许读取”，保留 A 的设置。再次运行 B 的命令，预期输出为“周五去杭州 · 使用默认行程，没有可用偏好。”已打开的 B 会话再次请求原记录也会收到 HTTP 403。撤销影响后续访问；已获授权的 Agent 先前保存的副本仍由它持有。

   ![手机布局中 B 已撤销且 A 仍可写](proof/mk-app-mobile-revoke.png)

4. 选择 **按助手**，可查看一个 Agent 的所有类别；“撤销该助手的全部授权”会在确认后一次收回它的全部权限。选择 **活动记录**，核对最近的授权变更、写入、读取与拒绝。界面仅展示当前用户的活动。

   ![授权活动记录包含类别、助手、时间与处理结果](proof/mk-app-activity.png)

## 在手机上使用

电脑上的 `127.0.0.1` 只供该电脑访问。让手机访问时，将服务保持在自己控制的设备上，通过可从手机访问、证书受信任的 HTTPS 域名连接。以下示例假定已配置域名和证书，TLS 在服务所在设备终止。将示例域名替换为自己的域名。

```sh
MEMORYKIT_ORIGIN=https://memory.example.org npm run memorykit:service
```

使用同机 Caddy 时，可以在该域名的站点配置中转发到本机服务。服务会核对请求来源。应同时转发 App、健康检查和 API，使它们共享同一域名。[Caddy 官方反向代理文档](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
memory.example.org {
    reverse_proxy 127.0.0.1:8794
}
```

在 iPhone Safari 打开 `https://memory.example.org/memorykit/`，使用共享菜单中的“添加到主屏幕”，选择“作为网页 App 打开”。启动图标后使用用户名和密码登录。离线时无法提交授权变更。手机尺寸已通过浏览器实测，iPhone 真机安装仍待验证。[Apple 操作说明](https://support.apple.com/zh-cn/guide/iphone/iphea86e5236/ios)

## 构建并运行服务镜像

若本机前台服务已占用 8794，可先停止它。容器使用自己的配对文件和数据卷。以下命令在仓库根目录执行。

```sh
docker build --target memorykit-service -t memorykit-service:local .
docker run --rm -d --name memorykit-service \
  -p 127.0.0.1:8794:8794 \
  -v memorykit-data:/home/node/.memorykit memorykit-service:local
docker cp memorykit-service:/home/node/.memorykit/owner-login.json "$HOME/.memorykit-docker-login.json"
chmod 600 "$HOME/.memorykit-docker-login.json"
curl -fsS http://127.0.0.1:8794/health
```

健康检查应返回 `ok=true`、`authMode=paired`。打开同一个本机授权中心。需要停止容器时执行 `docker stop memorykit-service`，命名卷中保留配对和授权。默认 Docker 构建目标仍用于仓库原有手机号登录服务。

## 授权如何执行

- **用户与 Agent 分别配对。** 用户凭据只能换取 owner 会话。每个 Agent 用自己的 ID 和密钥换取短期 Agent 会话。App 只在当前标签页的会话存储中保存短期令牌。初始登录信息由部署者私下交付。真实部署时应隔离 Agent 的进程或系统账户，只挂载它自己的文件；以用户账户运行、能够读取整个数据目录的程序属于受信任端。
- **服务逐请求鉴权。** App 使用现有的类型目录、授权库、审计和加密存储。新增的 `PATCH /v1/mk/grants` 接受 `agent_id`、`type`、`operation`（read/write）、`enabled`。App 同时提交上次看到的 `if_updated_at`；冲突返回 409 并重新获取状态。修改单项权限会保留同一记录的另一权限和原到期时间。所有已注册类别的初始权限都关闭。
- **数据在何处可见。** 配对服务默认将加密记录、授权和主密钥保存在用户设备。服务进程和拥有读取权限的 Agent 可见正文。把这个服务或拥有原文读取权限的 Agent 部署到云主机，该主机也能接触明文。要求云端只收到密文或任务回执的场景，使用仓库的 v2 设备 Vault 和云端委托协议；它使用独立的授权记录。[v2 云端 Agent 方案](CLOUD-AGENT.md)
- **兼容已有服务。** 更新后的 `npm start` 服务也提供 `/memorykit/`。App 根据其鉴权模式显示开发手机号和验证码，或移动云号码认证令牌输入框，并操作该服务中原有的用户数据。新配对实例有独立身份与数据目录。

## 复核

运行 `npm run test:memorykit` 验证服务角色、类别权限、旧授权兼容、过期、重启、跨用户审计和撤销。浏览器截图与脱敏验收记录来自本地独立测试配置。该测试与日常使用实例的数据分开。[脱敏验收记录](proof/mk-app-acceptance.txt)
