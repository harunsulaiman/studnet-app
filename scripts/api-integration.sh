#!/usr/bin/env bash
# API integration checks against a disposable Postgres + Redis (CI service containers).
# Runs migrations from scratch, boots the compiled API, then exercises health, auth,
# session persistence and access control. No production database is ever touched.
#
#   DATABASE_URL=... REDIS_URL=... JWT_ACCESS_SECRET=... JWT_REFRESH_SECRET=... \
#     bash scripts/api-integration.sh
set -euo pipefail

PORT="${PORT:-4010}"
BASE="http://127.0.0.1:${PORT}/api/v1"
JAR="$(mktemp)"
LOG="$(mktemp)"
EMAIL="ci.$(date +%s)${RANDOM}@example.test"
PASSWORD="Password123!"
FAILED=0

cleanup() {
  if [[ -n "${API_PID:-}" ]]; then kill "$API_PID" 2>/dev/null || true; fi
}
trap cleanup EXIT

step() { printf '\n==> %s\n' "$1"; }
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; FAILED=1; }

step 'prisma migrate deploy (from empty database)'
npm run prisma:deploy

step "starting API on port ${PORT}"
NODE_ENV=test node apps/api/dist/main.js >"$LOG" 2>&1 &
API_PID=$!

PORT_UP=0
for _ in $(seq 1 40); do
  if curl -fsS -o /dev/null "${BASE}/health" 2>/dev/null; then PORT_UP=1; break; fi
  if ! kill -0 "$API_PID" 2>/dev/null; then
    echo 'API process exited before becoming healthy'; cat "$LOG"; exit 1
  fi
  sleep 1
done
if [[ "$PORT_UP" -ne 1 ]]; then
  echo 'API never answered /health'; cat "$LOG"; exit 1
fi
pass 'GET /health (liveness)'

step 'readiness'
if curl -fsS "${BASE}/health/ready" | grep -q '"status":"ok"'; then
  pass 'GET /health/ready reports database + redis up'
else
  curl -sS "${BASE}/health/ready" || true
  fail 'GET /health/ready did not report ok'
fi

step 'registration sets auth cookies'
CODE=$(curl -sS -o /dev/null -w '%{http_code}' -c "$JAR" -X POST "${BASE}/auth/register" \
  -H 'content-type: application/json' \
  -d "{\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\",\"displayName\":\"CI Runner\"}")
[[ "$CODE" == '201' ]] && pass 'POST /auth/register -> 201' || fail "POST /auth/register -> ${CODE}"
grep -q 'studnet_refresh' "$JAR" && pass 'refresh cookie issued' || fail 'refresh cookie missing'

step 'session persists on the access cookie'
if curl -fsS -b "$JAR" "${BASE}/auth/me" | grep -q "$EMAIL"; then
  pass 'GET /auth/me returns the registered user'
else
  fail 'GET /auth/me did not return the registered user'
fi

step 'protected endpoint rejects anonymous callers'
CODE=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "${BASE}/uploads/sign" \
  -H 'content-type: application/json' -d '{"contentType":"image/png"}')
[[ "$CODE" == '401' ]] && pass 'POST /uploads/sign -> 401 without auth' || fail "POST /uploads/sign -> ${CODE}"

step 'logout invalidates the session'
curl -sS -o /dev/null -b "$JAR" -c "$JAR" -X POST "${BASE}/auth/logout"
CODE=$(curl -sS -o /dev/null -w '%{http_code}' -b "$JAR" "${BASE}/auth/me")
[[ "$CODE" == '401' ]] && pass 'GET /auth/me -> 401 after logout' || fail "GET /auth/me after logout -> ${CODE}"

step 'login + refresh rotation'
CODE=$(curl -sS -o /dev/null -w '%{http_code}' -c "$JAR" -X POST "${BASE}/auth/login" \
  -H 'content-type: application/json' \
  -d "{\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\"}")
[[ "$CODE" == '200' ]] && pass 'POST /auth/login -> 200' || fail "POST /auth/login -> ${CODE}"
CODE=$(curl -sS -o /dev/null -w '%{http_code}' -b "$JAR" -c "$JAR" -X POST "${BASE}/auth/refresh")
[[ "$CODE" == '200' ]] && pass 'POST /auth/refresh -> 200' || fail "POST /auth/refresh -> ${CODE}"
if curl -fsS -b "$JAR" "${BASE}/auth/me" | grep -q "$EMAIL"; then
  pass 'session survives refresh rotation'
else
  fail 'session lost after refresh rotation'
fi

step 'error responses do not leak stack traces'
BODY=$(curl -sS -X POST "${BASE}/auth/login" -H 'content-type: application/json' -d '{"email":"nope","password":""}')
if printf '%s' "$BODY" | grep -qiE 'at [A-Za-z]+\.|node_modules|prisma'; then
  fail 'error body looks like it contains internals'
else
  pass 'validation error body is sanitised'
fi

if [[ "$FAILED" -ne 0 ]]; then
  echo; echo 'API integration checks failed'; echo '--- API log tail ---'; tail -n 40 "$LOG"; exit 1
fi
echo; echo 'All API integration checks passed.'
