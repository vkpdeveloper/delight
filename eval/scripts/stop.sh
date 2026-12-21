#!/usr/bin/env bash
# Stops the server eval/scripts/start.sh started for a path and revokes the
# token it paired for the agent under test.
#
#   eval/scripts/stop.sh existing|empty
set -euo pipefail

path=${1:-}
if [[ $path != existing && $path != empty ]]; then
  echo "usage: eval/scripts/stop.sh existing|empty" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd)
run="$root/eval/.run/$path"
if [[ -f $run/server.pid ]]; then
  pid=$(cat "$run/server.pid")
  if kill "$pid" 2>/dev/null; then
    for _ in $(seq 1 20); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.25
    done
    echo "Stopped the $path server ($pid)."
  fi
  rm -f "$run/server.pid"
fi
if [[ -f $run/pair.json ]]; then
  id=$(bun -e "console.log(JSON.parse(require('fs').readFileSync('$run/pair.json','utf8')).agent.id)")
  "$root/target/release/delight" agents revoke "$id" --data-dir "$run/data" >/dev/null 2>&1 || true
  echo "Revoked the evaluation agent's token ($id)."
fi
