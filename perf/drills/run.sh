#!/usr/bin/env bash
# Failure drills for the release server.
#
#   perf/drills/run.sh all                  every drill, a few minutes
#   perf/drills/run.sh crash|disk|viewer|start
#
# Options after the drill name:
#   --skip-build          use the binaries already in target/release
#   --out DIR             where to write the results (default perf-results/<date>-drills-<time>)
#   --port N              first port to use (default 7450; each drill takes the next one)
#   --stall-seconds N     how long the viewer stays frozen (default 25)
#
# Writes summary.md and results.json to the results folder and exits 0 only
# when every drill passed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

usage() {
  sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 2
}

WHICH="${1:-}"
case "$WHICH" in
  all | crash | disk | viewer | start) shift ;;
  -h | --help | "") usage ;;
  *)
    echo "unknown drill: $WHICH" >&2
    usage
    ;;
esac

BUILD=1
ARGS=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --skip-build) BUILD=0 ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done

for tool in bun cargo; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "$tool is not on PATH" >&2
    exit 3
  fi
done

if [ "$BUILD" = 1 ]; then
  echo "Building the release server and the seed tool..."
  (cd "$ROOT" && cargo build --release -p delight-server)
  (cd "$ROOT" && cargo build --release -p delight-runtime --example seed_atom)
fi

exec bun "$ROOT/perf/drills/drills.ts" "$WHICH" --root "$ROOT" ${ARGS[@]+"${ARGS[@]}"}
