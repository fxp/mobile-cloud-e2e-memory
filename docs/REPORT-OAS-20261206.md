# OAS 复验记录 · 2026-12-06

- 代码：`main` @ `46cef54`（含 owner 控制台、Agent 目录、全量撤销、审计过滤）
- 目标：确认最新方案能否在移动云 OAS 上完成
- 结论：**代码侧全部通过；OAS 环境本轮不可达，未能云上复跑**

## 1. 结论

| 项 | 结果 |
| --- | --- |
| 最新 main 本地验收 | ✅ 21 项本地 + 17 项远程，全过 |
| Owner 控制台 UI | ✅ 登录、按类型授权、全量撤销、审计均实测通过 |
| 授权 → Agent B 立刻可读 | ✅ UI 勾选后 B 读到 A 的 3 条记忆 |
| 撤销 → Agent B 立刻不可读 | ✅ 撤销后 `total=0`，审计 `revoke_agent OK` |
| **OAS 控制台访问** | ❌ `418` WAF 拦截 |
| **OAS Ingress 访问** | ❌ `36.137.217.119:443` TLS 直接断开 |

**不是代码问题**：控制台只是新增的静态页 `GET /v1/mk/console`，服务端接口和 OAS 部署方式都没有变化。上一次云上验证（[REPORT-OAS-LATEST.md](REPORT-OAS-LATEST.md)，12-03）的结论仍然成立。

## 2. 本地验收证据

```
$ npm run check && npm run test:memorykit
ℹ tests 21
ℹ pass 21
ℹ fail 0

$ node test/memorykit-remote.js http://127.0.0.1:8896
RESULT: 17 passed, 0 failed
```

Owner 控制台（`/v1/mk/console`）界面：

![控制台总览](proof/oas-console-20261206/01-console-overview.png)

在页面上给 Agent B 勾选「出行偏好 · 允许读」：

![授权后](proof/oas-console-20261206/02-grant-b-read.png)

对应的 API 结果（授权来自 UI，不是脚本）：

```
$ curl $B/v1/mk/memories -H "Authorization: Bearer $TB"
{"items":[{"id":"mem_353b…","type":"mk.type.preference.travel","agentId":"agent-a"},
          {"id":"mem_d48e…","agentId":"agent-a"},{"id":"mem_47f2…","agentId":"agent-a"}],
 "total":3}
```

点「撤销全部」并确认后：

![撤销后](proof/oas-console-20261206/03-revoke-all.png)

```
B list after revoke: {"items":[],"total":0}
audit tail: agent-a grant OK | agent-a write OK | agent-b revoke_agent OK
```

## 3. OAS 访问失败的具体表现

```
$ curl -o /dev/null -w "%{http_code}" https://uat-cloud.139.com/agentkit-op/
418                      # Sorry, your request has been intercepted ... Event ID:32-00000-11-...

$ curl --resolve oasrt-test.139.com:443:36.137.217.119 https://oasrt-test.139.com/
curl: (35) LibreSSL SSL_connect: SSL_ERROR_SYSCALL

$ echo | openssl s_client -connect 36.137.217.119:443 -servername oasrt-test.139.com
CONNECTED(00000003)
New, (NONE), Cipher is (NONE)     # TLS 握手未完成
```

- 更换浏览器 UA 后控制台仍是 `418`，说明不是 UA 规则，更像来源 IP / 行为触发的 WAF 拦截；
- Ingress 域名 DNS 正常（`36.137.217.119`），但 TLS 握手被对端重置；
- 同一网络下 `github.com`、`codeload.github.com`、`registry.npmjs.org` 均正常，排除本机断网。

## 4. 恢复后如何复跑（3 步）

```bash
# 1. 服务端实例（memory-agent-b）
cd /tmp && curl -sL -o repo.tgz https://codeload.github.com/fxp/mobile-cloud-e2e-memory/tar.gz/refs/heads/main
mkdir -p mk && tar -xzf repo.tgz -C mk --strip-components=1 && cd mk
node --test test/memorykit.test.js test/memorykit-console.test.js   # 期望 21 通过

# 2. 起服务（临时占用 18789，需先 sudo oas-ctl stop openclaw）
PORT=18789 DATA_DIR=/mnt/data/mk-test node server.js

# 3. 浏览器打开控制台，登录 13800138000 / 123456
#    http://127.0.0.1:18789/v1/mk/console
```

云上复跑时建议直接截取控制台页面（VNC 桌面或公网域名），替换本文第 2 节的本地截图。

## 5. 影响与结论

- 最新方案**没有引入 OAS 侧的新依赖**：控制台是静态 HTML，随服务一起发布；
- 本地已证明「类型授权 + 控制台操作 + 即时撤销 + 审计」闭环；
- 云上唯一缺口是环境访问，不是实现缺口；待 OAS 恢复后按第 4 节复跑即可闭环。