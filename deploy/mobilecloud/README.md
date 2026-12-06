# 在移动云独立部署 MemoryKit

一个实例服务一位所有者，为 Android 授权中心、网页和远程 Agent 提供相同的 API。容器只保存身份校验材料、授权、审计元数据和记忆信封。数据目录独立于容器，重启后沿用同一用户身份和授权状态。

北京 ECS 已部署 Vault 和 Agent A、B，三者各用独立系统用户。Vault 使用 LUKS2 数据卷，手机通过公网 HTTPS 授权。见[现场安装与运维](systemd/README.md)及[努比亚和云 Agent 验收](../../docs/proof/beijing-ecs-agents-20261207/README.md)。

## 谁能看到什么

| 位置 | 持有的数据与能力 |
|---|---|
| 用户手机或浏览器 | 用户名密码登录，按 Agent、类别选择读写，查看审计和撤销。用户授权接口没有读取记忆正文的权限。 |
| Agent A | 自己的配对凭据、出行类别的 RSA 公钥。每条正文用随机 AES-256-GCM 密钥加密，再用 RSA-OAEP-SHA256 封装该密钥。A 申请并获准写入后上传信封。 |
| 移动云 MemoryKit | SQLite 保存密文、封装密钥、IV 和标签。记录编号与类别参与认证。服务可见类别、来源、时间、授权状态、申请用途等元数据；申请用途只填写业务目的。 |
| Agent B | 自己的配对凭据和出行类别私钥。新会话在规划前自行查询最新记录，并在 B 内解密。云端运行的 B 属于明文处理端，其运行环境需要用户信任。 |
| 备份 | 记忆正文保持信封加密。盘级加密还可保护离线副本中的元数据。磁盘、快照和备份应选择支持加密的存储，并限制访问。 |

服务在同一 SQLite 事务里检查权限并读写。撤销提交成功后，下一次列表、详情读取或写入会检查最新授权，旧会话也一样。撤销无法收回 Agent 已经取得的正文、密文及私钥副本。此版本有固定的 A、B 两个配对身份；为第二位用户提供独立实例、目录和密钥。

## 1. 在可信的管理机上生成配置

从仓库根目录运行。需要 Node.js 24 或更新版本。选择一个新目录，将其存放在各端信任的管理机上。

```sh
PROFILE="$HOME/.memorykit-mobilecloud/profile"
node deploy/cloudflare/init-profile.cjs "$PROFILE"
```

| 文件 | 分发到 |
|---|---|
| `worker-secrets.json` | 只将这一个文件分配给 Vault 进程，目标为 `/etc/memorykit/verifiers.json`。文件含配对凭据的 SHA-256 摘要和用户名、盐、PBKDF2 密码校验值。 |
| `owner-login.json` | 所有者的密码管理器，用户在 App 里只填用户名和密码。 |
| `owner.key` | 所有者管理端的保密存储，供配对管理或专用验收使用。 |
| `agent-a/`、`agent-b/` | 分别交给各自受信的 Agent。B 的私钥由 B 的服务账号使用。北京同机部署还需信任主机 root。 |

备份管理机配置时加密并限制访问。重启和升级沿用原配置目录。重新生成配置会得到其他密钥。移动云账号 AccessKey 只用于管理云资源，MemoryKit 容器无需它。绑定新服务前，给需要沿用的历史数据和授权另做迁移及校验；新实例从空授权开始。

## 2. 安装独立服务

准备一台已获授权的 Linux ECS、Docker Engine 与 Compose v2。先将真实 HTTPS 域名解析到该实例或受信任的入口，并在安全组开放入口需要的端口。以下示例由同一台 ECS 上的 Caddy 终止 TLS。后端端口只绑定回环地址。

在管理机上，`memory-ecs` 代表已验证主机密钥的 SSH 别名。以 root 或已有 sudo 权限的部署用户运行命令。先将源码检出到 ECS 的 `/opt/memorykit-src`。用 SSH 标准输入单独传输校验文件，避免在命令行中展开其内容。

```sh
ssh memory-ecs 'sudo -n install -d -m 0750 /etc/memorykit'
ssh memory-ecs 'sudo -n install -o root -g 1000 -m 0440 /dev/stdin /etc/memorykit/verifiers.json' < "$PROFILE/worker-secrets.json"
```

在 ECS 上设置持久目录。若使用加密云盘，先确认它已经挂载在约定位置。使用专属子目录，保留原有业务目录和挂载。

```sh
cd /opt/memorykit-src
sudo install -d -o 1000 -g 1000 -m 0700 /srv/memorykit/vault
export MEMORYKIT_VOLUME=/srv/memorykit/vault
export MEMORYKIT_VERIFIERS_FILE=/etc/memorykit/verifiers.json
export MEMORYKIT_PUBLIC_ORIGIN=https://kit.example.com
docker compose -f deploy/mobilecloud/compose.yaml up -d --build
docker compose -f deploy/mobilecloud/compose.yaml ps
curl --fail http://127.0.0.1:18789/health
```

把示例域名换成自己的域名。已有服务占用 18789 时，可设置 `MEMORYKIT_LOCAL_PORT` 为新的回环端口，同时更新反向代理。将这些非机密环境变量保存在 ECS 部署配置中，供后续更新复用。容器以 UID 1000 运行，根文件系统只读，Linux capabilities 全部移除。SQLite 使用 WAL 和 FULL 同步模式；同一数据库目录只部署一个实例，且应位于支持 SQLite 锁的本机块存储。

在已有 Caddy 配置内添加独立站点并验证配置后重载。使用下面的自动 HTTPS 配置时，为 Caddy 准备域名以及 80、443 端口。代理和平台日志中关闭请求体、Authorization 和响应体记录。入口限流可按客户端地址配置；MemoryKit 自身只信任直连对端，在单一反向代理后密码错误计数会共享一个来源。

```caddyfile
kit.example.com {
    reverse_proxy 127.0.0.1:18789
}
```

从 ECS 外的网络访问真实域名，检查证书链和服务类型。

```sh
curl --fail "$MEMORYKIT_PUBLIC_ORIGIN/health"
```

应看到 `service=memorykit`、`store=sqlite`、`authMode=paired`、`contentMode=agent-envelope-v1`。在支持自定义容器的移动云平台上，可运行同一镜像，给它独立持久卷、只读校验文件以及同源 HTTPS 入口。平台 TLS 在容器前终止时设置 `MEMORYKIT_TLS_TERMINATED=1`，用平台网络策略限制对明文后端端口的访问。如果由 Node 自行终止 TLS，分别通过 `MEMORYKIT_TLS_CERT_FILE`、`MEMORYKIT_TLS_KEY_FILE` 提供传输证书链和私钥。

## 3. 连接手机和 Agent

1. 将 Android 应用的服务地址写进构建配置。示例命令为 `cd android && ./gradlew :app:assembleDebug -PmemoryKitOrigin=https://kit.example.com`。安装后用所有者账号登录，用户无需填写服务器 URL 或配对密钥。后续替换手机上的正式版要使用相同签名。参见[Android 安装与账号操作](../../docs/ANDROID-APP.md)。
2. Node Agent 配置 `MEMORYKIT_URL`、`MEMORYKIT_AGENT_KEY_FILE`、`MEMORYKIT_ENVELOPE_KEY_FILE`。A 和 B 分别挂载自己的目录。已有的 Cloudflare Agent 也支持在部署时指定独立服务的 HTTPS 域名，例如 `python3 deploy/cloudflare/agents/deploy.py agent-a --profile "$PROFILE" --memorykit-origin "$MEMORYKIT_PUBLIC_ORIGIN"`。对 B 使用 `agent-b`。该命令会更新仓库配置中指定的线上 Agent，切换前先用隔离环境完成验收。
3. A 用自己的身份调用 `POST /v1/mk/requests`，申请 `mk.type.preference.travel` 的 `write`。B 另行申请 `read`。Agent 将返回的 `launchUri` 交给手机打开。用户在原生授权页分别批准 A 只写、B 只读；也可在同域的 `/memorykit/` 网页进入「出行偏好」切换。
4. A 写入合成偏好。给 B 开一个新会话，只输入规划任务。B 会拉取最新的密文并在 Agent 端解密。关闭 B 的「允许读取」，再次用旧会话和新会话访问，二者都应得到 403。CLI 示例会将读取被拒转换为默认行程。云 Agent 的调用接口直接返回 403。

## 4. 验收、更新和备份

先用专用测试账号和空授权数据库验收。下列脚本会清理自己的测试记录和 A/B 出行授权。不要对真实用户库运行这个验收脚本。

```sh
node --test test/standalone-vault.test.mjs
python3 deploy/cloudflare/verify.py --backend standalone \
  --url "$MEMORYKIT_PUBLIC_ORIGIN" --profile "$PROFILE" --out "$PWD/tmp-mobilecloud-qa"
```

第一条在本机验证正常写读、磁盘和 WAL、重启、旧会话、授权重放和新会话撤销。第二条通过 HTTPS 测目标服务。完整真机验收还需要手机安装该域名的应用和测试 APK、完成测试账号登录，A/B 部署也已指向该测试实例。在第二条命令末尾加 `--deployed-agents --serial "$ANDROID_SERIAL" --device-decisions direct`，将截图和脱敏日志保存在 `--out` 目录。北京同机 Agent 的验收命令还需加 `--agent-config-dir deploy/mobilecloud/agents`。完整准备步骤见[真机与云 Agent 验收](../../docs/CLOUDFLARE.md)。

更新前记录当前镜像 ID，并使用 SQLite 在线备份 API 或在服务停止后复制完整数据目录，保护并验证备份。运行同一 Compose 项目、目录和校验文件即可重建容器。恢复旧备份会还原当时的授权和会话；先隔离入口，作废旧会话、与所有者核对并重新应用撤销，再开放服务。

[本轮验收记录和授权截图](../../docs/proof/mobilecloud-standalone/README.md)
