#!/usr/bin/env bash
# W2-08 acceptance: the container image starts with --memory=1g --cpus=1,
# answers its health check, opens and edits a project kept in its /data
# volume, and still has the edit after the container restarts.
#
#   docker build -f packaging/Dockerfile -t delight:test .
#   packaging/container-smoke.sh
#
# Options come from the environment:
#   IMAGE    the image to run (default delight:test)
#   PORT     the host port, bound to 127.0.0.1 only (default 7412)
#   DOCKER   the container command (default docker; podman works too)
#   WORK_ROOT  where the data folder mounted into the container is made
#              (default target/ in this repository; the container engine must
#              share it, which Colima and Docker Desktop do for your home
#              folder but not for macOS's TMPDIR)
#   KEEP=1   keep the container and its folder afterwards

set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${IMAGE:-delight:test}
PORT=${PORT:-7412}
DOCKER=${DOCKER:-docker}
URL="http://127.0.0.1:$PORT"
NAME="delight-smoke-$$"
WORK_ROOT=${WORK_ROOT:-$ROOT/target}
mkdir -p "$WORK_ROOT"
WORK=$(mktemp -d "$WORK_ROOT/delight-container.XXXXXX")

say() { printf '\n== %s\n' "$*"; }
fail() {
  printf '\nFAILED: %s\n' "$*" >&2
  "$DOCKER" logs --tail 60 "$NAME" >&2 2>/dev/null || true
  exit 1
}
cleanup() {
  if [[ "${KEEP:-0}" != 1 ]]; then
    "$DOCKER" rm -f "$NAME" >/dev/null 2>&1 || true
    rm -rf "$WORK"
  else
    echo "Kept container $NAME and $WORK"
  fi
}
trap cleanup EXIT

command -v "$DOCKER" >/dev/null || { echo "No container runtime ($DOCKER) is installed; skipping."; exit 2; }
"$DOCKER" image inspect "$IMAGE" >/dev/null 2>&1 \
  || fail "image $IMAGE is missing. Run: docker build -f packaging/Dockerfile -t $IMAGE ."

json_field() {
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$1" "$2"
}

say "Build the scripted agent and seed a project into the data folder"
cargo build --quiet --release -p delight-agent-sim --manifest-path "$ROOT/Cargo.toml"
SIM="$ROOT/target/release/delight-agent-sim"
mkdir -p "$WORK/data/projects" "$WORK/data/state"
cargo run --quiet -p delight-runtime --example seed_atom --manifest-path "$ROOT/Cargo.toml" -- "$WORK/data/projects" >/dev/null

wait_healthy() {
  for _ in $(seq 1 150); do
    if curl -sf "$URL/health" >/dev/null 2>&1; then return 0; fi
    sleep 0.2
  done
  fail "no answer on $URL/health after 30 s"
}

nodes_now() {
  "$DOCKER" exec "$NAME" delight projects --json >"$WORK/projects.json"
  json_field "$WORK/projects.json" "sum(f.get('nodes', 0) for f in d)"
}

say "Start $IMAGE with --memory=1g --cpus=1"
# The port is published on loopback only, so plain HTTP is accepted on
# purpose here (DELIGHT_INSECURE_HTTP=1). A real deployment sets
# DELIGHT_PUBLIC_URL to its https:// address instead.
"$DOCKER" run -d --name "$NAME" --memory=1g --cpus=1 \
  --user "$(id -u):$(id -g)" \
  -e DELIGHT_INSECURE_HTTP=1 \
  -p "127.0.0.1:$PORT:7410" \
  -v "$WORK/data:/data" \
  "$IMAGE" >/dev/null
wait_healthy
"$DOCKER" exec "$NAME" delight health >/dev/null || fail "delight health failed inside the container"
"$DOCKER" exec "$NAME" sh -c 'command -v node || command -v bun' >/dev/null 2>&1 \
  && fail "the image contains node or bun"
echo "Healthy, and the image has no node or bun."

say "Pair an agent inside the container"
"$DOCKER" exec "$NAME" delight pair --name "container smoke" --json >"$WORK/pair.json" \
  || fail "delight pair failed"
TOKEN=$(json_field "$WORK/pair.json" "d['token']")

BEFORE=$(nodes_now)
say "Edit the project through MCP"
DELIGHT_TOKEN="$TOKEN" "$SIM" "$ROOT/packaging/offline-edit.toml" --url "$URL" --json >"$WORK/first.json" \
  || fail "the edit failed"
AFTER=$(nodes_now)
echo "Nodes: $BEFORE -> $AFTER"
[[ "$AFTER" -gt "$BEFORE" ]] || fail "the node count didn't grow"

MEM=$("$DOCKER" stats --no-stream --format '{{.MemUsage}}' "$NAME" || echo unknown)
echo "Container memory after the edit: $MEM"

say "Restart the container and edit again"
"$DOCKER" restart "$NAME" >/dev/null
wait_healthy
DELIGHT_TOKEN="$TOKEN" "$SIM" "$ROOT/packaging/offline-edit.toml" --url "$URL" --json >"$WORK/second.json" \
  || fail "the edit after restart failed"
FINAL=$(nodes_now)
echo "Nodes: $AFTER -> $FINAL"
[[ "$FINAL" -gt "$AFTER" ]] || fail "the node count didn't grow after the restart"

say "Passed"
echo "Image $IMAGE ran with --memory=1g --cpus=1, kept its project across a restart. Memory: $MEM."
