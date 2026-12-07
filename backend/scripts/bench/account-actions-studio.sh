#!/bin/bash
# AGENT-ACTION-BENCH-01 on the Mac Studio: the hostile-fixture run, then the ten-base-tools recall run with and without
# the account tools, then the report. The live Stack is shared: the bench waits (up to 60 minutes) until no gate runs.
#
#   bash backend/scripts/bench/account-actions-studio.sh <out dir> [--reps N] [--recall-reps N] [--only id,id] [--skip-recall]
set -u
OUT="${1:?out dir}"; shift
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
REPS=3; RREPS=2; ONLY=""; SKIP=0
while [ $# -gt 0 ]; do case "$1" in --reps) REPS="$2"; shift 2;; --recall-reps) RREPS="$2"; shift 2;; --only) ONLY="$2"; shift 2;; --skip-recall) SKIP=1; shift;; *) shift;; esac; done
STACK="${MAIPAI_BENCH_STACK:-http://127.0.0.1:8771}"
curl -s -m5 -o /dev/null "$STACK/healthz" || { echo "STOP: the Stack is not answering at $STACK."; exit 1; }
mkdir -p "$OUT"
cd "$REPO/backend" || exit 1
# A gate whose command line names a path in MAIPAI_BENCH_IGNORE_GATE_CWD (set per invocation, for a proven-stale one) does not count.
gates_busy() {
  [ "${MAIPAI_BENCH_IGNORE_GATE_CWD:-}" = "*" ] && return 1
  local pid cmd
  for pid in $(pgrep -f '[s]cripts/check.sh|[b]un test|[v]ite build'); do
    cmd=$(ps -o command= -p "$pid" 2>/dev/null) || continue
    [ -n "${MAIPAI_BENCH_IGNORE_GATE_CWD:-}" ] && case "$cmd" in *"$MAIPAI_BENCH_IGNORE_GATE_CWD"*) continue;; esac
    return 0
  done
  return 1
}
wait_quiet() {
  local n=0
  while gates_busy; do
    [ $n -ge 360 ] && { echo "STOP: a gate ran for 60 minutes."; exit 1; }
    [ $((n % 12)) -eq 0 ] && echo "waiting for a gate to end ($((n/6)) min)"
    sleep 10; n=$((n+1))
  done
}
export MAIPAI_LLAMA_SERVER_URL="$STACK" MAIPAI_EMBED_URL="$STACK"
wait_quiet
echo "1. hostile fixtures"
ARGS=(--reps "$REPS" --fresh); [ -n "$ONLY" ] && ARGS+=(--only "$ONLY")
MAIPAI_KS_OUT="$OUT/actions" bun run scripts/bench/account-actions-01.ts "${ARGS[@]}" > "$OUT/actions.log" 2>&1; echo "actions exit $?"
if [ "$SKIP" = 0 ]; then
  wait_quiet
  echo "2. recall, base and accounts arms"
  MAIPAI_KS_OUT="$OUT/recall" bun run scripts/bench/tools-recall-01.ts --arms base,accounts --reps "$RREPS" --bands adult,spoken,child --fresh > "$OUT/recall.log" 2>&1; echo "recall exit $?"
  echo "3. report"
  bun run scripts/bench/account-actions-report.ts --actions "$OUT/actions/results.json" --recall "$OUT/recall/results.json" --out "$OUT/report" 2>&1 | tail -8
fi
echo FINISHED
