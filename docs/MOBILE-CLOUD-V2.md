# 移动云 ECS 部署方案 · 出行偏好 v2

用户在 Mac 上允许生活助手 A 写入出行偏好，允许旅行助手 B 在新会话中读取。移动云 ECS 负责保存和取回加密对象。用户关闭 B 的读取开关后，Vault 在下一次调用时立即执行新授权；下载途中的召回也会在交付明文前再次校验权限。

如果规划助手也部署在 ECS，另设独立 Agent 身份及回到 Mac 专用任务端口的 SSH 转发。密文服务的配置与权限继续独立。[云端 Agent 方案](CLOUD-AGENT.md) · [双 ECS 全流程验收](MOBILE-CLOUD-AGENT-E2E.md)

## 部署边界

| 位置 | 部署内容 | 能接触的数据 |
|---|---|---|
| 用户的 Mac | 运行 `npm run travel`，打开本机私有控制台。A、B 在独立的浏览器 Worker 里执行本地规则 | Vault 使用 macOS 钥匙串中的根密钥，保存读写授权和最新对象指针。A 接收用户输入；获授权的 B 在本机使用偏好 |
| 传输 | Mac 上的 SSH 客户端将 `127.0.0.1:18792` 转发至 ECS 的 `127.0.0.1:8792` | 仅 Vault 通过配对凭证请求 `PUT/GET /v2/objects/<随机 ID>`。SSH 校验主机身份并加密传输 |
| 移动云 ECS 与云盘 | `travel-memory-relay.service` 运行 `travel/cloud.js`，云盘保存 `/var/lib/travel-memory-relay/objects/` | 配对凭证、随机对象 ID、访问时间与次数，以及含 `v/iv/tag/data` 的密文。偏好、备注、类别与来源在 Mac 上一起加密；行程问题与回答留在本机 |

每个密文服务实例只配对一个用户 Vault。最小部署使用已有 ECS、云盘和 SSH 入口，安全组只需允许管理来源访问 SSH；8792 绑定回环。号码认证、EOS、MySQL 和 KMS 均为原 v1 方案的独立接入项。已有 v1 服务可继续使用 8787 和原数据目录。v2 设置新设备目录、对象目录和密钥，两套记录各自独立。

## 1. 在 ECS 安装密文服务

以下命令面向使用 systemd 的 Linux ECS。在 ECS 的管理员 shell 中执行。准备 Git 和系统级 Node.js 18.17 或更高版本，确保 Node 安装在 `/usr/local/bin` 或 `/usr/bin`。仅需 Node 内置模块。将示例 SSH 主机别名 `memory-ecs` 配置为自己的实例。

```sh
git clone https://github.com/fxp/mobile-cloud-e2e-memory.git /opt/travel-memory-v2
cd /opt/travel-memory-v2
env PATH=/usr/local/bin:/usr/bin:/bin node --version
git rev-parse --short HEAD

install -d -m 0700 /etc/travel-memory
if [ ! -e /etc/travel-memory/relay.env ]; then
  (umask 077; set -C; node -e 'console.log("TRAVEL_SYNC_TOKEN=" + require("node:crypto").randomBytes(32).toString("base64url"))' > /etc/travel-memory/relay.env)
fi

install -m 0644 deploy/systemd/travel-memory-relay.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now travel-memory-relay.service
systemctl is-active travel-memory-relay.service
ss -ltn 'sport = :8792'
```

预期输出为 `active`，监听地址为 `127.0.0.1:8792`。systemd 在首次启动时创建独立数据目录。保管好 `relay.env`，其中的随机值只授权搬运密文。设备解密密钥由 Mac 上的 Vault 自行生成。

## 2. 在 Mac 建立隧道并启动专用 Vault

先通过可信渠道核对 ECS 的 SSH 主机指纹。在 Mac 的第一个终端运行以下命令，并保持连接。

```sh
ssh -N -T -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -L 127.0.0.1:18792:127.0.0.1:8792 memory-ecs
```

在 Mac 的第二个终端先检查链路。以下探测省略凭证，预期返回 HTTP `401`，说明请求已到达密文服务。

```sh
curl -sS -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:18792/v2/objects/00000000000000000000000000000000
```

然后进入 Mac 上本仓库的根目录执行下列命令。示例通过已授权的 SSH 管理账户读取 ECS 上的配对配置，要求该账户能以非交互方式读取这一个文件。也可以由管理员通过已有的秘密管理工具向 Mac 注入同一个 `TRAVEL_SYNC_TOKEN`，直接从设置 `TRAVEL_CLOUD_URL` 开始。请保留设备目录，以便重启后找回授权和最新记录。

```sh
(
  set -e
  travel_pair=$(ssh -T memory-ecs 'sudo -n cat /etc/travel-memory/relay.env')
  export TRAVEL_SYNC_TOKEN="${travel_pair#TRAVEL_SYNC_TOKEN=}"
  export TRAVEL_CLOUD_URL=http://127.0.0.1:18792
  export TRAVEL_DEVICE_DIR="$HOME/Library/Application Support/Shared Agent Memory/mobile-cloud-device"
  npm run travel
)
```

在第三个终端打开私有入口。首次配对的两个权限开关都应关闭。第三个终端只负责打开浏览器。

```sh
open "$HOME/Library/Application Support/Shared Agent Memory/mobile-cloud-device/open.html"
```

## 3. 在目标 ECS 上验收

在 ECS 另开终端，用 `journalctl -u travel-memory-relay -f` 观察请求。按以下顺序执行，每次只操作一个测试 Vault，才能把 HTTP 事件与用户操作对应起来。界面上的操作编号可与 **Mac** 的设备日志对应；ECS 只记方法和状态。

| 用户操作 | 设备端预期 | ECS 预期 |
|---|---|---|
| 开启 A 写入，保存合成的铁路偏好 | A 显示已保存；B 的读取仍关闭 | 一次 `cloud PUT 200`；对象目录新增密文 |
| 开启 B 读取，刷新页面，新建 B 会话，只输入“周五去杭州” | B 自动使用铁路和备注 | 一次 `cloud GET 200` |
| 关闭 B 读取，在当前会话和新会话分别再规划 | 两次均提示没有可用偏好；A 仍能写入 | 这两次调用均无新增 GET |
| 让 A 改存飞机偏好，再授权 B；重启 ECS 上的 relay 后重新规划 | B 使用最新的飞机偏好 | 新版本先 PUT，服务重启后仍可 GET |

检查 `/var/lib/travel-memory-relay/objects/` 中测试对象的字段与合成标记。以下命令在 ECS 上执行，只输出检查结果。将标记替换为本次测试专用的备注文字。

```sh
sudo node - /var/lib/travel-memory-relay/objects '本次合成备注' <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const [dir, marker] = process.argv.slice(2);
const files = fs.readdirSync(dir).filter(name => name.endsWith('.json'));
let valid = 0, hits = 0;
for (const file of files) {
  const raw = fs.readFileSync(path.join(dir, file), 'utf8');
  const obj = JSON.parse(raw);
  if (Object.keys(obj).sort().join(',') === 'data,iv,tag,v' &&
      obj.v === 2 && Buffer.from(obj.data, 'base64').length === 1024) valid++;
  if (raw.includes(marker)) hits++;
}
console.log({ objects: files.length, validEnvelopes: valid, plaintextHits: hits });
process.exitCode = files.length > 0 && valid === files.length && hits === 0 ? 0 : 1;
NODE
```

验收时记录代码提交号、服务状态、权限变更前后的界面截图、两台机器的脱敏日志和对象检查结果。在本地分机预检中，Mac 使用真实钥匙串，通过 OpenSSH 隧道访问 Ubuntu 虚拟机内的 relay。一次写入和一次召回分别产生一次 PUT 和 GET；撤销后的两次读取均无新增 GET。Ubuntu systemd 255 也通过了仓库 unit 的静态检查。移动云目标实例上的 v2 分机部署与 SSH 链路仍待现场验收。原 v1 的 ECS 实验另有历史记录。[Linux 与 SSH 隧道预检日志](proof/travel-v2-ecs-preflight.txt) · [图文手册](TRAVEL-VAULT.md) · [v2 测试日志](proof/travel-v2-tests.txt) · [v1 移动云实验](EXPERIMENT.md)

## 4. 更新与停止

在 ECS 的专用代码目录运行 `git pull --ff-only`，重新安装仓库中的 unit，再执行 `systemctl daemon-reload` 和 `systemctl restart travel-memory-relay`。记录更新前后的提交号。配置保存在 `/etc/travel-memory/`，云盘数据保存在 `/var/lib/travel-memory-relay/`，均独立于代码目录。云盘快照涵盖密文，恢复偏好还需要原 Mac 的钥匙串与设备配置。

演示结束后，可在 Mac 的 Vault 和 SSH 终端分别按 Ctrl+C。如需停止 ECS 上的进程，执行 `systemctl stop travel-memory-relay`。已有 HTTPS 入口也可转发同一回环服务，Mac 使用自己的 HTTPS 域名连接。[HTTPS 配对方法](TRAVEL-VAULT.md#已有-https-环境时把密文进程放到独立主机)
