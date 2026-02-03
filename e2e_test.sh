#!/usr/bin/env bash
set -euo pipefail

# Media Storage Platform — E2E smoke test
# Checks: health endpoints, Keycloak token, gateway auth+proxy, upload, async processing, download original + thumbnail, (optional) delete, metrics pages.

# -----------------------------
# Config (override via env vars)
# -----------------------------
GATEWAY_BASE_URL="${GATEWAY_BASE_URL:-http://localhost:3000}"
FILE_SERVICE_BASE_URL="${FILE_SERVICE_BASE_URL:-http://localhost:3002}"
KEYCLOAK_BASE_URL="${KEYCLOAK_BASE_URL:-http://localhost:8080}"
REALM="${REALM:-media}"
CLIENT_ID="${CLIENT_ID:-media-api}"
USERNAME="${USERNAME:-alice}"
PASSWORD="${PASSWORD:-alice123}"

MINIO_BASE_URL="${MINIO_BASE_URL:-http://localhost:9000}"
RABBITMQ_MGMT_URL="${RABBITMQ_MGMT_URL:-http://localhost:15672}"
RABBITMQ_USER="${RABBITMQ_USER:-guest}"
RABBITMQ_PASS="${RABBITMQ_PASS:-guest}"

# Optional knobs
WAIT_SECONDS="${WAIT_SECONDS:-90}"          # max wait for async processing
SLEEP_SECONDS="${SLEEP_SECONDS:-2}"         # poll interval
DO_DELETE="${DO_DELETE:-0}"                 # set to 1 to attempt DELETE /api/files/:id
CHECK_MONITORING="${CHECK_MONITORING:-1}"   # set to 0 to skip monitoring checks
CHECK_RABBITMQ="${CHECK_RABBITMQ:-0}"       # set to 1 to try RabbitMQ mgmt API checks (queue name may differ)
RABBITMQ_QUEUE="${RABBITMQ_QUEUE:-processing}"

TEST_FILE="${TEST_FILE:-}"

usage() {
  cat <<EOF
Usage:
  TEST_FILE=/path/to/image.jpg ./e2e_test.sh

Env vars (optional):
  GATEWAY_BASE_URL        (default: $GATEWAY_BASE_URL)
  FILE_SERVICE_BASE_URL   (default: $FILE_SERVICE_BASE_URL)
  KEYCLOAK_BASE_URL       (default: $KEYCLOAK_BASE_URL)
  REALM                   (default: $REALM)
  CLIENT_ID               (default: $CLIENT_ID)
  USERNAME/PASSWORD       (default: $USERNAME / ******)
  WAIT_SECONDS            (default: $WAIT_SECONDS)
  DO_DELETE=1             attempt delete after downloads
  CHECK_RABBITMQ=1        try RabbitMQ management checks (needs mgmt enabled)
EOF
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || { echo "❌ Missing command: $1"; exit 1; }
}

json_get() {
  # Reads JSON from stdin and prints a key using python3.
  # Example: echo "$json" | json_get access_token
  local key="$1"
  python3 - <<PY
import sys, json
obj=json.load(sys.stdin)
key="${key}"
# Support dotted paths, e.g. "a.b.c"
cur=obj
for part in key.split("."):
    if isinstance(cur, dict) and part in cur:
        cur=cur[part]
    else:
        print("")
        sys.exit(0)
print(cur if not isinstance(cur,(dict,list)) else json.dumps(cur))
PY
}

curl_json() {
  # Curl helper that returns body, fails on non-2xx
  local url="$1"
  shift
  curl -fsS --connect-timeout 3 --max-time 25 "$@" "$url"
}

say() { echo -e "$*"; }

# -----------------------------
# Preconditions
# -----------------------------
if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then usage; exit 0; fi
need_cmd curl
need_cmd python3

# Determine test file
if [[ -z "$TEST_FILE" ]]; then
  for f in ./test.jpg ./test.jpeg ./test.png; do
    if [[ -f "$f" ]]; then TEST_FILE="$f"; break; fi
  done
fi
if [[ -z "$TEST_FILE" || ! -f "$TEST_FILE" ]]; then
  say "❌ TEST_FILE not found."
  say "   Provide a file path, e.g.:"
  say "   TEST_FILE=/Users/<you>/Downloads/IMG.jpg ./e2e_test.sh"
  exit 1
fi

OUT_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t msp_e2e)"
cleanup() { :; }
trap cleanup EXIT

say "== Media Storage Platform E2E =="
say "• Gateway:     $GATEWAY_BASE_URL"
say "• File svc:    $FILE_SERVICE_BASE_URL"
say "• Keycloak:    $KEYCLOAK_BASE_URL (realm=$REALM, client=$CLIENT_ID, user=$USERNAME)"
say "• Test file:   $TEST_FILE"
say "• Output dir:  $OUT_DIR"
say ""

# -----------------------------
# 1) Health checks (fast fail)
# -----------------------------
say "1) Health checks"
curl_json "$GATEWAY_BASE_URL/health" >/dev/null && say "✅ api-gateway /health"
curl_json "$FILE_SERVICE_BASE_URL/health" >/dev/null && say "✅ file-service /health"

# MinIO live/ready endpoints
curl_json "$MINIO_BASE_URL/minio/health/live" >/dev/null && say "✅ minio /minio/health/live"
curl_json "$MINIO_BASE_URL/minio/health/ready" >/dev/null && say "✅ minio /minio/health/ready"

# Keycloak OIDC discovery
curl_json "$KEYCLOAK_BASE_URL/realms/$REALM/.well-known/openid-configuration" >/dev/null && say "✅ keycloak OIDC discovery"
say ""

# -----------------------------
# 2) Get token (password grant)
# -----------------------------
say "2) Get Keycloak token"
RESP="$(curl -fsS --connect-timeout 3 --max-time 25 \
  -X POST "$KEYCLOAK_BASE_URL/realms/$REALM/protocol/openid-connect/token" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "grant_type=password" \
  --data-urlencode "client_id=$CLIENT_ID" \
  --data-urlencode "username=$USERNAME" \
  --data-urlencode "password=$PASSWORD" \
)"
TOKEN="$(echo "$RESP" | json_get access_token)"
REFRESH_TOKEN="$(echo "$RESP" | json_get refresh_token)"
EXPIRES_IN="$(echo "$RESP" | json_get expires_in)"
if [[ -z "$TOKEN" ]]; then
  say "❌ Failed to obtain access_token. Response:"
  echo "$RESP"
  exit 1
fi
export TOKEN
say "✅ token acquired (expires_in=${EXPIRES_IN}s, token_len=${#TOKEN})"
say ""

# -----------------------------
# 3) List files via gateway
# -----------------------------
say "3) GET /api/files"
FILES_JSON="$(curl_json "$GATEWAY_BASE_URL/api/files" -H "Authorization: Bearer $TOKEN")"
# Ensure it's JSON array-ish
python3 - <<PY
import sys, json
obj=json.loads(sys.argv[1])
assert isinstance(obj, list), "Expected a JSON array from /api/files"
print("ok")
PY "$FILES_JSON" >/dev/null
say "✅ gateway auth+proxy works (files_count=$(python3 - <<PY
import json,sys
print(len(json.loads(sys.argv[1])))
PY "$FILES_JSON"))"
say ""

# -----------------------------
# 4) Upload file
# -----------------------------
say "4) Upload file -> POST /api/files/upload"
UPLOAD_JSON="$(curl -fsS --connect-timeout 3 --max-time 120 \
  -X POST "$GATEWAY_BASE_URL/api/files/upload" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@${TEST_FILE}"
)"
FILE_ID="$(echo "$UPLOAD_JSON" | json_get id)"
if [[ -z "$FILE_ID" ]]; then
  say "❌ Upload failed or response missing id. Response:"
  echo "$UPLOAD_JSON"
  exit 1
fi
say "✅ uploaded, file_id=$FILE_ID"
say ""

# -----------------------------
# 5) Wait for async processing
# -----------------------------
say "5) Wait for async processing (processed=true) (timeout=${WAIT_SECONDS}s)"
deadline=$(( $(date +%s) + WAIT_SECONDS ))
processed="false"
thumb_key=""

while [[ $(date +%s) -lt $deadline ]]; do
  cur="$(curl_json "$GATEWAY_BASE_URL/api/files" -H "Authorization: Bearer $TOKEN")"
  # find the file by id
  py_out="$(python3 - <<PY
import json,sys
files=json.loads(sys.argv[1])
fid=sys.argv[2]
for f in files:
    if f.get("id")==fid:
        print(str(bool(f.get("processed"))).lower())
        print(f.get("thumbnail_key") or "")
        sys.exit(0)
print("missing")
print("")
PY "$cur" "$FILE_ID")"
  processed="$(echo "$py_out" | sed -n '1p')"
  thumb_key="$(echo "$py_out" | sed -n '2p')"

  if [[ "$processed" == "true" ]]; then
    say "✅ processed=true"
    break
  fi

  if [[ "$processed" == "missing" ]]; then
    say "⚠️  file not visible in list yet (still propagating) ..."
  else
    say "… processed=false, waiting ..."
  fi
  sleep "$SLEEP_SECONDS"
done

if [[ "$processed" != "true" ]]; then
  say "❌ Timeout waiting for processing. Try checking data-processor logs / RabbitMQ queue."
  exit 1
fi
say "• thumbnail_key: ${thumb_key:-<empty>}"
say ""

# -----------------------------
# 6) Download original + thumbnail
# -----------------------------
say "6) Download original"
ORIG_PATH="$OUT_DIR/original_${FILE_ID}.bin"
curl -fsSL --connect-timeout 3 --max-time 120 \
  "$GATEWAY_BASE_URL/api/files/$FILE_ID/download" \
  -H "Authorization: Bearer $TOKEN" \
  -o "$ORIG_PATH"
orig_size="$(python3 - <<PY
import os,sys
print(os.path.getsize(sys.argv[1]))
PY "$ORIG_PATH")"
[[ "$orig_size" -gt 0 ]] || { say "❌ original download is empty"; exit 1; }
say "✅ original saved: $ORIG_PATH (${orig_size} bytes)"

say "7) Download thumbnail"
THUMB_PATH="$OUT_DIR/thumb_${FILE_ID}.bin"
curl -fsSL --connect-timeout 3 --max-time 120 \
  "$GATEWAY_BASE_URL/api/files/$FILE_ID/thumbnail" \
  -H "Authorization: Bearer $TOKEN" \
  -o "$THUMB_PATH" || {
    say "❌ thumbnail endpoint failed"
    exit 1
  }
thumb_size="$(python3 - <<PY
import os,sys
print(os.path.getsize(sys.argv[1]))
PY "$THUMB_PATH")"
[[ "$thumb_size" -gt 0 ]] || { say "❌ thumbnail download is empty"; exit 1; }
say "✅ thumbnail saved: $THUMB_PATH (${thumb_size} bytes)"
say ""

# -----------------------------
# 7) Optional: check monitoring endpoints
# -----------------------------
if [[ "$CHECK_MONITORING" == "1" ]]; then
  say "8) Monitoring quick checks"
  curl -fsS "$GATEWAY_BASE_URL/metrics" >/dev/null && say "✅ gateway /metrics"
  curl -fsS "$GATEWAY_BASE_URL/health" >/dev/null && say "✅ gateway /health"
  say ""
fi

# -----------------------------
# 8) Optional: check RabbitMQ mgmt queue length
# -----------------------------
if [[ "$CHECK_RABBITMQ" == "1" ]]; then
  say "9) RabbitMQ mgmt check (best effort)"
  # Note: queue name must match your app. If it doesn't exist, we don't fail hard.
  if curl -fsS -u "$RABBITMQ_USER:$RABBITMQ_PASS" \
      "$RABBITMQ_MGMT_URL/api/queues/%2F/$RABBITMQ_QUEUE" >/dev/null 2>&1; then
    q="$(curl -fsS -u "$RABBITMQ_USER:$RABBITMQ_PASS" \
      "$RABBITMQ_MGMT_URL/api/queues/%2F/$RABBITMQ_QUEUE")"
    msgs="$(echo "$q" | json_get messages)"
    say "✅ queue '$RABBITMQ_QUEUE' exists, messages=$msgs"
  else
    say "⚠️  queue '$RABBITMQ_QUEUE' not found (or mgmt API disabled) — skipping"
  fi
  say ""
fi

# -----------------------------
# 9) Optional: DELETE
# -----------------------------
if [[ "$DO_DELETE" == "1" ]]; then
  say "10) Delete file (best effort) -> DELETE /api/files/$FILE_ID"
  # If endpoint not implemented, skip without failing.
  code="$(curl -s -o /dev/null -w "%{http_code}" \
    -X DELETE "$GATEWAY_BASE_URL/api/files/$FILE_ID" \
    -H "Authorization: Bearer $TOKEN" || true)"
  if [[ "$code" == "200" || "$code" == "204" ]]; then
    say "✅ deleted ($code)"
  else
    say "⚠️  delete not confirmed (HTTP $code) — endpoint may be not implemented"
  fi
  say ""
fi

say "=============================="
say "✅ E2E PASSED"
say "Downloads:"
say "  • Original:  $ORIG_PATH"
say "  • Thumbnail: $THUMB_PATH"
say "=============================="
