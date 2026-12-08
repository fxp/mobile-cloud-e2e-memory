# Linux ECS 实例的部署与运维

本部署在 Ubuntu 22.04 amd64 上使用 systemd。Vault 使用单独的 Node 24.22.3、Linux 用户、加密卷和回环端口。Cloudflare 提供公网 HTTPS、VPC Service 和出站隧道，A、B 各自运行在同一台Linux ECS 的独立 systemd 服务中。ECS 上现有的 Node 20 和其他业务可同时运行。

| 组件 | 运行位置及职责 |
|---|---|
| 公网授权中心 | `https://memorykit-ecs.example.org/memorykit/`。入口 Worker 仅将请求转发给固定的 VPC Service。 |
| Vault | Linux ECS 的 `memorykit-vault.service`，监听 `127.0.0.1:18789`。此处负责登录、实时授权、审计和 SQLite。 |
| 加密卷 | `memorykit-volume.service` 打开 512 MiB 专用 LUKS2 镜像，挂载到 `/srv/memorykit/vault`。文件系统保存 SQLite、WAL 和索引。 |
| 隧道 | `memorykit-ingress.service` 从 ECS 出站连接 Cloudflare。只通过 VPC Service 访问 Vault，无需向公网开放 ECS 后端端口。 |
| Agent A / B | `memorykit-ecs-agent-a.example.org` 和 `memorykit-ecs-agent-b.example.org`。两个域名通过各自的 VPC Service 转发至 ECS 回环端口 18791 和 18792。A 持加密公钥，B 持解密私钥。 |

## 在另一台 ECS 复现

在空白专用路径上执行以下步骤。示例使用仓库的示例域名和端口；部署时把域名、两个 Agent 的配置及手机构建参数改为自己的值。已有部署升级仅需更换代码版本并重启 Vault。

1. 在可信管理机按[独立服务手册](../README.md)生成新的所有者及 Agent 配置。将同一 Git 版本的源码置于 ECS 的 `/opt/memorykit/releases/<版本>`，建立 `/opt/memorykit/current` 链接。只向 Vault 服务分发 `worker-secrets.json`。Agent 凭据按第 8 步单独分发。
2. 从经过校验的 Node 24 Linux amd64 发行版或该版本容器镜像提取 Node 可执行文件，在 ECS 安装为 `/opt/memorykit/runtime/node-24.22.3`。如果更新版本，同步更新服务文件。用这个可执行文件运行 `-e "require('node:sqlite')"` 检查运行时。
3. 在 ECS 仓库根目录以管理员运行以下命令。首次初始化会创建新的专用文件并格式化它；脚本遇到已有镜像、密钥或设备映射会退出。

```sh
sudo deploy/mobilecloud/systemd/init-volume
sudo install -m 0755 deploy/mobilecloud/systemd/open-volume /opt/memorykit/open-volume
sudo install -m 0644 deploy/mobilecloud/systemd/memorykit-volume.service \
  deploy/mobilecloud/systemd/memorykit-vault.service /etc/systemd/system/
```

4. 从管理机通过已核对主机指纹的 SSH 连接，将 `worker-secrets.json` 复制到 ECS 上的 `/etc/memorykit/verifiers.json`，所有者为 root，权限为 0400。systemd 通过 `LoadCredential` 给 Vault 提供只读副本。在 ECS 上创建 /etc/memorykit/vault.env，写入一行 `MEMORYKIT_PUBLIC_ORIGIN=https://你的域名`，然后执行：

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
8. **安装移动云 Agent。** 在管理机设置 `ECS` 为已核对主机密钥、可用 root 登录的 SSH 别名。从仓库根目录执行以下命令。新建的配置目录需要分别生成两份调用凭据，迁移已有 Agent 时沿用各自的凭据。安装包仅通过 SSH 传送到 ECS 的临时内存文件系统。

```sh
profile="$HOME/.memorykit-mobilecloud/profile"
for role in agent-a agent-b; do
  (umask 077; set -C; node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))' > "$profile/$role/invoke.key") 2>/dev/null ||
    test -s "$profile/$role/invoke.key" || exit 1
done
set -o pipefail
COPYFILE_DISABLE=1 tar czf - deploy/mobilecloud/agents/service.mjs deploy/mobilecloud/agents/mobile.mjs deploy/mobilecloud/agents/generate.mjs \
  deploy/mobilecloud/agents/enrollment.mjs \
  deploy/cloudflare/agents/worker.mjs lib/cloud-envelope.js lib/memory-schema.js schemas/memorykit-2.schema.json \
  deploy/mobilecloud/systemd/memorykit-agent@.service deploy/mobilecloud/systemd/install-agents \
  -C "$profile" agent-a/invoke.key agent-a/pairing.key agent-a/travel.public.pem \
  agent-b/invoke.key agent-b/pairing.key agent-b/travel.private.pem |
  ssh "$ECS" 'set -eu; umask 077; dir=$(mktemp -d /run/memorykit-agents.XXXXXXXX);
    trap '\''rm -rf "$dir"'\'' EXIT; cd "$dir"; tar xzf -;
    bash deploy/mobilecloud/systemd/install-agents "$dir"'
```

安装脚本使用 `memorykit-agent-a`、`memorykit-agent-b` 两个不可登录的系统用户，分别装载配对凭据、调用凭据和各自的内容密钥。两者通过同机回环连接 Vault。每次运行都会按源码摘要建立发布目录并重启两个服务。

9. **将原有 Agent 域名接到新进程。** 每个域名对应一个 VPC Service。沿用第 6 步已经运行的隧道。首次为 A 运行下列命令；B 使用 `role=agent-b` 和 `port=18792`。已有 VPC Service 时沿用原来的 ID。

```sh
role=agent-a
port=18791
npx wrangler@4.169.1 vpc service create "memorykit-ecs-$role" \
  --type http --tunnel-id "$TUNNEL_ID" --ipv4 127.0.0.1 --http-port "$port"
cfg="deploy/mobilecloud/agents/$role.local.json"
# 将 VPC_ID 设为刚创建的 Service ID，AGENT_DOMAIN 设为本角色的域名。
jq --arg id "$VPC_ID" --arg host "$AGENT_DOMAIN" '.vpc_services[0].service_id=$id | .routes[0].pattern=$host' \
  "deploy/mobilecloud/agents/$role.jsonc" > "$cfg"
npx wrangler@4.169.1 deploy --config "$cfg"
curl -si "https://$AGENT_DOMAIN/authorize" | head -20
```

未携带调用凭据时应收到 `401`，并且响应头包含正确的 `X-MemoryKit-Agent` 和 `X-MemoryKit-Runtime: ecs-systemd`。从旧计算 Worker 迁移时，核对新进程接手后，用 `wrangler secret list --config "$cfg"` 列出当前绑定，逐一用 `wrangler secret delete <名称> --config "$cfg"` 移除旧的 `CONTENT_KEY`、`PAIRING_KEY`、`INVOKE_KEY`，再次列出应为 `[]`。两个域名都执行检查。

10. 构建 Android App 时指定对应的 HTTPS 地址。按 [Android 手册](../../../docs/ANDROID-APP.md)验证登录、授权和撤销。

```sh
(cd android && ./gradlew -PmemoryKitOrigin=https://memorykit-ecs.example.org \
  :app:assembleDebug :app:assembleDebugAndroidTest)
```

## 健康检查、恢复与边界

```sh
systemctl is-active memorykit-volume memorykit-vault memorykit-ingress memorykit-agent@agent-a memorykit-agent@agent-b
curl --fail http://127.0.0.1:18789/health
curl --fail http://127.0.0.1:18790/ready
curl --fail https://memorykit-ecs.example.org/health
sudo cryptsetup isLuks --type luks2 /var/lib/memorykit-media/vault.luks
findmnt --mountpoint /srv/memorykit/vault
df -h /srv/memorykit/vault
```

服务重启沿用相同用户、配对摘要、SQLite 文件和授权。操作系统启动时，systemd 先挂载卷，Vault 检查挂载成功后才打开数据库。本次实测覆盖了关闭设备映射、重新解锁挂载、重新启动 Vault，期间其他 ECS 业务继续运行。

LUKS 解锁文件由 ECS 的 root 持有，以便启动时自动解锁。数据卷镜像单独流出时仍是密文；包含整台系统盘的快照也可能包含解锁文件，因此要保护整机快照和备份。可解锁卷的管理员能查看授权、类别等元数据。记忆正文还有独立的 Agent 信封加密，Vault 的系统用户无法读取 B 的私钥。同机 root 可以访问 B 的凭据和进程内存，因此 root 属于信任边界。A 加密前、B 解密后都能处理正文；两个公开 Agent 域名的 Cloudflare 边缘会终止 TLS，可见调用方提交的偏好和返回的规划结果。需要避开边缘时，可信调用方可通过已验证主机密钥的 SSH 通道转发两个回环端口，向回环地址发起带同一调用凭据的请求。

备份前停止 Vault 并卸载卷，复制关闭的 LUKS 镜像，或使用能保证 SQLite 一致性的备份流程。将恢复所需的卷解锁文件、所有者配置和 Agent 密钥分别加密保管。恢复旧授权数据后，应在开放入口前作废旧会话、核对撤销记录并重新应用撤销。

## 手机号自助登记

新用户无需管理员逐台生成配对文件。先按 [自助登记部署与操作手册](../../../docs/SELF-SERVICE-ONBOARDING.md)部署相同版本的 Vault、A/B 和入口，配置真实短信应用并生成公开登记公钥，再分发三个 App。旧的单所有者账号仍可使用；手机号用户的数据存入各自独立的 Vault 文件。
