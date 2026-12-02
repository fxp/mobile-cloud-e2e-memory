#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:8787}"
PHONE="${PHONE:-13800138000}"
OTP="${OTP:-123456}"

json_field() {
  node -e '
    let s="";
    process.stdin.on("data", d => s += d);
    process.stdin.on("end", () => {
      const v = JSON.parse(s);
      const path = process.argv[1].split(".");
      let out = v;
      for (const k of path) out = out?.[k];
      process.stdout.write(String(out ?? ""));
    });
  ' "$1"
}

echo "== health"
curl -s "$BASE_URL/health"; echo

echo "== login"
TOKEN=$(curl -s "$BASE_URL/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"agent_id\":\"agent-a\",\"phone\":\"$PHONE\",\"code\":\"$OTP\"}" \
  | json_field token)

if [ -z "$TOKEN" ]; then
  echo "login failed" >&2
  exit 1
fi
echo "token length: ${#TOKEN}"

echo "== write"
curl -s "$BASE_URL/v1/memory" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"content":"smoke test memory","tags":["smoke"]}'; echo

echo "== list"
curl -s "$BASE_URL/v1/memory?space=private%3Aagent-a" \
  -H "Authorization: Bearer $TOKEN"; echo

echo "== key"
curl -s -X POST "$BASE_URL/v1/keys/space" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"space":"private:agent-a"}' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const v=JSON.parse(s);console.log({space:v.space,keyBytes:Buffer.from(v.spaceKey||"","base64").length})})'

echo "== logout"
curl -s -X POST "$BASE_URL/v1/auth/logout" \
  -H "Authorization: Bearer $TOKEN"; echo