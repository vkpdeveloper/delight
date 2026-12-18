#!/usr/bin/env bash
# Gives the agent under test one turn, as a Codex CLI session started from
# the T3 Code session: a fresh session for turn 1, the same session after.
#
#   eval/scripts/turn.sh <path> <n>           # the scripted prompt eval/prompts/<path>-<n>.txt
#   eval/scripts/turn.sh <path> say "<text>"  # anything else said to the agent: an intervention
#
# The agent runs in an empty folder with a read-only sandbox, so all it has
# is the prompt and Delight's MCP. Each turn's Codex events go to
# eval/.run/<path>/<turn>.jsonl and a line in turns.tsv records its kind,
# start time, duration and exit status. Set EVAL_NODE_LINK before the turn
# whose prompt names {{NODE_LINK}} (see eval/README.md).
set -euo pipefail

path=${1:-}
what=${2:-}
if [[ $path != existing && $path != empty ]] || [[ -z $what ]]; then
  echo "usage: eval/scripts/turn.sh existing|empty <n> | say \"<text>\"" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd)
run="$root/eval/.run/$path"
# shellcheck disable=SC1091
source "$run/env.sh"
model=${EVAL_MODEL:-gpt-6.3-astra}
effort=${EVAL_EFFORT:-high}

if [[ $what == say ]]; then
  prompt=${3:?say needs the text}
  kind=intervention
  name="say-$(date +%s)"
else
  file="$root/eval/prompts/$path-$what.txt"
  [[ -f $file ]] || { echo "No prompt $file" >&2; exit 2; }
  prompt=$(cat "$file")
  if [[ $prompt == *"{{NODE_LINK}}"* && -z ${EVAL_NODE_LINK:-} ]]; then
    echo "This turn names the selected payment action. Find it with" >&2
    echo "  bun eval/scripts/eval.ts buttons $path" >&2
    echo "and set EVAL_NODE_LINK to its link." >&2
    exit 2
  fi
  prompt=${prompt//\{\{LINK\}\}/$EVAL_LINK}
  prompt=${prompt//\{\{NODE_LINK\}\}/${EVAL_NODE_LINK:-}}
  kind=scripted
  name="turn-$what"
fi

options=(--json --skip-git-repo-check -m "$model"
  -c "model_reasoning_effort=\"$effort\"" -c 'approval_policy="never"'
  --sandbox read-only)

started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
t0=$(date +%s)
status=0
cd "$run/agent"
if [[ -f $run/session-id ]]; then
  codex exec "${options[@]}" resume "$(cat "$run/session-id")" "$prompt" \
    >"$run/$name.jsonl" 2>"$run/$name.stderr" || status=$?
else
  codex exec "${options[@]}" -C "$run/agent" "$prompt" \
    >"$run/$name.jsonl" 2>"$run/$name.stderr" || status=$?
  bun "$root/eval/scripts/eval.ts" session-id "$run/$name.jsonl" >"$run/session-id"
fi
seconds=$(($(date +%s) - t0))
printf '%s\t%s\t%s\t%s\t%s\n' "$name" "$kind" "$started" "$seconds" "$status" >>"$run/turns.tsv"

echo "$name: $kind, ${seconds} s, exit $status"
echo "---- the agent's last message ----"
bun "$root/eval/scripts/eval.ts" last-message "$run/$name.jsonl"
exit "$status"
