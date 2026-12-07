# 双 Agent 在 OAS 上的验收脚本

三个脚本分别在**不同的实例**里执行，验证「A 写、B 读、用户授权」的完整链路。

## 前置

1. 两个 OAS 实例（分别承载 Agent A 和 B）；
2. Memory 服务跑在其中一个实例上：

```bash
BIND_HOST=0.0.0.0 PORT=18789 DATA_DIR=/mnt/data/mk node server.js
```

3. 拿到服务所在实例的**内网 IP**（`hostname -i`），另一个实例用它访问。

在测试网络内限制该端口的访问范围。[OAS 部署手册](../../deploy/oas/README.md)

## 步骤

在服务所在实例：

```bash
BASE=http://127.0.0.1:18789 \
AGENT=agent-a TYPE=mk.type.preference.travel READ=false WRITE=true \
bash examples/oas-two-agents/owner-grant.sh
```

在 Agent A 所在实例：

```bash
BASE=http://<服务实例内网IP>:18789 \
bash examples/oas-two-agents/a-write.sh
```

回到服务实例（Agent B 也在同一台时用 127.0.0.1）：

```bash
BASE=http://127.0.0.1:18789 \
AGENT=agent-b TYPE=mk.type.preference.travel READ=true WRITE=false \
bash examples/oas-two-agents/owner-grant.sh

BASE=http://127.0.0.1:18789 bash examples/oas-two-agents/b-read.sh
```

撤销：

```bash
state="${MK_DEMO_DIR:-$HOME/.memorykit-oas-demo}"
OWNER=$(cat "$state/owner.token")
curl -s -X DELETE http://127.0.0.1:18789/v1/mk/grants \
  -H "Authorization: Bearer $OWNER" -H 'Content-Type: application/json' \
  -d '{"agent_id":"agent-b","type":"mk.type.preference.travel"}'
curl -s http://127.0.0.1:18789/v1/mk/memories -H "Authorization: Bearer $(cat "$state/b.token")"
```

预期：撤销后列表为空，按 id 读返回 `MK_READ_NOT_AUTHORIZED`。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `BASE` | 必填 | Memory 服务地址 |
| `PHONE` / `OTP` | 13800138000 / 123456 | dev 模式手机号与验证码 |
| `TYPE` | `mk.type.preference.travel` | 记忆类型 |
| `AGENT` | 必填（授权脚本） | `agent-a` / `agent-b` |
| `READ` / `WRITE` | false / true | 授权位 |
| `EXPIRES_IN` | 0 | 授权有效期（秒），0 为长期 |
