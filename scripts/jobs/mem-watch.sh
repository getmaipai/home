#!/usr/bin/env bash
# Intent: OPS-10 run one heavy command only while this Mac has memory to spare, and stop that command (never anything else) when memory runs out.
# Usage: bash scripts/jobs/mem-watch.sh -- <command...>
#   Start: refuses with exit 75 and one plain sentence when free memory is under MAIPAI_MEMWATCH_MIN_FREE_GB (default 8) or the
#          kernel's memory pressure is not normal. The pressure check is the one dev.sh, job.sh and check.sh already use
#          (scripts/lib/hostmem.sh, hostmem_gate), so there is one definition.
#   Run:   the command runs as its own process group. Every MAIPAI_MEMWATCH_INTERVAL_S (default 10) the watcher reads memory pressure
#          and the group's resident memory. At critical pressure (level 4), or when the group holds more than MAIPAI_MEMWATCH_MAX_GB
#          (default 12), it stops that group (TERM, then KILL after 5 s) and exits 76 with one sentence.
#   Else:  exits with the command's own exit code.
# Also refuses (exit 75) when the load average is over MAIPAI_MEMWATCH_MAX_LOAD (default: the CPU count) or another session holds
#   the dev checkout lease (lease.sh status; skipped when this command already runs inside a lease). While running, free memory under
#   MAIPAI_MEMWATCH_HARD_FLOOR_GB (default 2) stops the command too. Every refusal and stop is logged to MAIPAI_MEMWATCH_LOG
#   (default data-scratch/runs/mem-watch.log). More seams: MAIPAI_MEMWATCH_LOAD, MAIPAI_MEMWATCH_LEASE_STATUS, MAIPAI_MEMWATCH_FREE_FILE.
# It signals only the process group it started, by group id. It never matches processes by name or pattern.
# MAIPAI_MEMORY_GATE=off skips both start checks (the owner's override, same as hostmem.sh).
# Free memory means free + inactive + speculative pages (macOS vm_stat) or MemAvailable (Linux). An unreadable value never blocks.
# Test seams: MAIPAI_MEMWATCH_FREE_GB (fake free memory), MAIPAI_HOSTMEM_PRESSURE (fake pressure at start),
#   MAIPAI_MEMWATCH_PRESSURE_FILE (a file whose first line is the pressure level, read at every sample), MAIPAI_HOST_GUARD_STATE_DIR.
# Placement: repo dev tooling. Upstream: none.
set -u

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=../lib/hostmem.sh
source "$here/../lib/hostmem.sh"

if [[ "${1:-}" != "--" || $# -lt 2 ]]; then
  echo "mem-watch: put the command after --. Example: bash scripts/jobs/mem-watch.sh -- bun test" >&2
  exit 2
fi
shift

min_free="${MAIPAI_MEMWATCH_MIN_FREE_GB:-8}"
max_gb="${MAIPAI_MEMWATCH_MAX_GB:-12}"
interval="${MAIPAI_MEMWATCH_INTERVAL_S:-10}"

hard_floor="${MAIPAI_MEMWATCH_HARD_FLOOR_GB:-2}"
repo_root="$(cd "$here/../.." && pwd -P)"
log_file="${MAIPAI_MEMWATCH_LOG:-$repo_root/data-scratch/runs/mem-watch.log}"

# One line per refusal or stop, with the time and the command's first word, so a later session can see why a run did not finish.
log_event() {
  mkdir -p "$(dirname "$log_file")" 2>/dev/null || return 0
  printf '%s %s [%s]\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "${2:-}" >> "$log_file" 2>/dev/null || true
}

load_now() {
  if [[ -n "${MAIPAI_MEMWATCH_LOAD:-}" ]]; then echo "$MAIPAI_MEMWATCH_LOAD"; return; fi
  uptime 2>/dev/null | sed -n 's/.*load averages*: *\([0-9.]*\).*/\1/p'
}
cpu_count() { /usr/sbin/sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 8; }

# The dev checkout lease: the first "held" line of `lease.sh status`, or the test seam text. Empty means nobody holds it.
lease_holder() {
  [[ -n "${MAIPAI_CHECKOUT_ID:-}" ]] && return 0   # this command already runs inside a lease: it is the holder
  local text
  if [[ -n "${MAIPAI_MEMWATCH_LEASE_STATUS+x}" ]]; then text="$MAIPAI_MEMWATCH_LEASE_STATUS"
  else text="$(bash "$here/lease.sh" status 2>/dev/null)"; fi
  printf '%s\n' "$text" | sed -n 's/^held  *[^ ]*  *[^ ]*  *\([^ ]*\).*/\1/p' | head -n 1
}

free_gb() {
  if [[ -n "${MAIPAI_MEMWATCH_FREE_FILE:-}" && -f "$MAIPAI_MEMWATCH_FREE_FILE" ]]; then head -n 1 "$MAIPAI_MEMWATCH_FREE_FILE"; return; fi
  if [[ -n "${MAIPAI_MEMWATCH_FREE_GB:-}" ]]; then echo "$MAIPAI_MEMWATCH_FREE_GB"; return; fi
  if [[ "$(uname)" == Darwin ]]; then
    /usr/bin/vm_stat 2>/dev/null | awk '
      /page size of/ { gsub(/[^0-9]/, "", $8); size = $8 }
      /^Pages free/ { gsub(/\./, "", $3); n += $3 }
      /^Pages inactive/ { gsub(/\./, "", $3); n += $3 }
      /^Pages speculative/ { gsub(/\./, "", $3); n += $3 }
      END { if (size > 0) printf "%.2f", n * size / 1073741824 }'
  elif [[ -r /proc/meminfo ]]; then
    awk '/^MemAvailable:/ { printf "%.2f", $2 / 1048576 }' /proc/meminfo
  fi
}

# Memory pressure level: 1 normal, 2 warning, 4 critical. A sample reads the seam file first, then the shared reader.
pressure_now() {
  if [[ -n "${MAIPAI_MEMWATCH_PRESSURE_FILE:-}" && -f "$MAIPAI_MEMWATCH_PRESSURE_FILE" ]]; then
    local v; v="$(head -n 1 "$MAIPAI_MEMWATCH_PRESSURE_FILE" 2>/dev/null)"
    [[ "$v" =~ ^[0-9]+$ ]] && { echo "$v"; return; }
  fi
  hostmem_pressure
}

# Resident memory of one process group in GB (sum over the group's members).
group_gb() {
  /bin/ps -axo pgid=,rss= 2>/dev/null | awk -v g="$1" '$1 == g { kb += $2 } END { printf "%.3f", kb / 1048576 }'
}

num_lt() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a + 0 < b + 0) }'; }
num_gt() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a + 0 > b + 0) }'; }

# Start checks.
if [[ "${MAIPAI_MEMORY_GATE:-on}" != off ]]; then
  hostmem_gate "mem-watch" || { log_event "refused: memory pressure" "$1"; exit 75; }
  free="$(free_gb)"
  if [[ -n "$free" ]] && num_lt "$free" "$min_free"; then
    echo "mem-watch refused to start: only $free GB of memory is free and this command needs at least $min_free GB. Close other work or wait, then run it again." >&2
    log_event "refused: $free GB free, need $min_free" "$1"
    exit 75
  fi
  max_load="${MAIPAI_MEMWATCH_MAX_LOAD:-$(cpu_count)}"
  load="$(load_now)"
  if [[ -n "$load" ]] && num_gt "$load" "$max_load"; then
    echo "mem-watch refused to start: the machine load is $load, over the limit of $max_load. Wait a few minutes for it to settle, then run it again." >&2
    log_event "refused: load $load over $max_load" "$1"
    exit 75
  fi
  holder="$(lease_holder)"
  if [[ -n "$holder" ]]; then
    echo "mem-watch refused to start: a job from session $holder holds the dev checkout lease. Wait for it to finish (bash scripts/jobs/lease.sh status shows it), then run this again." >&2
    log_event "refused: lease held by $holder" "$1"
    exit 75
  fi
fi

# Own process group: job control makes the background command a group leader, so its group id is its pid.
set -m
"$@" &
child=$!
set +m

stop_group() {
  kill -TERM -- "-$child" 2>/dev/null || return 0
  local i
  for ((i = 0; i < 50; i++)); do
    kill -0 "$child" 2>/dev/null || break
    sleep 0.1
  done
  kill -KILL -- "-$child" 2>/dev/null || true
}
on_signal() { stop_group; wait "$child" 2>/dev/null; exit 143; }
trap on_signal INT TERM

reason=""
elapsed=0
while kill -0 "$child" 2>/dev/null; do
  sleep 1
  elapsed=$((elapsed + 1))
  (( elapsed >= interval )) || continue
  elapsed=0
  kill -0 "$child" 2>/dev/null || break
  level="$(pressure_now)"
  if (( level >= 4 )); then
    reason="memory pressure reached critical"
  else
    used="$(group_gb "$child")"
    if num_gt "$used" "$max_gb"; then reason="it grew to $used GB, over the $max_gb GB limit"; fi
    nowfree="$(free_gb)"
    if [[ -z "$reason" && -n "$nowfree" ]] && num_lt "$nowfree" "$hard_floor"; then reason="free memory fell to $nowfree GB, under the $hard_floor GB floor"; fi
  fi
  if [[ -n "$reason" ]]; then
    stop_group
    wait "$child" 2>/dev/null
    log_event "stopped pid $child: $reason" "$1"
    echo "mem-watch stopped the command because $reason. Only that command was stopped. Nothing it did counts as a pass; run it again when memory is free." >&2
    exit 76
  fi
done

wait "$child"
exit $?
