#!/usr/bin/env bash
# Wait for a process or a done-file, with a timeout. Never wait on a pgrep pattern: a waiter's own
# command line contains the pattern, so it matches itself and waits forever (register entry 34).
# Usage: bash scripts/wait-for.sh --pid N | --file PATH [--timeout SECONDS] [--poll SECONDS]
#   --pid N     returns when process N has exited (a pid that is already gone returns 0 at once)
#   --file P    returns when file P exists (a results or done marker the job writes last)
# Exit: 0 done, 124 timeout (look at the job, do not wait again), 2 bad usage.
set -u
PID=""; FILE=""; TMO=3600; POLL=15
while [ $# -gt 0 ]; do
  case "$1" in
    --pid) PID="$2"; shift 2;; --file) FILE="$2"; shift 2;;
    --timeout) TMO="$2"; shift 2;; --poll) POLL="$2"; shift 2;;
    *) echo "wait-for: unknown option $1" >&2; exit 2;;
  esac
done
{ [ -n "$PID" ] || [ -n "$FILE" ]; } || { echo "wait-for: give --pid N or --file PATH" >&2; exit 2; }
END=$(( $(date +%s) + TMO ))
while :; do
  [ -n "$PID" ] && ! kill -0 "$PID" 2>/dev/null && exit 0
  [ -n "$FILE" ] && [ -e "$FILE" ] && exit 0
  [ "$(date +%s)" -ge "$END" ] && { echo "wait-for: timed out after ${TMO}s; check the job, it may never have started" >&2; exit 124; }
  /bin/sleep "$POLL"
done
