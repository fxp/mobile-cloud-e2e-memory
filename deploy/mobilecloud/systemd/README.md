# 北京 ECS 实例的部署与运维

本部署在 Ubuntu 22.04 amd64 上使用 systemd。Vault 使用单独的 Node 24.22.3、Linux 用户、加密卷和回环端口。Cloudflare 提供公网 HTTPS、VPC Service 和出站隧道，两个云 Agent 各自运行在一个 Worker。ECS 上现有的 Node 20 和其他业务可同时运行。

| 组件 | 运行位置及职责 |
|---|---|
| 公网授权中心 | `https://memorykit-ecs.xiaopingfeng.com/memorykit/`。入口 Worker 仅将请求转发给固定的 VPC Service。 |
| Vault | 北京 ECS 的 `memorykit-vault.service`，监听 `127.0.0.1:18789`。此处负责登录、实时授权、审计和 SQLite。 |
| 加密卷 | `memorykit-volume.service` 打开 512 MiB 专用 LUKS2 镜像，挂载到 `/srv/memorykit/vault`。文件系统保存 SQLite、WAL 和索引。 |
| 隧道 | `memorykit-ingress.service` 从 ECS 出站连接 Cloudflare。只通过 VPC Service 访问 Vault，无需向公网开放 ECS 后端端口。 |
| Agent A / B | `memorykit-ecs-agent-a.xiaopingfeng.com` 和 `memorykit-ecs-agent-b.xiaopingfeng.com`。分别持有出行类别加密公钥和解密私钥。 |

用户在努比亚上直接打开 MemoryKit 并用所有者账号登录。该部署的管理机配置目录是 `~/.memorykit-mobilecloud/beijing/`，登录信息在 `owner-login.json`。绑定该服务的 Android APK 已内置公网地址。日常操作与真机截图见[北京 ECS 验收报告](../../../docs/proof/beijing-ecs-20261207/README.md)。

## 在另一台 ECS 复现

在空白专用路径上执行以下步骤。示例使用仓库的域名和端口；复现时把域名、两个 Agent 的配置及手机构建参数改为自己的值。已有部署升级仅需更换代码版本并重启 Vault。

1. 在可信管理机按[独立服务手册](../README.md)生成新的所有者及 Agent 配置。将同一 Git 版本的源码置于 ECS 的 `/opt/memorykit/releases/<版本>`，建立 `/opt/memorykit/current` 链接。分发给 ECS 的身份材料只有 `worker-secrets.json`。
2. 从经过校验的 Node 24 Linux amd64 发行版或该版本容器镜像提取 Node 可执行文件，在 ECS 安装为 `/opt/memorykit/runtime/node-24.22.3`。如果更新版本，同步更新服务文件。用这个可执行文件运行 `-e "require('node:sqlite')"` 检查运行时。
3. 在 ECS 仓库根目录以管理员运行以下命令。首次初始化会创建新的专用文件并格式化它；脚本遇到已有镜像、密钥或设备映射会退出。

```sh
sudo deploy/mobilecloud/systemd/init-volume
sudo install -m 0755 deploy/mobilecloud/systemd/open-volume /opt/memorykit/open-volume
sudo install -m 0644 deploy/mobilecloud/systemd/memorykit-volume.service \
  deploy/mobilecloud/systemd/memorykit-vault.service /etc/systemd/system/
```

4. 从管理机通过已核对主机指纹的 SSH 连接，将 `worker-secrets.json` 复制到 ECS 上的 `/etc/memorykit/verifiers.json`，所有者为 root，权限为 0400。systemd 通过 `LoadCredential` 给 Vault 提供只读副本。然后在 ECS 上执行：

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now memorykit-vault
curl --fail http://127.0.0.1:18789/health
```

5. 创建该部署专用的 Cloudflare 命名隧道。在 ECS 上把经过官方发布 SHA-256 校验的 Linux cloudflared 二进制安装为 `/opt/memorykit/runtime/cloudflared-2026.11.1`；将**单隧道**凭据以 root 0400 安装到 `/etc/memorykit/ingress-tunnel.json`。管理账号凭据留在管理机。创建 `/etc/memorykit-ingress/config.yml`：

```yaml
tunnel: <本部署的隧道 UUID>
credentials-file: /run/credentials/memorykit-ingress.service/tunnel.json
protocol: http2
edge-ip-version: "4"
metrics: 127.0.0.1:18790
warp-routing:
  enabled: true
ingress:
  - service: http_status:404
```

6. 在 ECS 安装 `memorykit-ingress.service` 至 `/etc/systemd/system/`，执行 `sudo systemctl daemon-reload && sudo systemctl enable --now memorykit-ingress`。在管理机绑定 VPC Service：

```sh
npx wrangler@4.169.1 vpc service create memorykit-ecs-vault \
  --type http --tunnel-id "$TUNNEL_ID" --ipv4 127.0.0.1 --http-port 18789
```

7. 复制 `../ingress/wrangler.example.json` 至同目录的 `wrangler.local.json`，把 `service_id` 换成上一步输出、`routes` 指向自己的空闲主机名；在管理机运行 `npx wrangler@4.169.1 deploy --config <本地配置文件>`。入口使用 Worker Custom Domain 管理 HTTPS 域名，绑定只连接指定隧道和端口。[Cloudflare VPC Service 配置](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/)
8. 从仓库根目录部署 A、B，两者使用同一管理机配置目录、各自独立的身份。然后用对应域名构建手机应用。

```sh
profile="$HOME/.memorykit-mobilecloud/beijing"
for role in agent-a agent-b; do
  python3 deploy/cloudflare/agents/deploy.py "$role" --profile "$profile" \
    --config-dir deploy/mobilecloud/agents
done
(cd android && ./gradlew -PmemoryKitOrigin=https://memorykit-ecs.xiaopingfeng.com \
  :app:assembleDebug :app:assembleDebugAndroidTest)
```

## 健康检查、恢复与边界

```sh
systemctl is-active memorykit-volume memorykit-vault memorykit-ingress
curl --fail http://127.0.0.1:18789/health
curl --fail http://127.0.0.1:18790/ready
curl --fail https://memorykit-ecs.xiaopingfeng.com/health
sudo cryptsetup isLuks --type luks2 /var/lib/memorykit-media/vault.luks
findmnt --mountpoint /srv/memorykit/vault
df -h /srv/memorykit/vault
```

服务重启沿用相同用户、配对摘要、SQLite 文件和授权。操作系统启动时，systemd 先挂载卷，Vault 检查挂载成功后才打开数据库。本次实测覆盖了关闭设备映射、重新解锁挂载、重新启动 Vault，期间其他 ECS 业务继续运行。

LUKS 解锁文件由 ECS 的 root 持有，以便启动时自动解锁。数据卷镜像单独流出时仍是密文；包含整台系统盘的快照也可能包含解锁文件，因此要保护整机快照和备份。可解锁卷的管理员能查看授权、类别等元数据。记忆正文还有独立的 Agent 信封加密，ECS 上没有解密正文的 B 私钥。两名云 Agent 在处理任务时会接触自己获准处理的明文。

备份前停止 Vault 并卸载卷，复制关闭的 LUKS 镜像，或使用能保证 SQLite 一致性的备份流程。将恢复所需的卷解锁文件、所有者配置和 Agent 密钥分别加密保管。恢复旧授权数据后，应在开放入口前作废旧会话、核对撤销记录并重新应用撤销。
