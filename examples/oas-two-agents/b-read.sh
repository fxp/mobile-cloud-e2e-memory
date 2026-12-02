#!/usr/bin/env bash
# Agent B 读取：先列可见记忆，再按 id 读明文。
# 用法：BASE=http://<memory-service>:18789 [ID=mem_...] bash examples/oas-two-agents/b-read.sh
set -euo pipefail
BASE="${BASE:?需要 BASE}"
PHONE="${PHONE:-13800138000}"
OTP="${OTP:-123456}"
ID="${ID:-$(node -pe 'try{JSON.parse(require("fs").readFileSync("/tmp/mk-write.json","utf8")).id}catch(e){""}')}"

TB=$(curl -s "$BASE/v1/auth/login" -H 'Content-Type: application/json' \
  -d "{\"agent_id\":\"agent-b\",\"phone\":\"$PHONE\",\"code\":\"$OTP\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
echo "$TB" > /tmp/mk-b.token

echo "[B] 可见列表:"
curl -s "$BASE/v1/mk/memories" -H "Authorization: Bearer $TB"; echo

if [ -n "$ID" ]; then
  echo "[B] 读取 $ID:"
  curl -s "$BASE/v1/mk/memories/$ID" -H "Authorization: Bearer $TB"; echo
fi