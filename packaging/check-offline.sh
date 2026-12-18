#!/usr/bin/env bash
# W2-08 acceptance: copy a project file to a fresh folder, start the release
# binary with an empty environment (no PATH, so no Node or Bun) on loopback
# only, edit the project through MCP, restart, and edit it again.
#
#   cargo build --release -p delight-server
#   packaging/check-offline.sh
#
# Options come from the environment:
#   DELIGHT_BIN   the binary to test (default target/release/delight)
#   PORT          the loopback port (default 7411, so it doesn't clash with RUN)
#   KEEP=1        keep the temporary folder for a look afterwards
#
# Exits non-zero on the first failed check and prints the server log.

set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BIN=${DELIGHT_BIN:-$ROOT/target/release/delight}
PORT=${PORT:-7411}
URL="http://127.0.0.1:$PORT"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/delight-offline.XXXXXX")
SERVER_PID=""

say() { printf '\n== %s\n' "$*"; }
fail() {
  printf '\nFAILED: %s\n' "$*" >&2
  if [[ -f "$WORK/server.log" ]]; then
    printf '\n-- server log --\n' >&2
    tail -n 60 "$WORK/server.log" >&2 || true
  fi
  exit 1
}

cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  if [[ "${KEEP:-0}" != 1 ]]; then rm -rf "$WORK"; else echo "Kept $WORK"; fi
}
trap cleanup EXIT

json_field() { # json_field FILE EXPR  (EXPR is Python on `d`)
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$1" "$2"
}

[[ -x "$BIN" ]] || fail "$BIN is missing. Run: cargo build --release -p delight-server"

say "Build the scripted agent"
cargo build --quiet --release -p delight-agent-sim --manifest-path "$ROOT/Cargo.toml"
SIM="$ROOT/target/release/delight-agent-sim"

say "Seed a project, then copy only its file to a fresh folder"
cargo run --quiet -p delight-runtime --example seed_atom --manifest-path "$ROOT/Cargo.toml" -- "$WORK/seed" >/dev/null
mkdir -p "$WORK/fresh"
shopt -s nullglob
files=("$WORK"/seed/*.delight)
[[ ${#files[@]} -eq 1 ]] || fail "expected one seeded .delight file, found ${#files[@]}"
cp "${files[0]}" "$WORK/fresh/"
FILE=$(basename "${files[0]}")
echo "Copied $FILE to $WORK/fresh"

say "Check that the empty environment has no Node or Bun"
# PATH is set empty on purpose: with no PATH at all, a shell falls back to a
# default search path and could find a Node that the binary never uses.
if env -i HOME="$HOME" PATH= /bin/sh -c 'command -v node || command -v bun || command -v npm' >/dev/null 2>&1; then
  fail "node or bun is still reachable with an empty environment"
fi
echo "No node, npm or bun reachable."

start_server() {
  env -i HOME="$HOME" PATH= "$BIN" serve \
    --projects "$WORK/fresh" --data-dir "$WORK/state" --addr "127.0.0.1:$PORT" \
    >>"$WORK/server.log" 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 100); do
    if curl -sf "$URL/health" >/dev/null 2>&1; then return 0; fi
    kill -0 "$SERVER_PID" 2>/dev/null || fail "the server exited while starting"
    sleep 0.1
  done
  fail "no answer on $URL/health after 10 s"
}

stop_server() {
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  SERVER_PID=""
}

nodes_now() {
  env -i HOME="$HOME" PATH= "$BIN" projects --projects "$WORK/fresh" --json >"$WORK/projects.json"
  json_field "$WORK/projects.json" "[f.get('nodes', -1) for f in d if f['fileName'] == '$FILE'][0]"
}

BEFORE=$(nodes_now)
echo "Nodes before: $BEFORE"

say "Start the binary (env -i, loopback only)"
start_server
echo "Listening on $URL (pid $SERVER_PID)"
grep -E "Rendering|Memory|Editor" "$WORK/server.log" || true

say "The start screen lists the copied file"
curl -sf "$URL/api/start" -o "$WORK/start.json" || fail "GET /api/start failed"
STATUS=$(json_field "$WORK/start.json" "[f['status'] for f in d['files'] if f['fileName'] == '$FILE'][0]")
[[ "$STATUS" == ready ]] || fail "the start screen shows $FILE as $STATUS"
echo "$FILE: $STATUS"

say "Reopen and edit through MCP"
"$SIM" "$ROOT/packaging/offline-edit.toml" --url "$URL" --json >"$WORK/first.json" \
  || fail "the first edit failed"
FIRST=$(json_field "$WORK/first.json" "d.get('committed', d)")
echo "Committed writes: $FIRST"
RSS_KIB=$(ps -o rss= -p "$SERVER_PID" | tr -d ' ')
echo "Resident memory after the edit: $(( RSS_KIB / 1024 )) MiB"

say "Restart and check the edit is still there"
stop_server
AFTER_FIRST=$(nodes_now)
echo "Nodes after the first edit: $AFTER_FIRST"
[[ "$AFTER_FIRST" -gt "$BEFORE" ]] || fail "the node count didn't grow ($BEFORE -> $AFTER_FIRST)"
start_server

say "Edit again after the restart"
"$SIM" "$ROOT/packaging/offline-edit.toml" --url "$URL" --json >"$WORK/second.json" \
  || fail "the edit after restart failed"
stop_server
AFTER_SECOND=$(nodes_now)
echo "Nodes after the second edit: $AFTER_SECOND"
[[ "$AFTER_SECOND" -gt "$AFTER_FIRST" ]] || fail "the node count didn't grow after restart ($AFTER_FIRST -> $AFTER_SECOND)"

say "Passed"
echo "Copied project reopened and edited with no PATH, before and after a restart."
echo "Nodes: $BEFORE -> $AFTER_FIRST -> $AFTER_SECOND. Resident memory: $(( RSS_KIB / 1024 )) MiB."
