#!/usr/bin/env bash
# Agent A 写入一条记忆（需要一个已授权 write 的类型）。
# 用法：BASE=http://<memory-service>:18789 TYPE=mk.type.preference.travel \
#       CONTENT='偏好高铁二等座' bash examples/oas-two-agents/a-write.sh
set -euo pipefail
umask 077
state="${MK_DEMO_DIR:-$HOME/.memorykit-oas-demo}"
mkdir -p "$state"
BASE="${BASE:?需要 BASE}"
PHONE="${PHONE:-13800138000}"
OTP="${OTP:-123456}"
TYPE="${TYPE:-mk.type.preference.travel}"
CONTENT="${CONTENT:-偏好高铁二等座，靠窗，周五晚出发}"

TA=$(curl -s "$BASE/v1/auth/login" -H 'Content-Type: application/json' \
  -d "{\"agent_id\":\"agent-a\",\"phone\":\"$PHONE\",\"code\":\"$OTP\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')

Body=$(node -e 'console.log(JSON.stringify({type:process.argv[1],content:process.argv[2],tags:["demo"]}))' "$TYPE" "$CONTENT")
curl -s "$BASE/v1/mk/memories" -H "Authorization: Bearer $TA" \
  -H 'Content-Type: application/json' -d "$Body" | tee "$state/write.json"
echo
