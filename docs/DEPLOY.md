# 移动云 ECS 部署说明（Agent Memory POC）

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

本地打包（排除 node_modules / data / .env / 图片）：

```bash
tar czf - -C "/Users/chopinfeng/Documents/Default Project" \
  --exclude='ecloud-poc/node_modules' \
  --exclude='ecloud-poc/data' \
  --exclude='ecloud-poc/.env' \
  --exclude='ecloud-poc/*.png' \
  ecloud-poc \
| ssh -i ~/.ssh/ecloud_rsa -o StrictHostKeyChecking=no root@<ECS_PUBLIC_IP> \
  "rm -rf /opt/ecloud-poc && tar xzf - -C /opt"
```

然后重建 `.env`、`npm install`、重启服务。

> 注意：不要覆盖 `/opt/ecloud-poc/data`，否则会丢失 master key 和已存密文。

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