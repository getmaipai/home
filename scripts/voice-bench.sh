#!/bin/bash
# OPS-07: scripted voice bench on a PRIVATE dev hub. Bench lane only, never the gate (docs/VERIFICATION.md).
#   bash scripts/voice-bench.sh [--runs N] [--load N] [--buffer on|off] [--dry-run]
# --dry-run proves the harness wiring with a fake timing source and starts no hub. A real run starts `dev.sh start --own`, drives
# /api/voice/duplex with speech made by that hub's /api/tts, writes data-scratch/reports/voice-bench/<date>.json, and stops the hub.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
runs=3; dry=0; load=0; buffer=on
while [[ $# -gt 0 ]]; do
  case "$1" in
    --runs) runs="$2"; shift 2 ;;
    --dry-run) dry=1; shift ;;
    --load) load="$2"; shift 2 ;;
    --buffer) buffer="$2"; shift 2 ;;
    *) echo "Unknown option: $1. Use --runs N, --load N, --buffer on|off or --dry-run." >&2; exit 2 ;;
  esac
done
[[ "$runs" =~ ^[0-9]+$ ]] || { echo "--runs needs a number, for example --runs 3." >&2; exit 2; }
[[ "$load" =~ ^[0-9]+$ ]] || { echo "--load needs a number of coding streams, for example --load 2." >&2; exit 2; }
[[ "$buffer" == on || "$buffer" == off ]] || { echo "--buffer needs on or off." >&2; exit 2; }
cd "$root" || exit 1
if ((dry)); then
  exec perl -e 'alarm 120; exec @ARGV' bun scripts/voiceBench.ts --runs "$runs" --dry-run --root "$root"
fi
if [ -f scripts/lib/hostmem.sh ]; then . scripts/lib/hostmem.sh; hostmem_gate "The voice bench" || exit 75; fi
cleanup() { bash scripts/dev.sh stop --own >/dev/null 2>&1 || true; }
trap cleanup EXIT
out="$(perl -e 'alarm 300; exec @ARGV' bash scripts/dev.sh start --own 2>&1)" || { echo "$out" >&2; echo "The private hub did not start. Read the log it names, fix that, then run again." >&2; exit 1; }
api="$(printf '%s\n' "$out" | sed -n 's/^API: //p' | head -n 1)"
case "$api" in *:3000|*:8787|*:9780|*:8780|*:8770) echo "Refusing a live or shared port ($api)." >&2; exit 2 ;; esac
state="$root/data/dev"
cookie="$(bun -e 'const r = JSON.parse(await Bun.file(process.argv[1]).text()); console.log(r.cookie ?? "")' "$state/seed.json" 2>/dev/null || true)"
[[ -n "$api" && -n "$cookie" ]] || { echo "Could not read the private hub address or sign-in from dev.sh. Run bash scripts/dev.sh start --own and check its output." >&2; exit 1; }
perl -e 'alarm 900; exec @ARGV' bun scripts/voiceBench.ts --runs "$runs" --base "$api" --cookie "$cookie" --hub-data "$state/hub" --root "$root" --budget-sec 600 --load "$load" --buffer "$buffer"
