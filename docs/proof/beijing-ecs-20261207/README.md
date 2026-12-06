# 北京移动云 ECS 的 MemoryKit 验收

此页保留首次部署的验收记录，当时 A、B 运行在 Cloudflare。两名 Agent 已迁至同一台北京 ECS。当前拓扑、私钥边界和两条调用路径的验证见[移动云 Agent 真机验收](../beijing-ecs-agents-20261207/README.md)。

2026 年 12 月 7 日，北京时间。努比亚 P0110 使用内置 HTTPS 地址，在原生 MemoryKit 中批准 A 只写、B 只读。A、B 是两个独立部署的 Cloudflare Worker。记忆正文由 A 加密，在北京 ECS 上持久化，B 在新会话自行召回并解密。手机确认撤销后 B 的下一次访问得到 403。

[打开授权中心](https://memorykit-ecs.xiaopingfeng.com/memorykit/) · [查看在线健康状态](https://memorykit-ecs.xiaopingfeng.com/health) · [安装、更新及备份](../../../deploy/mobilecloud/systemd/README.md)

## 跟着手机操作

| 步骤 | 操作与实测结果 |
|---|---|
| 1. 登录 | 打开 Agent 发起的授权申请，在 MemoryKit 的账号页输入用户名和密码。错误密码被拒绝，正确密码回到原申请。重启 App 后继续使用已登录会话。[登录后的申请页](01-login-consent.png) |
| 2. 批准 A 写入 | 在「出行偏好」申请中只批准 A 写入。未授权时，云 A 写入和云 B 规划都返回 403。[A 的写入申请](02-a-write.png) |
| 3. 批准 B 读取 | B 申请读写，在原生授权页只勾选「读取出行偏好」并允许。返回「出行偏好」核对 A 只写、B 只读。[B 的申请页](03-b-read.png) · [授权概览](04-grants.png) |
| 4. 在新会话召回 | A 写入一条随机合成出行偏好，得到 201。给新会话的 B 只提交规划任务，B 得到 200，返回内容匹配原偏好。读取接口只交付密文信封。A 读取、B 写入、B 跨类别读取都被拒绝。[公网验收日志](flow.txt) |
| 5. 撤销并复测 | 在手机关闭「Agent B / 允许读取」。复用原云 B 会话和新建会话，两次都在撤销后的首次请求收到 403。回放原批准也被拒绝。[手机撤销](05-revoked.png) · [审计记录](06-audit.png) |
| 6. 清理 | 删除本次合成记录和出行授权。从新启动的手机授权中心确认四个读写开关都已关闭，账号仍保持登录。[最终状态](07-clean.png) |

本轮保留了 USB 线用于安装、触控测试和取图。手机通过公网 HTTPS 连接，北京服务未使用 ADB 反向端口转发或设备全局 HTTP 代理。云端 A/B 交叉使用对方的调用凭据时均返回 401。原生账号与端到端验收分别有日志。[账号测试](account.txt) · [云 Agent 与手机测试](flow.txt)

撤销后的两次 403 分别在手机确认后约 1.4 秒和 5.0 秒收到。这两个时间从同一次确认起算，包括连续执行请求及公网往返的耗时。授权检查发生在每次服务端访问时。

## 独立服务、磁盘与信任边界

- Vault 在已有北京 ECS 上以非 root 的 `memorykit` 用户独立运行；旧 ECS 业务在验收前后保持运行。外部通过 Cloudflare TLS、固定 VPC Service 和出站加密隧道连接。公网入口 Worker 没有数据库绑定。
- 使用 `node:sqlite`、WAL 和 FULL 同步。专用 512 MiB LUKS2 映射以 `nodev,nosuid,noexec` 挂载；数据库属于 `memorykit` 用户。root 持有仅自己可读的卷解锁文件，以便自动挂载。整机快照可能同时含卷和解锁文件。
- AES-256-GCM 信封和用于封装数据密钥的 RSA-OAEP-SHA256 独立于卷加密。A 的内容公钥和 B 的内容私钥分别分发到两个云 Agent，均未分发到 Vault。类别、授权、时间和申请用途等元数据对运行中的存储服务可见。A 加密前和 B 解密后都属于受信任的明文处理端。
- 再次写入独立合成样本，核对 ECS 上 SQLite、WAL 与公开 API 的密文。随后关闭专用设备映射，重新解锁挂载并启动 Vault，验证原凭据、授权和同一记录仍可使用。该项验证只重启专用服务和卷。[持久化和加密检查](storage.txt)

## 在专用测试实例复跑

准备该实例的管理配置、拥有调试权限的努比亚和对应域名的主 App、测试 APK。命令从仓库根目录执行。验收会写入合成记录、调整并清理两名 Agent 的出行授权，测试前应保证该类别没有真实用户授权。

```sh
origin=https://memorykit-ecs.xiaopingfeng.com
profile="$HOME/.memorykit-mobilecloud/beijing"
out="$(mktemp -d)"
python3 android/test-account.py --serial "$ANDROID_SERIAL" --url "$origin" \
  --profile "$profile" --out "$out/account"
python3 deploy/cloudflare/verify.py --backend standalone --url "$origin" \
  --profile "$profile" --out "$out/flow" --deployed-agents \
  --agent-config-dir deploy/mobilecloud/agents --serial "$ANDROID_SERIAL" --device-decisions direct
```

第一次运行在最后的原生清理面板超时，服务端已经完成撤销和清理。重新打开 App 后确认了四个开关状态。验收脚本已改为从新启动的主界面检查最终权限；这里的第一张截图来自真机账号测试，后六张和共享流程日志来自通过的完整复跑。发布前移除了设备序列号、云资源标识和 Worker 版本标识，日志未包含凭据或合成偏好正文。
