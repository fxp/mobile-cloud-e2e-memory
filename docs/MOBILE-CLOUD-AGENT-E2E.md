# 在真实移动云上验证云端 Agent 使用记忆

**现场通过的条件**：Agent C 的规划进程实际运行在移动云 ECS；密文 relay 实际运行在移动云 ECS；用用户 Mac 上的真实 Vault 和钥匙串完成授权、保存、云端发起、设备选中、撤销、再授权、故障恢复和脱敏取证。Mac 是系统设计中的持钥端。提交此方案时，已完成 Mac 与本地 Ubuntu 虚拟机的 SSH 双向链路预检，真实移动云的验收状态为**待执行**。[云端 Agent 设计与协议](CLOUD-AGENT.md) · [本地分机预检日志](proof/cloud-agent-vm.txt)

## 1. 准备三端

| 位置 | 示例 SSH 别名 | 准备与记录 |
|---|---|---|
| Mac | — | 解锁登录钥匙串，安装 Node.js 18.17+、npm、Swift 与 OpenSSH。使用独立验收设备目录、虚构行程和专用凭证。 |
| 移动云存储 ECS | `memory-ecs` | 按[移动云 v2 部署手册第 1 节](MOBILE-CLOUD-V2.md#1-在-ecs-安装密文服务)安装 relay 和 systemd unit。确认 `systemctl is-active travel-memory-relay` 返回 `active`，8792 仅监听回环。 |
| 移动云 Agent ECS | `travel-c-ecs` | 使用运行 Agent 的专用系统账户，安装 Git 和 Node.js 18.17+。这台机器运行 C，只持 C 的凭证。两台 ECS 可在同一 VPC；分机便于核对访问和日志归属。 |

三端使用同一仓库提交。在新工作目录克隆仓库，或在已有工作目录拉取目标版本，在各端保存 `git rev-parse HEAD` 和 UTC 时间。截取移动云控制台的实例地域、运行状态与角色标签，对账号、IP 和实例标识脱敏。同步各端时钟，给本轮验收设置独立时间窗。SSH 安全组允许 Mac 的管理出口，两个数据端口使用回环监听。

## 2. 配对工作负载，连通两条链路

**Agent ECS**：在 C 的专用账户下创建凭证。重复执行会保留原凭证。将输出的指纹与稍后 Mac 上的“配对指纹”比对。终端只输出指纹。

```sh
install -d -m 0700 "$HOME/.config/travel-agent"
if [ ! -e "$HOME/.config/travel-agent/pair.token" ]; then
  (umask 077; set -C; node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))' > "$HOME/.config/travel-agent/pair.token")
fi
node -e 'const fs=require("node:fs"),c=require("node:crypto");const k=fs.readFileSync(process.argv[1],"utf8").trim();console.log(c.createHash("sha256").update(k).digest("hex").slice(0,16))' "$HOME/.config/travel-agent/pair.token"
```

**Mac，第一个终端**：核对两台 ECS 的 SSH 主机指纹。建立到存储 ECS 的正向隧道并保持连接。

```sh
ssh -N -T -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -L 127.0.0.1:18792:127.0.0.1:8792 memory-ecs
```

**Mac，第二个终端**：在仓库根目录启动 Vault。示例通过已有管理权限分别读取两套凭证；若由秘密管理工具注入相同环境变量，可直接设置 URL、设备目录和端口后启动。保留该终端以收集脱敏的设备事件。

```sh
(
  set -e
  relay_pair=$(ssh -T memory-ecs 'sudo -n cat /etc/travel-memory/relay.env')
  agent_pair=$(ssh -T travel-c-ecs 'cat "$HOME/.config/travel-agent/pair.token"')
  test -n "$agent_pair"
  export TRAVEL_SYNC_TOKEN="${relay_pair#TRAVEL_SYNC_TOKEN=}"
  export TRAVEL_AGENT_TOKEN="$agent_pair"
  export TRAVEL_CLOUD_URL=http://127.0.0.1:18792 TRAVEL_AGENT_PORT=8793
  export TRAVEL_DEVICE_DIR="$HOME/Library/Application Support/Shared Agent Memory/ecs-agent-qa"
  npm run travel
)
```

**Mac，第三个终端**：打开启动终端打印的私有入口。随后建立到 Agent ECS 的反向隧道，保持连接。隧道目标必须是上一步打印的“云端助手专用任务入口”端口。

```sh
open "$HOME/Library/Application Support/Shared Agent Memory/ecs-agent-qa/open.html"
ssh -N -T -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -R 127.0.0.1:18793:127.0.0.1:8793 travel-c-ecs
```

**Agent ECS**：`ss -ltn 'sport = :18793'` 应只显示 `127.0.0.1:18793`；如有通配监听，先停止隧道并调整 sshd 的 `GatewayPorts`。在 C 的仓库根目录运行以下交互 CLI。每输入一行任务并回车就会打印一条 JSON 回执，Ctrl+D 结束进程。验收使用“周五去杭州”；私人备注仅在 Mac 的 A 表单输入。

```sh
export TRAVEL_AGENT_TOKEN="$(cat "$HOME/.config/travel-agent/pair.token")"
export TRAVEL_AGENT_URL=http://127.0.0.1:18793
node travel/remote-agent.js
```

## 3. 按顺序执行验收

先在存储 ECS 运行 `journalctl -u travel-memory-relay -f`。选择一个专用验收 Vault 与 relay，记录窗口内 PUT/GET 的**增量**。每次 C 收到回执后，在 Mac 点击“查看最近方案”，核对回执与设备终端日志。回执在本机选择完成前就会发出，必要时再次刷新。R01 至 R07 串行执行，便于对账。

| 编号 | 操作 | 通过条件 |
|---|---|---|
| R01 初始与写入 | 确认 A、B、C 均关闭；只开启 A 写。A 保存“飞机”和仅在 Mac 生成的合成备注。保持 B 关闭。 | Mac 显示保存成功；存储侧新增 1 PUT。C 的指纹与 Agent ECS 一致，C 默认关闭。 |
| R02 默认拒绝 | 在 C 的交互进程输入任务一次。 | C 仍只收回执；Mac 私有结果为空，设备记 `C select empty`；relay 新增 0 GET。 |
| R03 用户单独授权 C | 在 Mac 打开 C 的“在本机使用出行偏好”开关，用同一 C 进程再次提交同一任务。 | C 任务输出只有 `receipt`；Mac 显示该回执与“航空方案”；relay 新增 1 GET。B 仍关闭。 |
| R04 即时撤销 | 关闭 C 开关，用原进程再提交。Ctrl+D 退出，启动新进程并再次提交。 | 两次 C 的应答格式与 R03 相同。Mac 清空既有私有结果，两次均为 `empty`；relay 合计新增 0 GET。 |
| R05 更新与再授权 | 保持 C 关闭，让 A 改存“自驾”。再开启 C，提交同一任务。 | 与新回执匹配的本机结果为“自驾方案”。本步新增 1 PUT、1 GET；C 全程无选中字段。 |
| R06 本地回归 | 临时授予 B 读取，新建 B 会话规划行程，然后只关闭 B 再规划；同时用 C 再提交一次。 | B 先采用自驾，撤销后返回没有可用偏好。C 仍可在本机选出自驾。三项授权彼此独立。 |
| R07 重启 | 重启测试 relay。停止并用相同目录、钥匙串与配对凭证重启 Mac Vault，重新打开入口；必要时重连隧道，再在 C 新进程提交。 | C 的授权状态持久化，新结果使用最新偏好。设备重启后旧私有结果清空，新的回执对应本轮任务。 |
| R08 权限边界 | 从 Agent ECS 用 C 凭证对专用任务端口请求 `/agent/recall` 和 `/control/grants`；向任务入口发送错误类别。再用一枚无效测试凭证提交。 | 专用监听器对两个本机路由返回 404；有效凭证配错误类别返回 400；无效凭证返回 401。全程没有明文或密钥响应。 |
| R09 中断与恢复 | 在专用测试环境先断开 C 的反向隧道再提交；恢复后再试。随后只停测试 relay，保留 Vault 和两条隧道，授权 C 后提交。恢复 relay 后重新提交。 | 隧道断开时 C 报错且无回执；仅 relay 停止时 C 仍只得回执，设备显示“密文服务暂时不可用”；恢复后新任务成功。 |
| R10 在途撤销与轮换 | 三端记录同一提交号。在 Mac 和 Agent ECS 上运行 `npm run test:cloud-agent`，其中门闩精确停在读请求中途，撤销并重新授权。另在独立 QA 配置中生成新的 C 凭证，更新两端并重启 Vault。 | 在途旧回执没有私有结果。真实两端新指纹默认关闭，旧凭证 401；显式授权新身份后才可使用。自动化门闩结果和分机结果各自留存。 |

R08 可在 Agent ECS 另一个终端运行以下命令。先导入该账户的 `TRAVEL_AGENT_TOKEN`，命令只打印测试名和状态码。

```sh
node <<'NODE'
const base='http://127.0.0.1:18793', key=process.env.TRAVEL_AGENT_TOKEN;
(async()=>{
  for(const [name,route,token,expected] of [
    ['read','/agent/recall',key,404],['admin','/control/grants',key,404],
    ['category','/v2/tasks/travel',key,400],['identity','/v2/tasks/travel','invalid',401]]) {
    const r=await fetch(base+route,{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({type:'other',candidates:[]})});
    console.log(name,r.status); if(r.status!==expected) process.exitCode=1;
  }
})().catch(()=>{process.exitCode=1;});
NODE
```

## 4. 收集证据并签收

1. **Mac** 留存初始权限、C 授权后正确方案与对应回执、撤销后空结果三张截图；导出 `device <回执> C select selected/empty/unavailable` 事件。截图只用合成数据。以下为本地虚拟机预检示例：[默认关闭](proof/cloud-agent-01-default.png) · [授权后的私有选择](proof/cloud-agent-02-selected.png) · [撤销](proof/cloud-agent-03-revoked.png)。
2. **Agent ECS** 记录 UTC 时间、提交号、独立进程启动和 stdout 的回执。逐条检查应答的键集合严格等于 `["receipt"]`。C 本来就生成了三种交通候选，三个模式词本身不能充当泄露判据。核对返回包没有选中项、偏好值、备注、结果查询地址或解密密钥。
3. **存储 ECS** 保留 service 状态、时间窗内的脱敏 journal 和测试对象样本；验证对象仅含 `v/iv/tag/data`，解码后的加密载荷为 1024 字节。将验收专用的对象及两台 ECS 的日志通过 SSH 只读取回 Mac，再在 Mac 上扫描私有备注标记。记录样本数量、检查面和命中数，不把私有标记作为命令参数发给 ECS。不要在报告中放凭证、原始请求头、控制台入口或设备根密钥。
4. **判定与归档**：记录三端提交号、地域和脱敏实例标识、开始/结束 UTC 时间。为每一行保存“通过／失败／未执行、实际结果、回执、截图或日志路径”。任何未执行步骤继续标为待验。完整报告附上控制台实例证据，确认 C 与 relay 确实运行在指定的移动云 ECS，才将本轮标为移动云全流程通过。
5. **结束**：关闭 C 的设备权限，停止验收 CLI、Vault 与 SSH 隧道；若使用专用云资源，按该验收环境的既定回收流程处理。

本地预检中，首次未授权提交产生 0 GET，授权后选到航空方案并产生 1 GET，撤销后原、新进程各提交一次，GET 数保持不变；更新后重新授权，设备选到自驾方案。Linux 容器落盘的两个对象均为密文。[逐次回执与计数](proof/cloud-agent-vm.txt) · [在途撤销等自动化结果](proof/cloud-agent-tests.txt)

## 在移动云 ECS 运行申请 MemoryKit 权限的 Agent A 和 B

Android Kit 的出行链路可独立验收。拓扑为两台移动云 ECS 分别运行 A、B，Pixel 通过 HTTPS 连接 Cloudflare 上的 MemoryKit Service。这个组合验证移动云上的 Agent 身份、申请、召回与撤销。2026 年 12 月 3 日已实测 Pixel、Cloudflare 和本机独立 Linux 容器；下面的 ECS 步骤留作现场验收。现有 OAS 报告记录的是早期服务端版本。

1. 两台 ECS 检出同一提交并安装 Node.js 20。在 A 的专用账户配置 A 的 `pairing.key` 和 `travel.public.pem`，在 B 的专用账户配置 B 的 `pairing.key` 和 `travel.private.pem`。分别设好 `MEMORYKIT_URL`、`MEMORYKIT_AGENT_KEY_FILE` 和 `MEMORYKIT_ENVELOPE_KEY_FILE`。用户配对密钥只交给用户。选择没有既有出行授权的专用实例。
2. 两机分别访问 `/health`，确认 `contentMode=agent-envelope-v1`。按[接入手册](AGENT-CONSENT.md)从 A 申请 write、从 B 申请 read,write。把各自的申请编号交给手机上的「出行助手」，分别同意 A 写入、B 读取。在两台 ECS 的命令输出中核对 `approved` 数组。
3. 在 A 运行 `node examples/paired-travel.js remember "验收用合成偏好"`。在 B 新开一个进程运行 `node examples/paired-travel.js plan "验收行程"`，确认自动召回匹配。保留一个已登录的 B 会话用于下一步。用 B 向记录接口读取响应，保存返回字段名与密文摘要。
4. 在 Pixel 上关闭 B 的读取。在原 B 会话和新登录的 B 会话中分别请求原记录及带类型的列表，四次均应返回 403。再运行 B 的 plan 命令，应回落到默认行程。用 A 的写入权限删除合成记录，再撤销 A 的测试授权。
5. 归档两台 ECS 的角色、地域、提交号、脱敏时间戳、两个申请的终态、返回码、密文摘要，以及手机上的逐项选择与撤销截图。保留测试前后的授权列表。隐藏配对密钥、Bearer、私钥、申请编号、设备号和云账号。通过条件是请求确实来自两个 ECS 进程、手机完成审批、所有预期拒绝生效且测试数据已清理。
