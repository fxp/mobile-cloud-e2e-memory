# 北京移动云 Agent A/B · 努比亚授权与撤销验收

2026 年 12 月 7 日，北京时间。北京 ECS 运行三个长期服务：MemoryKit Vault、写入 Agent A、规划 Agent B。努比亚 P0110 通过公网 HTTPS 完成两轮独立授权。测试从出行类别没有任何授权开始，每轮使用新的随机合成偏好。手机保留 USB 连接供测试操作和截图，未设置全局 HTTP 代理或 ADB 反向转发。[授权中心](https://memorykit-ecs.xiaopingfeng.com/memorykit/) · [安装与运维](../../../deploy/mobilecloud/systemd/README.md)

## 在手机上操作

| 操作 | 验收结果 |
|---|---|
| 1. 从 Agent 的出行申请打开 MemoryKit，用所有者账号登录。 | 真机拒绝错误密码。正确登录后回到原申请，重启 App 后登录状态仍在。手机只需输入账号密码。[登录后回到申请](01-login-consent.png) · [账号记录](account.txt) |
| 2. 打开 A 的申请，勾选「写入出行偏好」，点击「允许所选权限」。 | 授权前 A 写入和 B 规划均被拒绝。此处只给 A 写入。[A 的授权页](02-a-write.png) |
| 3. 打开 B 的读写申请，只勾「读取出行偏好」。回到「记忆类别 → 出行偏好」。 | 页面显示 A 只写、B 只读。运行中实测 A 读取、B 写入、B 跨类别读取均返回 403。[B 的授权页](03-b-read.png) · [权限总览](04-grants.png) |
| 4. 让 A 记住一条出行偏好。新建 B 会话，只给它规划任务。 | ECS 上的 A 加密写入，返回 201。新会话 B 自行查询和解密，返回 200。验收程序逐字比对召回值；规划请求中没有原偏好、记录 ID 或旧会话句柄。[公网调用](public-flow.txt) · [SSH 直达调用](private-flow.txt) |
| 5. 在「出行偏好」里关闭 B 的「允许读取」。 | 手机确认后，分别复用旧会话、新建会话再规划。两者的首次请求均返回 403，未返回偏好。回放之前的批准返回 409。[关闭 B 读取](05-revoked.png) · [活动记录](06-audit.png) |
| 6. 完成专用测试账号的清理。 | 验收程序删除本轮记录和出行授权，重新打开手机 App 确认四个开关全部关闭。账号保持登录。[清理后的授权页](07-clean.png) |

本地回归通过 50 项 Node 测试，另有 12 项本地端到端检查通过。七张图取自本次登录测试和公网流程，均为真机 App 界面。第二轮复用了手机登录状态，重新申请并批准 A、B 权限。日志时间为 UTC。

| 确认撤销后的首次规划 | 原有 B 会话 | 新建 B 会话 |
|---|---|---|
| 公网 Agent 域名 | 403，+1.731 秒 | 403，+2.866 秒 |
| SSH 直达 ECS | 403，+0.586 秒 | 403，+1.554 秒 |

两列均从同一次手机确认开始计时，包含顺序发出的请求及网络往返。两轮共四次首次访问全部被拒绝。[公网日志](public-flow.txt) · [直达日志](private-flow.txt)

## 请求在哪里执行，谁能看见正文

- 两个 Agent 的公网域名沿用原地址。Cloudflare 当前的两个入口只转发给各自固定的 VPC Service，当前绑定的 Agent 密钥数量均为零。ECS 上两名 Agent 分别以 `memorykit-agent-a`、`memorykit-agent-b` 运行，只监听回环端口；Agent 到 Vault 走同机回环。公网响应的角色、运行时标识和 ECS 的 systemd 操作记录相互对应。[部署检查](deployment.txt) · [ECS 进程日志](ecs-journal.txt)
- 公网模式下，Cloudflare 会终止调用方到 Agent 的 TLS，因此这个入口可见 A 的写入请求和 B 的规划响应。直达模式让调用方经验证过主机密钥的 SSH 通道访问 ECS 上的 A/B，偏好和召回结果均绕开该入口。两种模式下，手机都访问同一个公网授权中心，只传递登录和授权信息。
- A 在加密前、B 在解密后处理正文。Vault 与 A 的系统用户都无法读取 B 私钥，A 和 B 的系统用户都无法直接读取 Vault 数据库。同机 root 能读取 B 私钥和进程内存。撤销阻止后续服务访问，已经交付给 B 的明文无法远程收回。[权限实测](deployment.txt)
- 每轮在 A 写入后读取 ECS 上的新 SQLite 记录，核对实际库文件和 WAL 包含该密文，未检出合成偏好前缀或私钥 PEM 标记。两次密文摘要分别与 API 返回值吻合。数据卷为已挂载的 LUKS2 卷。[存储实测](storage.txt)

## 从头复跑

使用该测试实例的可信管理机，安装 Python 3、ADB，备好管理配置目录。手机安装绑定该域名的 MemoryKit 和测试 APK，启用 USB 调试。下面的脚本调整并清理 A/B 的出行授权，仅用于专用验收账号。先在 `adb devices -l` 中选择型号 P0110，设置本机的 `ANDROID_SERIAL`。

```sh
profile="$HOME/.memorykit-mobilecloud/beijing"
origin=https://memorykit-ecs.xiaopingfeng.com
out="$(mktemp -d)"
python3 android/test-account.py --serial "$ANDROID_SERIAL" --url "$origin" \
  --profile "$profile" --out "$out/account"

python3 deploy/cloudflare/verify.py --backend standalone --url "$origin" \
  --profile "$profile" --out "$out/public" --deployed-agents \
  --agent-config-dir deploy/mobilecloud/agents --serial "$ANDROID_SERIAL" --device-decisions direct
```

需要让正文绕开公网 TLS 入口时，在另一个终端保持以下 SSH 会话。将 `$ECS` 替换为已配置并验证主机密钥的 SSH 别名。端口转发仅绑定管理机回环。手机继续通过自己的网络授权。

```sh
ssh -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -NT \
  -L 127.0.0.1:28791:127.0.0.1:18791 -L 127.0.0.1:28792:127.0.0.1:18792 "$ECS"
```

回到管理机的第一个终端，等待上一轮清理结束，再执行第二轮。结束后关闭临时 SSH 会话。

```sh
python3 deploy/cloudflare/verify.py --backend standalone --url "$origin" \
  --profile "$profile" --out "$out/private" --deployed-agents \
  --agent-config-dir deploy/mobilecloud/agents --agent-ssh-ports 28791 28792 \
  --serial "$ANDROID_SERIAL" --device-decisions direct
```

每轮通过的最后三项为删除合成记录和授权、真机确认四个开关关闭、已退出的测试会话返回 401。发布的日志仅保留公共服务域名、角色、操作、状态、时间和密文摘要。
