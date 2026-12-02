#!/usr/bin/env bash
# MemoryKit 端到端演示：
#   用户手机号认证 -> Agent A 写入 -> Agent B 同号登录默认看不到
#   -> 用户按类型授权 -> B 读到 -> 撤销 -> B 立即看不到
#
# 用法：bash examples/memorykit-demo.sh [port]
set -euo pipefail

PORT="${1:-8898}"
BASE="http://127.0.0.1:${PORT}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$(mktemp -d)"
PHONE="13800138000"

cd "$ROOT"
DATA_DIR="$DATA" PORT="$PORT" node server.js >"$DATA/server.log" 2>&1 &
pid=$!
trap 'kill $pid 2>/dev/null || true; rm -rf "$DATA"' EXIT
sleep 1.2

json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(eval(process.argv[1]))}catch(e){console.log("ERR:"+s)}})' "$1"; }

echo "== 1. 用户本人登录（owner，只做授权）"
OWNER=$(curl -s "$BASE/v1/owner/login" -H 'Content-Type: application/json' \
  -d "{\"phone\":\"$PHONE\",\"code\":\"123456\"}" | json 'j.token')
echo "owner token: ${OWNER:0:24}..."

echo "== 2. Agent A / Agent B 用同一手机号登录"
TA=$(curl -s "$BASE/v1/auth/login" -H 'Content-Type: application/json' \
  -d "{\"agent_id\":\"agent-a\",\"phone\":\"$PHONE\",\"code\":\"123456\"}" | json 'j.token')
TB=$(curl -s "$BASE/v1/auth/login" -H 'Content-Type: application/json' \
  -d "{\"agent_id\":\"agent-b\",\"phone\":\"$PHONE\",\"code\":\"123456\"}" | json 'j.token')
echo "A: ${TA:0:24}...  B: ${TB:0:24}..."

echo "== 3. 未授权时 A 写入被拒绝（默认拒绝）"
curl -s -o /dev/null -w "HTTP %{http_code}\n" "$BASE/v1/mk/memories" \
  -H "Authorization: Bearer $TA" -H 'Content-Type: application/json' \
  -d '{"type":"mk.type.preference.travel","content":"偏好高铁二等座"}'

echo "== 4. 用户授权 A 写入出行偏好"
curl -s -X PUT "$BASE/v1/mk/grants" -H "Authorization: Bearer $OWNER" \
  -H 'Content-Type: application/json' \
  -d '{"agent_id":"agent-a","type":"mk.type.preference.travel","read":false,"write":true}' \
  | json 'JSON.stringify(j.grant)'

echo "== 5. A 写入一条出行偏好"
MEM=$(curl -s "$BASE/v1/mk/memories" -H "Authorization: Bearer $TA" \
  -H 'Content-Type: application/json' \
  -d '{"type":"mk.type.preference.travel","content":"偏好高铁二等座，靠窗，周五晚出发","tags":["rail"]}')
echo "$MEM"
ID=$(echo "$MEM" | json 'j.id')

echo "== 6. B 同号登录，默认什么也看不到"
curl -s "$BASE/v1/mk/memories" -H "Authorization: Bearer $TB" | json '"total="+j.total'

echo "== 7. B 直接按 id 读，也被拒绝"
curl -s "$BASE/v1/mk/memories/$ID" -H "Authorization: Bearer $TB" \
  -o /dev/null -w "HTTP %{http_code}\n"

echo "== 8. 用户把出行偏好授权给 B（只读）"
curl -s -X PUT "$BASE/v1/mk/grants" -H "Authorization: Bearer $OWNER" \
  -H 'Content-Type: application/json' \
  -d '{"agent_id":"agent-b","type":"mk.type.preference.travel","read":true,"write":false}' \
  | json 'JSON.stringify(j.grant)'

echo "== 9. B 现在能看到，并能解密 A 写的内容"
curl -s "$BASE/v1/mk/memories" -H "Authorization: Bearer $TB" | json 'JSON.stringify(j.items)'
curl -s "$BASE/v1/mk/memories/$ID" -H "Authorization: Bearer $TB" | json 'j.content'

echo "== 10. 用户撤销后，B 立即看不到"
curl -s -X DELETE "$BASE/v1/mk/grants" -H "Authorization: Bearer $OWNER" \
  -H 'Content-Type: application/json' \
  -d '{"agent_id":"agent-b","type":"mk.type.preference.travel"}' | json 'JSON.stringify(j)'
curl -s "$BASE/v1/mk/memories" -H "Authorization: Bearer $TB" | json '"total="+j.total'
curl -s "$BASE/v1/mk/memories/$ID" -H "Authorization: Bearer $TB" \
  -o /dev/null -w "HTTP %{http_code}\n"

echo "== 11. 审计日志"
curl -s "$BASE/v1/mk/audit?limit=8" -H "Authorization: Bearer $OWNER" \
  | json 'j.items.map(i=>i.at.slice(11,19)+" "+i.agentId+" "+i.action+" "+(i.type||"")+" "+i.result).join("\n")'

echo "== 12. 密文目录里没有明文"
grep -rl "高铁二等座" "$DATA/objects" 2>/dev/null && echo "LEAK!" || echo "no plaintext on disk"