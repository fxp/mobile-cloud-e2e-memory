#!/usr/bin/env bash
# 用户授权：给某个 Agent 授予某类型的读写权限。
# 用法：BASE=http://<memory-service>:18789 AGENT=agent-a TYPE=mk.type.preference.travel \
#       READ=false WRITE=true bash examples/oas-two-agents/owner-grant.sh
set -euo pipefail
umask 077
state="${MK_DEMO_DIR:-$HOME/.memorykit-oas-demo}"
mkdir -p "$state"
BASE="${BASE:?需要 BASE，例如 http://memory-service:18789}"
PHONE="${PHONE:-13800138000}"
OTP="${OTP:-123456}"
AGENT="${AGENT:?需要 AGENT，例如 agent-a}"
TYPE="${TYPE:?需要 TYPE，例如 mk.type.preference.travel}"
READ="${READ:-false}"
WRITE="${WRITE:-true}"
EXPIRES_IN="${EXPIRES_IN:-0}"

OWNER=$(curl -s "$BASE/v1/owner/login" -H 'Content-Type: application/json' \
  -d "{\"phone\":\"$PHONE\",\"code\":\"$OTP\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
echo "$OWNER" > "$state/owner.token"

curl -s -X PUT "$BASE/v1/mk/grants" -H "Authorization: Bearer $OWNER" \
  -H 'Content-Type: application/json' \
  -d "{\"agent_id\":\"$AGENT\",\"type\":\"$TYPE\",\"read\":$READ,\"write\":$WRITE,\"expires_in\":$EXPIRES_IN}"
echo
