# 移动云 ECS 部署说明

| 方案 | 云上进程与数据 | 入口 |
|---|---|---|
| 独立 MemoryKit | 单独的非 root 容器和持久目录，按 Agent、类别及操作鉴权，写入 Agent 密文信封 | [安装、密钥分发、截图与验收](../deploy/mobilecloud/README.md) |
| v2 出行偏好 | `travel-memory-relay` 在 8792 接收设备端加密的对象；数据保存在专用云盘目录 | [安装、配对 Mac、验收与更新](MOBILE-CLOUD-V2.md) |
| v1 手机号与共享空间 | `ecloud-poc` 在 8787 处理登录和服务端加解密；数据在原 v1 目录 | 下文为原 ECS 实验的运行说明 |

## v1 已有环境

> 实例：`<INSTANCE_NAME>` / `<INSTANCE_ID>`
> 公网 IP：`<ECS_PUBLIC_IP>`
> 系统：Ubuntu 22.04 64位
> 规格：2C2G / 40GB / 按量计费

---

## 1. SSH 登录

已使用 RSA 2048 密钥对 `macdeploy`，本地私钥：`~/.ssh/ecloud_rsa`。

```bash
ssh -i ~/.ssh/ecloud_rsa \
  -o StrictHostKeyChecking=no \
  -o UserKnownHostsFile=/dev/null \
  root@<ECS_PUBLIC_IP>
```

> 安全组已加 `ingress TCP 22 ← 0.0.0.0/0`。生产请改成固定出口 IP。

---

## 2. 服务状态

```bash
systemctl status ecloud-poc --no-pager
systemctl restart ecloud-poc
systemctl stop ecloud-poc
journalctl -u ecloud-poc -f
```

健康检查：

```bash
curl -s http://127.0.0.1:8787/health
# {"ok":true,"store":"local","authMode":"dev","time":"..."}
```

---

## 3. 本地访问（SSH 隧道）

没有对公网开放 8787，推荐本地端口转发：

```bash
ssh -f -N \
  -o ExitOnForwardFailure=yes \
  -o StrictHostKeyChecking=no \
  -o UserKnownHostsFile=/dev/null \
  -i ~/.ssh/ecloud_rsa \
  -L 8787:127.0.0.1:8787 \
  root@<ECS_PUBLIC_IP>
```

然后：

```bash
curl -s http://127.0.0.1:8787/health
```

关闭隧道：

```bash
pkill -f "8787:127.0.0.1:8787"
```

---

## 4. 远程冒烟测试

```bash
TOKEN=$(curl -s http://127.0.0.1:8787/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"agent_id":"agent-a","phone":"13800138000","code":"123456"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')

curl -s http://127.0.0.1:8787/v1/memory \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"content":"远程 ECS 部署验证：记忆已加密","tags":["deploy"]}'

curl -s "http://127.0.0.1:8787/v1/memory?space=private%3Aagent-a" \
  -H "Authorization: Bearer $TOKEN"

curl -s -X POST http://127.0.0.1:8787/v1/auth/logout \
  -H "Authorization: Bearer $TOKEN"
```

---

## 5. 目录与配置

```
/opt/ecloud-poc/
├── server.js
├── .env
├── data/            # master.key / auth.secret / 密文
└── ...
```

`/opt/ecloud-poc/.env`：

```bash
STORE=local
AUTH_MODE=dev
DEV_OTP=123456
PORT=8787
DATA_DIR=./data
```

---

## 6. 更新代码

从已克隆仓库的根目录执行增量同步。保留服务器上的配置、密钥和云盘数据，`rsync` 只复制代码改动。下面沿用已有 v1 的 SSH 身份和安装目录。

```sh
rsync -az -e 'ssh -i ~/.ssh/ecloud_rsa' \
  --exclude='.git/' --exclude='node_modules/' --exclude='data/' --exclude='.env*' \
  ./ 'root@<ECS_PUBLIC_IP>:/opt/ecloud-poc/'
```

在 ECS 上进入 `/opt/ecloud-poc`，按需安装依赖，然后运行 `systemctl restart ecloud-poc`。v2 的独立更新流程见[移动云 v2 部署方案](MOBILE-CLOUD-V2.md)。


---

## 7. systemd 单元

`/etc/systemd/system/ecloud-poc.service`：

```ini
[Unit]
Description=Agent Memory POC
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/ecloud-poc
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
EnvironmentFile=/opt/ecloud-poc/.env
User=root

[Install]
WantedBy=multi-user.target
```

---

## 8. 成本与回收

- 按量计费：约 **¥0.426/小时**（含 1Mbps EIP）。
- 关机不等于免费：普通关机仍收云盘/EIP 费用；节省关机模式才停 vCPU/内存费用。
- POC 结束建议直接退订实例 + EIP，避免持续扣费。

控制台：ECS → 实例 → 更多 → 退订。