#!/usr/bin/env bash
# W3-02 load harness: runs the section 6 synthetic trace against a Delight
# server and writes perf-results/<date>-<profile>-<time>/summary.md.
#
#   perf/load/run.sh <profile> --warmup <min> --minutes <min> [--target <url>]
#
# Profiles live in perf/load/profiles: small-server and mac-mini-stretch.
# A run shorter than the profile's full length (10 + 480 min and 10 + 1440
# min) is a SHORT CHECK: its summary says so and is not a performance gate.
#
# small-server runs the W2-08 container image with --memory=1g --cpus=1
# (and --memory-swap=1g, so it cannot swap) when a container runtime
# answers; without one it runs the release binary, labelled "not
# resource-limited". mac-mini-stretch always runs the release binary.
# --target points the trace at a server that is already running instead:
# no restart, no process samples, and the integrity check reads it live.
#
# Options:
#   --warmup MIN       warmup minutes (default: the profile's full warmup)
#   --minutes MIN      measured minutes (default: the profile's full length)
#   --target URL       use a running server (http://host:port)
#   --token TOKEN      pairing token for --target (default: DELIGHT_TOKEN,
#                      or a new pairing when the target is on this computer)
#   --insecure-remote  allow a --target on another computer; the token and
#                      cookie then cross the network over plain HTTP
#   --port PORT        host port for the server this script starts (default 7430)
#   --image IMAGE      container image (default delight:test)
#   --no-container     run the release binary even if a container runtime answers
#   --no-image-build   use the image as it is instead of building it first
#   --out DIR          run folder (default perf-results/<date>-<profile>-<time>);
#                      it must be new or empty
#
# Exit status: 0 when every integrity check passed, 1 when one failed or
# the server stopped during the run (the summary says which), 2 for bad
# arguments, 3 when the harness itself failed.

set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DOCKER=${DOCKER:-docker}
QUIET_SECS=${QUIET_SECS:-30}

usage() { sed -n '2,31p' "$0" | sed 's/^# \{0,1\}//'; }
die() { printf '\nHARNESS ERROR: %s\n' "$*" >&2; exit 3; }
say() { printf '\n== %s\n' "$*"; }
now_ms() { perl -MTime::HiRes=time -e 'printf("%d\n", time()*1000)'; }

PROFILE_NAME=${1:-}
[[ -n "$PROFILE_NAME" && "$PROFILE_NAME" != -* ]] || { usage >&2; exit 2; }
shift
WARMUP=""
MINUTES=""
TARGET=""
TOKEN=${DELIGHT_TOKEN:-}
PORT=7430
IMAGE=delight:test
USE_CONTAINER=auto
BUILD_IMAGE=1
OUT=""
INSECURE_REMOTE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --warmup) WARMUP=${2:?--warmup needs minutes}; shift 2 ;;
    --minutes) MINUTES=${2:?--minutes needs minutes}; shift 2 ;;
    --target) TARGET=${2:?--target needs a URL}; shift 2 ;;
    --token) TOKEN=${2:?--token needs a value}; shift 2 ;;
    --port) PORT=${2:?--port needs a number}; shift 2 ;;
    --image) IMAGE=${2:?--image needs a name}; shift 2 ;;
    --no-container) USE_CONTAINER=no; shift ;;
    --no-image-build) BUILD_IMAGE=0; shift ;;
    --out) OUT=${2:?--out needs a folder}; shift 2 ;;
    --insecure-remote) INSECURE_REMOTE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option $1" >&2; usage >&2; exit 2 ;;
  esac
done

PROFILE="$ROOT/perf/load/profiles/$PROFILE_NAME.toml"
[[ -f "$PROFILE" ]] || { echo "No profile $PROFILE_NAME (looked for $PROFILE)." >&2; exit 2; }
command -v perl >/dev/null || die "perl is needed for millisecond timestamps"
command -v curl >/dev/null || die "curl is needed"

STAMP_DATE=$(date -u +%Y-%m-%d)
STAMP_TIME=$(date -u +%H%M%S)
RUN_DIR=${OUT:-"$ROOT/perf-results/$STAMP_DATE-$PROFILE_NAME-$STAMP_TIME"}
# A run folder holds one run: reports left by an earlier run would end up in
# this run's summary.
if [[ -d "$RUN_DIR" ]] && [[ -n "$(ls -A "$RUN_DIR")" ]]; then
  echo "$RUN_DIR already holds files; pick a new or empty --out folder." >&2
  exit 2
fi
mkdir -p "$RUN_DIR"
RUN_DIR=$(cd "$RUN_DIR" && pwd)
INFO="$RUN_DIR/run-info.txt"
: >"$INFO"
info() { printf '%s=%s\n' "$1" "$2" >>"$INFO"; }
info date "$STAMP_DATE $(date -u +%H:%M) UTC"
info profile "$PROFILE_NAME"
info run_dir "${RUN_DIR#"$ROOT"/}"
info git_sha "$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)$(git -C "$ROOT" diff --quiet 2>/dev/null || echo ' (with local changes)')"

# ---- This computer ---------------------------------------------------------
swap_used_bytes() {
  if [[ "$(uname)" == Darwin ]]; then
    sysctl -n vm.swapusage 2>/dev/null | awk '{
      for (i = 1; i <= NF; i++) if ($i == "used") { v = $(i + 2); break }
      unit = substr(v, length(v)); n = substr(v, 1, length(v) - 1) + 0
      if (unit == "G") n *= 1024; if (unit == "K") n /= 1024
      printf "%d\n", n * 1024 * 1024 }'
  elif [[ -r /proc/meminfo ]]; then
    awk '/^SwapTotal/ {t = $2} /^SwapFree/ {f = $2} END {printf "%d\n", (t - f) * 1024}' /proc/meminfo
  else
    echo unknown
  fi
}
if [[ "$(uname)" == Darwin ]]; then
  info chip "$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo unknown), $(sysctl -n hw.ncpu 2>/dev/null || echo '?') cores"
  info memory "$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 )) GiB"
  DISK_MEDIA=$(diskutil info / 2>/dev/null | awk -F': *' '/Solid State/ {ssd = $2} /Device \/ Media Name/ {name = $2} END {printf "%s%s", name, (ssd == "Yes" ? " (SSD)" : "")}')
  info disk "${DISK_MEDIA:-unknown}, $(df -h "$RUN_DIR" | awk 'NR == 2 {print $4 " free of " $2}')"
  info os "$(sw_vers -productName 2>/dev/null) $(sw_vers -productVersion 2>/dev/null) ($(uname -m))"
else
  info chip "$(awk -F': *' '/model name/ {print $2; exit}' /proc/cpuinfo 2>/dev/null || echo unknown), $(nproc 2>/dev/null || echo '?') cores"
  info memory "$(awk '/MemTotal/ {printf "%.1f GiB", $2 / 1048576}' /proc/meminfo 2>/dev/null || echo unknown)"
  info disk "$(df -h "$RUN_DIR" | awk 'NR == 2 {print $1 ", " $4 " free of " $2}')"
  info os "$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") ($(uname -m))"
fi

# ---- Build ---------------------------------------------------------------------
MODE=binary
if [[ -n "$TARGET" ]]; then
  MODE=target
elif [[ "$PROFILE_NAME" == small-server && "$USE_CONTAINER" == auto ]] \
  && command -v "$DOCKER" >/dev/null 2>&1 && "$DOCKER" info >/dev/null 2>&1; then
  MODE=container
fi

say "Build the trace (release)"
cargo build --release --quiet -p delight-agent-sim --manifest-path "$ROOT/Cargo.toml" || die "building delight-agent-sim failed"
SIM="$ROOT/target/release/delight-agent-sim"
if [[ "$MODE" == binary ]]; then
  say "Build the server (release)"
  cargo build --release --quiet -p delight-server --manifest-path "$ROOT/Cargo.toml" || die "building the server failed"
fi
if [[ "$MODE" == container && "$BUILD_IMAGE" == 1 ]]; then
  say "Build $IMAGE from this checkout (cached layers make repeat runs quick)"
  # packaging/Dockerfile uses BuildKit cache mounts, which the legacy
  # builder can't build, so the image is built only through buildx.
  "$DOCKER" buildx version >/dev/null 2>&1 \
    || die "building $IMAGE needs BuildKit, and '$DOCKER buildx' doesn't answer here. Build the image \
where BuildKit works and pass --no-image-build --image NAME, or set DOCKER to a docker command that has buildx."
  "$DOCKER" buildx build --load -q -f "$ROOT/packaging/Dockerfile" -t "$IMAGE" "$ROOT" >/dev/null \
    || die "building $IMAGE failed"
fi

# ---- The server ----------------------------------------------------------------
URL=${TARGET:-"http://127.0.0.1:$PORT"}
DATA="$RUN_DIR/data"
NAME="delight-load-$$"
SERVER_PID=""
COOKIE=""
SAMPLER_PID=""

cleanup() {
  [[ -n "$SAMPLER_PID" ]] && kill "$SAMPLER_PID" 2>/dev/null || true
  if [[ "$MODE" == container ]]; then
    "$DOCKER" logs "$NAME" >"$RUN_DIR/server.log" 2>&1 || true
    "$DOCKER" rm -f "$NAME" >/dev/null 2>&1 || true
  elif [[ -n "$SERVER_PID" ]]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

server_running() {
  if [[ "$MODE" == container ]]; then
    [[ "$("$DOCKER" inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" == true ]]
  else
    [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null
  fi
}

# Records in run-info.txt how the server this script started stopped.
record_server_stop() {
  local code=""
  info server_died "$1"
  if [[ "$MODE" == container ]]; then
    info oom_killed "$("$DOCKER" inspect -f '{{.State.OOMKilled}}' "$NAME" 2>/dev/null || echo unknown)"
    code=$("$DOCKER" inspect -f '{{.State.ExitCode}}' "$NAME" 2>/dev/null || true)
  else
    wait "$SERVER_PID" 2>/dev/null && code=0 || code=$?
    SERVER_PID=""
    # The release binary has no memory limit; the computer may still
    # have killed it, which shows only as exit code 137 (SIGKILL).
    info oom_killed unknown
  fi
  info server_exit_code "$code"
}

# Waits for /health and sets READY_MS to how long that took.
READY_MS=""
wait_healthy() {
  local started; started=$(now_ms)
  for _ in $(seq 1 600); do
    if curl -sf "$URL/health" >/dev/null 2>&1; then
      READY_MS=$(( $(now_ms) - started ))
      return 0
    fi
    if [[ "$MODE" == binary && -n "$SERVER_PID" ]] && ! kill -0 "$SERVER_PID" 2>/dev/null; then
      tail -n 40 "$RUN_DIR/server.log" >&2 || true
      die "the server exited while starting"
    fi
    sleep 0.1
  done
  die "no answer on $URL/health after 60 s"
}

start_server() {
  # A server already on the port would answer /health for us, so the run
  # would seed and measure a server this script didn't start.
  if curl -s -o /dev/null --max-time 2 "$URL/health" 2>/dev/null; then
    die "something already answers on $URL; stop it or pick another --port"
  fi
  if [[ "$MODE" == container ]]; then
    if [[ "$1" == first ]]; then
      mkdir -p "$DATA/projects" "$DATA/state"
      "$DOCKER" run -d --name "$NAME" --memory=1g --memory-swap=1g --cpus=1 \
        --user "$(id -u):$(id -g)" \
        -e DELIGHT_INSECURE_HTTP=1 \
        -p "127.0.0.1:$PORT:7410" \
        -v "$DATA:/data" \
        "$IMAGE" >/dev/null || die "the container didn't start"
    else
      "$DOCKER" start "$NAME" >/dev/null || die "the container didn't restart"
    fi
  else
    mkdir -p "$DATA/projects" "$DATA/state"
    "$ROOT/target/release/delight" serve --projects "$DATA/projects" --data-dir "$DATA/state" \
      --addr "127.0.0.1:$PORT" >>"$RUN_DIR/server.log" 2>&1 &
    SERVER_PID=$!
  fi
  wait_healthy
  if [[ "$MODE" == binary ]] && ! kill -0 "$SERVER_PID" 2>/dev/null; then
    tail -n 40 "$RUN_DIR/server.log" >&2 || true
    die "the server this script started exited; another process may own port $PORT"
  fi
}

stop_server() {
  if [[ "$MODE" == container ]]; then
    "$DOCKER" stop -t 30 "$NAME" >/dev/null || die "the container didn't stop"
  else
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    for _ in $(seq 1 300); do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 0.1; done
    kill -0 "$SERVER_PID" 2>/dev/null && { kill -KILL "$SERVER_PID"; die "the server didn't stop within 30 s"; }
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=""
  fi
}

# CPU seconds from `ps -o time=` ([dd-][hh:]mm:ss[.ss]).
ps_cpu_seconds() {
  ps -o time= -p "$1" 2>/dev/null | awk '{
    t = $1; d = 0
    if (index(t, "-")) { split(t, p, "-"); d = p[1]; t = p[2] }
    n = split(t, f, ":"); s = 0
    for (i = 1; i <= n; i++) s = s * 60 + f[i]
    printf "%.3f\n", s + d * 86400 }'
}

# One sample: "rss_bytes cpu_seconds", or nothing when the server is gone.
sample_once() {
  if [[ "$MODE" == container ]]; then
    "$DOCKER" exec "$NAME" sh -c 'cat /proc/1/stat; grep VmRSS /proc/1/status' 2>/dev/null | awk '
      NR == 1 { cpu = ($14 + $15) / 100 }
      /VmRSS/ { rss = $2 * 1024 }
      END { if (rss) printf "%d %.3f\n", rss, cpu }'
  else
    local rss cpu
    rss=$(ps -o rss= -p "$SERVER_PID" 2>/dev/null | tr -d ' ') || return 0
    cpu=$(ps_cpu_seconds "$SERVER_PID")
    [[ -n "$rss" ]] && echo "$(( rss * 1024 )) $cpu"
  fi
}

sampler() {
  local last_ms="" last_cpu=""
  while true; do
    local at line rss cpu pct
    at=$(now_ms)
    line=$(sample_once || true)
    if [[ -n "$line" ]]; then
      rss=${line% *}; cpu=${line#* }
      if [[ -n "$last_ms" ]]; then
        pct=$(awk -v c="$cpu" -v lc="$last_cpu" -v t="$at" -v lt="$last_ms" \
          'BEGIN { d = (t - lt) / 1000; printf "%.2f", (d > 0 ? (c - lc) / d * 100 : 0) }')
      else
        pct=0
      fi
      echo "$at,$rss,$pct" >>"$RUN_DIR/samples.csv"
      last_ms=$at; last_cpu=$cpu
    fi
    sleep 5
  done
}

ARGS=(--url "$URL")
case "$MODE" in
  container)
    info mode "W2-08 container image $IMAGE ($("$DOCKER" image inspect -f '{{.Id}}' "$IMAGE" 2>/dev/null | cut -c8-19))"
    info limits "--memory=1g --memory-swap=1g --cpus=1: 1 GiB, 1 vCPU, no swap"
    ;;
  binary)
    info mode "release binary on this computer"
    info limits "not resource-limited"
    ;;
  target)
    info mode "server already running at $URL, not started by this script"
    info limits "unknown: not started by this script"
    ;;
esac
info url "$URL"

if [[ "$MODE" != target ]]; then
  say "Start the server ($MODE)"
  start_server first
  if [[ "$MODE" == container ]]; then
    TOKEN=$("$DOCKER" exec "$NAME" delight pair --name "load harness" --json \
      | perl -MJSON::PP -e 'print decode_json(join("", <STDIN>))->{token}') || die "pairing inside the container failed"
    LINK=$("$DOCKER" exec "$NAME" delight signin-link | grep -o 'token=dls_[A-Za-z0-9_-]*' | head -n 1)
    [[ -n "$LINK" ]] || die "delight signin-link gave no link"
    COOKIE=$(curl -s -o /dev/null -D - -X POST --data-urlencode "token=${LINK#token=}" "$URL/auth/redeem" \
      | awk -F'[:;] *' 'tolower($1) == "set-cookie" && $2 ~ /^delight_session=./ {print $2; exit}' | tr -d '\r')
    [[ -n "$COOKIE" ]] || die "signing in to the container failed"
  else
    # This computer's own address needs no sign-in, and the trace pairs
    # itself. A token or cookie exported for another server would be
    # refused by this fresh one, so the trace must not pick them up.
    TOKEN=""
    COOKIE=""
    unset DELIGHT_TOKEN DELIGHT_COOKIE
  fi
  : >"$RUN_DIR/samples.csv"
  sampler &
  SAMPLER_PID=$!
  info swap_used_before "$(swap_used_bytes)"
fi
[[ -n "$TOKEN" ]] && ARGS+=(--token "$TOKEN")
[[ "$INSECURE_REMOTE" == 1 ]] && ARGS+=(--insecure-remote)
[[ -n "$COOKIE" ]] && ARGS+=(--cookie "$COOKIE")

LENGTH=()
[[ -n "$WARMUP" ]] && LENGTH+=(--warmup "$WARMUP")
[[ -n "$MINUTES" ]] && LENGTH+=(--minutes "$MINUTES")

say "Run the trace: $PROFILE_NAME ${WARMUP:+warmup $WARMUP min }${MINUTES:+for $MINUTES min}"
[[ -n "$WARMUP" ]] && info warmup_minutes "$WARMUP"
[[ -n "$MINUTES" ]] && info minutes "$MINUTES"
info trace_start_ms "$(now_ms)"
TRACE_STATUS=0
"$SIM" trace run --profile "$PROFILE" --out "$RUN_DIR" ${LENGTH[@]+"${LENGTH[@]}"} "${ARGS[@]}" \
  || TRACE_STATUS=$?
info trace_end_ms "$(now_ms)"
# A server that stopped under load is a result to report, not a harness
# failure: write the summary with what was measured and exit 1. The trace
# can still finish when the server stops (writes just fail), so the server
# is checked whatever the trace's own status.
if [[ "$MODE" != target ]] && ! server_running; then
  kill "$SAMPLER_PID" 2>/dev/null || true
  wait "$SAMPLER_PID" 2>/dev/null || true
  SAMPLER_PID=""
  info swap_used_after "$(swap_used_bytes)"
  # dataset.json is written once seeding has finished.
  WHEN="during the trace"
  [[ -f "$RUN_DIR/dataset.json" ]] || WHEN="during seeding"
  record_server_stop "$WHEN"
  if [[ -f "$RUN_DIR/dataset.json" ]]; then
    # Writes the server acknowledged before it stopped must still be in
    # the project files.
    say "The server stopped $WHEN; check the project files"
    "$SIM" trace verify --out "$RUN_DIR" --label after-stop --store "$DATA/projects" || true
  fi
  say "The server stopped $WHEN; summary of what was measured"
  "$SIM" trace summary --profile "$PROFILE" --out "$RUN_DIR" || die "writing the summary failed"
  cat "$RUN_DIR/summary.md"
  echo
  echo "Run folder: $RUN_DIR"
  exit 1
fi
[[ "$TRACE_STATUS" == 0 ]] || die "the trace failed (see above)"

INTEGRITY=0
verify() {
  local status=0
  "$SIM" trace verify --out "$RUN_DIR" "$@" || status=$?
  case "$status" in
    0) ;;
    1) INTEGRITY=1 ;;
    *) die "the integrity check couldn't run" ;;
  esac
}

if [[ "$MODE" == target ]]; then
  say "Integrity check against the running server"
  verify --label live "${ARGS[@]}"
else
  say "Quiet window: ${QUIET_SECS} s with no clients"
  info quiet_start_ms "$(now_ms)"
  sleep "$QUIET_SECS"
  info quiet_end_ms "$(now_ms)"
  kill "$SAMPLER_PID" 2>/dev/null || true
  wait "$SAMPLER_PID" 2>/dev/null || true
  SAMPLER_PID=""
  info swap_used_after "$(swap_used_bytes)"
  if [[ "$MODE" == container ]]; then
    info oom_killed "$("$DOCKER" inspect -f '{{.State.OOMKilled}}' "$NAME" 2>/dev/null || echo unknown)"
    # The container cannot swap: --memory-swap equals --memory.
    info swap_grew false
  else
    kill -0 "$SERVER_PID" 2>/dev/null && info oom_killed false || info oom_killed "server exited"
    BEFORE=$(grep '^swap_used_before=' "$INFO" | cut -d= -f2)
    AFTER=$(grep '^swap_used_after=' "$INFO" | cut -d= -f2)
    if [[ "$BEFORE" =~ ^[0-9]+$ && "$AFTER" =~ ^[0-9]+$ ]]; then
      # Host-wide: more than 64 MiB of new swap counts as swapping.
      info swap_grew "$([[ $(( AFTER - BEFORE )) -gt 67108864 ]] && echo true || echo false)"
    fi
  fi

  say "Stop the server and check the project files"
  stop_server
  verify --label after-run --store "$DATA/projects"

  say "Restart the server and check it again"
  start_server again
  info restart_ready_ms "$READY_MS"
  verify --label live-after-restart "${ARGS[@]}"
  stop_server
  verify --label after-restart --store "$DATA/projects"
fi

say "Summary"
"$SIM" trace summary --profile "$PROFILE" --out "$RUN_DIR" || die "writing the summary failed"
cat "$RUN_DIR/summary.md"
echo
echo "Run folder: $RUN_DIR"
exit "$INTEGRITY"
