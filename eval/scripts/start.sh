#!/usr/bin/env bash
# Starts Delight for one evaluation path, on its own seeded project.
#
#   eval/scripts/start.sh existing   # Atom with Profile and Settings
#   eval/scripts/start.sh empty      # a new Atom.delight from the starter
#
# Run it from the repository root after block S (which builds the editor).
# Everything it makes lives in eval/.run/<path>/ (ignored by git): the
# projects folder, a data folder holding the agent's credential, the server
# log, and env.sh with DELIGHT_AGENT_TOKEN, EVAL_LINK and the rest. It never
# touches ~/Delight or the default data folder.
set -euo pipefail

path=${1:-}
if [[ $path != existing && $path != empty ]]; then
  echo "usage: eval/scripts/start.sh existing|empty" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
addr=${EVAL_ADDR:-127.0.0.1:7410}
base="http://$addr"

if curl -sf "$base/health" >/dev/null 2>&1; then
  echo "Something already answers at $base. Stop it (eval/scripts/stop.sh) or set EVAL_ADDR." >&2
  exit 1
fi

run="$root/eval/.run/$path"
rm -rf "$run"
mkdir -p "$run/projects" "$run/data" "$run/agent"

# The seed program is its own workspace; give it the main lockfile so it
# builds against the same dependency versions, and share the target folder.
cp -f Cargo.lock eval/seed/Cargo.lock
cargo build --release -q --manifest-path eval/seed/Cargo.toml --target-dir target
./target/release/delight-eval-seed "$path" "$run/projects" >"$run/seed.json"
cargo build --release -q -p delight-server

# One credential for the agent under test, kept in this run's data folder.
./target/release/delight pair --name "Codex eval" \
  --projects "$run/projects" --data-dir "$run/data" --json >"$run/pair.json"

# Real checks: Playwright's Chromium renders, the workspace's lint toolchain
# runs the shadcn rules.
chromium=${DELIGHT_CHROMIUM:-$(bun -e 'console.log(require("@playwright/test").chromium.executablePath())')}
toolchain=${DELIGHT_LINT_TOOLCHAIN:-$root/crates/lint/toolchain}

DELIGHT_CHROMIUM="$chromium" DELIGHT_LINT_TOOLCHAIN="$toolchain" \
  ./target/release/delight --projects "$run/projects" --data-dir "$run/data" \
  --addr "$addr" >"$run/server.log" 2>&1 &
echo $! >"$run/server.pid"

for _ in $(seq 1 60); do
  curl -sf "$base/health" >/dev/null 2>&1 && break
  sleep 0.5
done
if ! curl -sf "$base/health" >/dev/null 2>&1; then
  echo "The server didn't start; see $run/server.log" >&2
  exit 1
fi

bun eval/scripts/eval.ts prepare "$path" "$base"
echo
cat "$run/env.sh" | grep -v DELIGHT_AGENT_TOKEN
echo
echo "Next: source $run/env.sh, then add the MCP to Codex (eval/README.md) and run"
echo "  eval/scripts/turn.sh $path 1"
