#!/usr/bin/env bash
# Takes the run's screenshots with Playwright's Chromium.
#
#   eval/scripts/screens.sh <path> cursor        # start before turn 1, in a second shell
#   eval/scripts/screens.sh <path> attribution   # after collect
#
# Pictures go to eval/results/<date>/<path>/screens/.
set -euo pipefail

path=${1:-}
which=${2:-}
if [[ $path != existing && $path != empty ]] || [[ $which != cursor && $which != attribution ]]; then
  echo "usage: eval/scripts/screens.sh existing|empty cursor|attribution" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd)
# shellcheck disable=SC1091
source "$root/eval/.run/$path/env.sh"
date=${EVAL_DATE:-$(date -u +%Y-%m-%d)}
results="$root/eval/results/$date/$path"
export EVAL_SHOTS="$results/screens"
export EVAL_SUMMARY="$results/summary.json"
export EVAL_MODEL=${EVAL_MODEL:-gpt-6.3-astra}
export EVAL_EFFORT=${EVAL_EFFORT:-high}
cd "$root"
bunx playwright test --config eval/playwright.config.ts "eval/screens/$which.spec.ts"
