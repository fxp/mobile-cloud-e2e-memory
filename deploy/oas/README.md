# 部署到 OAS（移动智能体运行时）

在 OAS 上运行本服务，镜像必须基于公共镜像 `oas-common` 构建——这样才有 VNC、SSH 终端和文件管理；否则只能看到日志。

## 1. 与本地 Docker 的差异

| 项 | 本地 `Dockerfile` | OAS `deploy/oas/Dockerfile` |
| --- | --- | --- |
| 基础镜像 | `node:20-alpine` | `oas-common:0.0.8` + 从 `node:20-bookworm-slim` 拷入 Node |
| 启动方式 | `CMD ["node","server.js"]` | 不写 CMD/ENTRYPOINT，改用 `etc/oas/services/agent-memory/run` |
| 用户 | 默认 root | 保持 root（约束），平台实际以 `oas`(uid 1000) 运行服务 |
| 端口 | 8787 | **8080**（与 OAS 控制台默认「服务端口」一致） |
| 数据目录 | `/app/data` | **`/mnt/data`**（平台 PVC） |

## 2. 构建与推送

```bash
cd mobile-cloud-e2e-memory

docker build --platform linux/amd64 \
  -f deploy/oas/Dockerfile \
  -t cis-hub-jinan-1.cmecloud.cn/<你的项目>/agent-memory:0.1.0 .

docker login cis-hub-jinan-1.cmecloud.cn
docker push cis-hub-jinan-1.cmecloud.cn/<你的项目>/agent-memory:0.1.0
```

## 3. 在控制台创建智能体

「智能体运行时 → 创建智能体 → 自定义镜像」：

| 字段 | 值 |
| --- | --- |
| 容器镜像地址 | 上一步 push 的地址 |
| 用户名 / 密码 | Harbor 拉取凭证（私有仓库必填） |
| 启动命令 | 留空（走 `/etc/oas/services/agent-memory/run`） |
| 服务端口 | `8080` |
| 环境变量 | 见下表 |
| 实例数 | **固定 1**（见第 5 节） |
| 本地磁盘 | **启用**（否则 `/mnt/data` 无持久化） |

## 4. 环境变量

| Key | 值 | 说明 |
| --- | --- | --- |
| `STORE` | `local` | 默认本地盘；`eos` / `mysql` 见 `.env.example` |
| `AUTH_MODE` | `dev` | POC 用固定验证码；`mobilecloud` 需先开通号码认证 |
| `DEV_OTP` | `123456` | `AUTH_MODE=dev` 时有效 |
| `MEMORY_MASTER_KEY` | 32 字节 base64 | **建议显式设置**；不设则首次启动生成到 `/mnt/data/master.key` |
| `AUTH_SECRET` | 任意随机串 | 不设则生成到 `/mnt/data/auth.secret` |
| `EOS_AK` / `EOS_SK` / `EOS_BUCKET` | — | 仅 `STORE=eos` |
| `MYSQL_URL` | — | 仅 `STORE=mysql` |

> 平台会把环境变量同步给运行时并落库；`MEMORY_MASTER_KEY` 属于长期密钥，更稳妥的做法是首次启动生成到 PVC 后立即备份 `master.key`，或改为从 KMS 注入（尚未实现）。

## 5. 已知限制

1. **只能单实例。** 会话存在进程内存里（`lib/auth.js`），master key 也在单个数据目录。多实例会出现「A 签发的 token 到 B 不认」。
2. **删除实例会删掉 PVC 记录。** 密文与 master.key 都会丢；`release`（释放）只保数据不动。
3. **端口必须一致。** 实测现有 OpenClaw 实例：控制台填 8080，容器实际监听 18789，公网入口仍能访问——说明路由端口不一定等于你填的值。首次部署后务必用 `publicUrl` 实测 `/health`。
4. **健康检查**：根路径 `/` 和 `/health` 都返回 200，可直接用于存活探测。
5. **HTTPS/WAF** 由平台 Ingress 提供，容器内只跑 HTTP。

## 6. 部署后验收（3 分钟）

```bash
BASE=https://<实例的 publicUrl>

curl -s $BASE/health
# {"ok":true,"store":"local","authMode":"dev","time":"..."}

TOKEN=$(curl -s $BASE/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"agent_id":"agent-a","phone":"13800138000","code":"123456"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')

curl -s $BASE/v1/memory \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"content":"OAS 部署验证","tags":["probe"]}'

curl -s "$BASE/v1/memory?space=private%3Aagent-a" -H "Authorization: Bearer $TOKEN"
```

再进「测试与接入 → SSH 终端」，确认 `ls /mnt/data` 能看到 `master.key` / `auth.secret` / `objects/`。

## 7. 已验证的部分

- 在现有 OAS 实例（Ubuntu 24.04 / Node 24 / 3C10G）内直接跑通本服务：`/health` 正常、登录、写入、密文落盘。
- 容器出网正常（`registry.npmjs.org`、`github.com` 均 200），`/mnt/data` 对 `oas` 用户可写。
- 未验证：`deploy/oas/Dockerfile` 的实际构建与推送（本机 Docker daemon 未运行，且 Harbor 需凭证）。