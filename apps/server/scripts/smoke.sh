#!/usr/bin/env bash
# End-to-end smoke check of a release build: pairing, the MCP endpoint, agent
# identity, a write, host checks, memory and a clean shutdown that saves.
# Needs only bash, curl, sed and grep.
#
#   bash apps/server/scripts/smoke.sh
#
# It builds the release binary first. Set DELIGHT_BIN to test another binary
# instead, or DELIGHT_SMOKE_PORT to use another port.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
BIN="${DELIGHT_BIN:-$ROOT/target/release/delight}"
PORT="${DELIGHT_SMOKE_PORT:-7419}"
BASE="http://127.0.0.1:$PORT"
WORK="$(mktemp -d)"
PID=""

cleanup() {
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

pass() { printf '  ok    %s\n' "$1"; }
fail() {
  printf '  FAIL  %s\n' "$1"
  if [ -f "$WORK/server.log" ]; then
    echo "--- server log ---"
    tail -n 40 "$WORK/server.log"
  fi
  exit 1
}

# Without DELIGHT_BIN, build first so the check never runs a stale binary.
# Cargo only rebuilds what changed, so this is quick when it is current.
if [ -z "${DELIGHT_BIN:-}" ]; then
  echo "Building the release binary..."
  (cd "$ROOT" && cargo build --release --locked -p delight-server)
fi
if [ ! -x "$BIN" ]; then
  fail "no binary at $BIN"
fi

DIRS=(--projects "$WORK/projects" --data-dir "$WORK/data")
echo "Delight smoke check with $BIN"

# Listening beyond this computer needs --remote.
"$BIN" --addr "0.0.0.0:$PORT" "${DIRS[@]}" >"$WORK/refused.log" 2>&1 &
REFUSED=$!
sleep 1
if kill -0 "$REFUSED" 2>/dev/null; then
  kill "$REFUSED" 2>/dev/null || true
  fail "--addr 0.0.0.0 without --remote should refuse to start"
fi
if wait "$REFUSED"; then
  fail "--addr 0.0.0.0 without --remote should exit with an error"
fi
grep -q -- "--remote" "$WORK/refused.log" || fail "the refusal should mention --remote"
pass "refuses to listen on all interfaces without --remote"

# Pair an agent. The token is only ever kept in this variable.
PAIRED="$("$BIN" pair --name "Smoke test" --json "${DIRS[@]}")"
TOKEN="$(printf '%s' "$PAIRED" | sed -E 's/.*"token":"(dlt_[0-9a-f]+)".*/\1/')"
case "$TOKEN" in
  dlt_*) pass "paired an agent" ;;
  *) fail "pair --json should print a token" ;;
esac
if printf '%s' "$PAIRED" | sed -E 's/"token":"[^"]*"//' | grep -q "$TOKEN"; then
  fail "the token should appear only in the token field"
fi
grep -q "$TOKEN" "$WORK/data/agents.json" && fail "agents.json should hold a hash, not the token"
pass "keeps only a hash of the token"

"$BIN" --addr "127.0.0.1:$PORT" "${DIRS[@]}" >"$WORK/server.log" 2>&1 &
PID=$!
for _ in $(seq 1 50); do
  if curl -s "$BASE/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
[ "$(curl -s "$BASE/health")" = "ok" ] || fail "the server should answer /health"
pass "started on $BASE"
grep -q "MCP" "$WORK/server.log" || fail "the banner should show the MCP address"

status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(status -H 'Host: evil.example' "$BASE/health")" = "403" ] || fail "an unknown Host should get 403"
pass "refuses unknown host names"
[ "$(status -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' --data '{"name":"x"}' "$BASE/api/agents")" = "403" ] \
  || fail "a cross-site Origin should get 403"
pass "refuses cross-site requests"
[ "$(status -X POST -H 'Content-Type: application/json' --data '{}' "$BASE/mcp")" = "401" ] \
  || fail "/mcp without a token should get 401"
pass "requires a token on /mcp"
[ "$(status "$BASE/")" = "200" ] || fail "/ should serve the editor"
pass "serves the editor page"

mcp() {
  curl -s -D "$WORK/headers" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' ${SESSION:+-H "Mcp-Session-Id: $SESSION"} \
    ${SESSION:+-H "MCP-Protocol-Version: 2025-06-18"} --data "$1" "$BASE/mcp"
}

# The value of the last `"key":"..."` or `"key":number` in a reply. Tool
# results repeat their output as structured content after the text, so the
# last match is the unescaped one.
field() { sed -nE "s/.*\"$2\":\"?([^\",}]+)\"?.*/\1/p" <<<"$1"; }
call() {
  mcp '{"jsonrpc":"2.0","id":'"$1"',"method":"tools/call","params":{"name":"'"$2"'","arguments":'"$3"'}}'
}

SESSION=""
INIT="$(mcp '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"claude-code","version":"1.0.0"}}}')"
SESSION="$(grep -i '^mcp-session-id:' "$WORK/headers" | awk '{print $2}' | tr -d '\r')"
[ -n "$SESSION" ] || fail "initialize should return an Mcp-Session-Id"
grep -q '"protocolVersion":"2025-06-18"' <<<"$INIT" || fail "initialize should agree on 2025-06-18"
grep -q '"instructions":"' <<<"$INIT" || fail "initialize should return the server instructions"
pass "initialized an MCP session"

mcp '{"jsonrpc":"2.0","method":"notifications/initialized"}' >/dev/null
grep -q ' 202' "$WORK/headers" || fail "notifications should get 202"

TOOLS="$(mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')"
COUNT="$(grep -o '"inputSchema"' <<<"$TOOLS" | wc -l | tr -d ' ')"
[ "$COUNT" = "15" ] || fail "tools/list should list 15 tools, got $COUNT"
pass "lists 15 tools"

CREATED="$(call 3 project '{"action":"create","name":"Smoke"}')"
PROJECT="$(grep -o 'prj_[A-Za-z0-9]*' <<<"$CREATED" | awk 'NR == 1' || true)"
[ -n "$PROJECT" ] || fail "project create should return an ID: $CREATED"
[ -f "$WORK/projects/smoke.delight.json" ] || fail "project create should make smoke.delight.json"
pass "created project $PROJECT"

EARLY="$(call 4 canvas '{"projectId":"'"$PROJECT"'","ops":[{"op":"renameProject","name":"Early"}]}')"
grep -q 'agent_identity_required' <<<"$EARLY" || fail "a change before context should ask for the agent's identity"
pass "asks an agent to declare itself before changing anything"

CONTEXT="$(call 5 context '{"projectId":"'"$PROJECT"'","agent":{"model":"smoke-model","reasoningEffort":"low"}}')"
grep -q '"clientKind":"claudeCode"' <<<"$CONTEXT" || fail "context should name the client: $CONTEXT"
PAGE="$(grep -o 'pg_[A-Za-z0-9]*' <<<"$CONTEXT" | awk 'NR == 1' || true)"
DOCUMENT="$(field "$CONTEXT" documentRevision)"
[ -n "$PAGE" ] && [ -n "$DOCUMENT" ] || fail "context should return the page and document revision"
pass "declared the agent: claude-code, smoke-model, low"

CANVAS="$(call 6 canvas '{"projectId":"'"$PROJECT"'","operationId":"smoke-board","expect":{"generation":0,"document":'"$DOCUMENT"'},"ops":[{"op":"createArtboard","pageId":"'"$PAGE"'","name":"Home","x":0,"y":0,"width":1440,"height":900}]}')"
ARTBOARD="$(grep -o 'ab_[A-Za-z0-9]*' <<<"$CANVAS" | awk 'NR == 1' || true)"
[ -n "$ARTBOARD" ] || fail "canvas should create an artboard: $CANVAS"
pass "created artboard $ARTBOARD"

write_args() {
  printf '%s' '{"projectId":"'"$PROJECT"'","operationId":"'"$1"'","expect":{"generation":0,"artboards":{"'"$ARTBOARD"'":1}},"ops":[{"op":"insertNodes","parent":{"artboardId":"'"$ARTBOARD"'"},"position":{"kind":"end"},"nodes":[{"kind":"text","name":"Title","props":{"content":{"kind":"string","value":"Smoke text"}}}]}],"label":"Adding a title"}'
}
START=$(date +%s)
WROTE="$(call 7 write "$(write_args smoke-1)")"
grep -q '"isError":false' <<<"$WROTE" || fail "the write should succeed: $WROTE"
AGAIN="$(call 8 write "$(write_args smoke-1)")"
grep -q '"replayed":true' <<<"$AGAIN" || fail "repeating an operationId should replay the first result"
pass "wrote a node, and a repeat was replayed"

STALE="$(call 9 write "$(write_args smoke-2)")"
grep -q 'stale_revision' <<<"$STALE" || fail "a stale revision should be refused: $STALE"
pass "refuses a stale revision"

READ="$(call 10 read '{"projectId":"'"$PROJECT"'","artboardId":"'"$ARTBOARD"'","format":"nodes"}')"
grep -q 'Smoke text' <<<"$READ" || fail "read should return the new node"
grep -q '"lastEditedBy":"act_' <<<"$READ" || fail "the node should name the agent that wrote it"
pass "read it back, attributed to the agent"

RUNTIME="$(curl -s "$BASE/api/runtime")"
grep -q '"name":"claude-code"' <<<"$RUNTIME" || fail "the runtime should list the connected client"
grep -q "dlt_" <<<"$RUNTIME" && fail "the runtime page should hold no tokens"
METRICS="$(curl -s "$BASE/api/metrics")"
grep -q '"model":"smoke-model"' <<<"$METRICS" || fail "metrics should list the active agent's model"
pass "shows the connected agent without secrets"

RSS_KB="$(ps -o rss= -p "$PID" | tr -d ' ')"
echo "  info  resident memory $((RSS_KB / 1024)) MiB after $(( $(date +%s) - START )) s of work"

kill -TERM "$PID"
if ! wait "$PID"; then
  PID=""
  fail "the server should stop cleanly on SIGTERM"
fi
PID=""
pass "stopped cleanly"
grep -q 'Smoke text' "$WORK/projects/smoke.delight.json" || fail "shutting down should save the project"
pass "saved the project on shutdown"
echo "Smoke check passed."
