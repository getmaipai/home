#!/bin/bash
# Spoken replay on a PRIVATE dev hub: a person's voice over TV talk, said to the hub as a robot would send it. Bench lane only,
# never the gate (docs/VERIFICATION.md). One PASS or FAIL line per scenario; the exit code is the verdict.
#   bash scripts/robot-spoken-replay.sh [--only N]
# Starts `dev.sh start --own`, pairs a robot on it, runs backend/scripts/bench/robot-spoken-replay.ts, and stops the hub.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root" || exit 1
command -v say >/dev/null || { echo "The spoken replay needs the macOS say command. Run it on a Mac." >&2; exit 2; }
if [ -f scripts/lib/hostmem.sh ]; then . scripts/lib/hostmem.sh; hostmem_gate "The spoken replay" || exit 75; fi
cleanup() { bash scripts/dev.sh stop --own >/dev/null 2>&1 || true; }
trap cleanup EXIT
out="$(MAIPAI_DEV_IDLE_MINUTES=60 perl -e 'alarm 300; exec @ARGV' bash scripts/dev.sh start --own 2>&1)" || { echo "$out" >&2; echo "The private hub did not start. Read the log it names, fix that, then run again." >&2; exit 1; }
api="$(printf '%s\n' "$out" | sed -n 's/^API: //p' | head -n 1)"
case "$api" in *:3000|*:8787|*:9780|*:8780|*:8770) echo "Refusing a live or shared port ($api)." >&2; exit 2 ;; esac
if printf '%s\n' "$out" | grep -qi "stack not answering"; then echo "The Stack did not answer, so speech-to-text would not be real. Start the Stack, then run again." >&2; exit 1; fi
state="$root/data/dev"
# The replay speaks to the API only. The web front end is the largest process of a dev hub (about 1.6 GB) and got the first run
# stopped for memory pressure, so it is stopped here; the hub keeps running.
if [ -f "$state/vite.pid" ]; then vite="$(tr -cd '0-9' < "$state/vite.pid")"; [ -n "$vite" ] && { pkill -TERM -P "$vite" 2>/dev/null; kill "$vite" 2>/dev/null; } || true; fi
cookie="$(bun -e 'const r = JSON.parse(await Bun.file(process.argv[1]).text()); console.log(r.cookie ?? "")' "$state/seed.json" 2>/dev/null || true)"
[[ -n "$api" && -n "$cookie" ]] || { echo "Could not read the private hub address or sign-in from dev.sh. Run bash scripts/dev.sh start --own and check its output." >&2; exit 1; }
perl -e 'alarm 900; exec @ARGV' bun backend/scripts/bench/robot-spoken-replay.ts --base "$api" --cookie "$cookie" --hub-db "$state/hub/hub.db" "$@"
