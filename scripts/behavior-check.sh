#!/usr/bin/env bash
# OPS-11: the standing check of model behavior: fixed turns on a private Home with demo data, against the Stack's pinned chat model.
#   bash scripts/behavior-check.sh run-now        one run now
#   bash scripts/behavior-check.sh run            the nightly run (skipped when data-scratch/behavior/OFF exists)
#   bash scripts/behavior-check.sh status         the last result and the schedule state
#   bash scripts/behavior-check.sh install-service [--load]   writes the 05:00 LaunchAgent; NOT loaded unless --load (the owner's word)
#   bash scripts/behavior-check.sh uninstall-service
# Under memory pressure nothing runs, so no model is loaded; the nightly run retries for up to 3 hours. Results: data-scratch/behavior/.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
root="$(dirname "$here")"
main="$(cd "$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)"
data="${MAIPAI_BEHAVIOR_DATA:-$main/data-scratch/behavior}"
label=com.maipai.behavior-check
plist="${MAIPAI_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}/$label.plist"
source "$here/lib/hostmem.sh"

run_once() {
  hostmem_gate "behavior check" || return 75
  MAIPAI_BEHAVIOR_DATA="$data" bash "$here/jobs/job.sh" run --type test --timeout 15m --session behavior-check -- \
    bun run --cwd "$root/backend" scripts/behavior/run.ts
}

case "${1:-status}" in
  run-now) run_once ;;
  run)
    [[ ! -f "$data/OFF" ]] || { echo "behavior check: off ($data/OFF exists)"; exit 0; }
    for _ in $(seq 18); do
      rc=0; run_once || rc=$?
      (( rc == 75 )) || exit "$rc"
      sleep 600
    done
    echo "behavior check: deferred all morning by memory pressure; nothing was tested." >&2; exit 75 ;;
  status)
    if [[ -f "$data/last.json" ]]; then
      python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print("%s %s %s: %d passed, %d failed, %d errors; passed before, fails now: %s" % (r["at"], r["sha"][:9], r["model"], r["passed"], r["failed"], r["errors"], ", ".join(r["regressed"]) or "none"))' "$data/last.json"
    else echo "no run yet"; fi
    if launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then echo "schedule: ON (05:00 every day)"; else echo "schedule: off"; fi ;;
  install-service)
    mkdir -p "$data" "$(dirname "$plist")"
    cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$main/scripts/behavior-check.sh</string><string>run</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>WorkingDirectory</key><string>$main</string>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>5</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$data/service.log</string>
  <key>StandardErrorPath</key><string>$data/service.log</string>
</dict></plist>
PLIST
    echo "wrote $plist"
    if [[ "${2:-}" == --load ]]; then
      launchctl bootstrap "gui/$(id -u)" "$plist"
      echo "schedule: ON (05:00 every day)"
    fi ;;
  uninstall-service) launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true; rm -f "$plist"; echo "schedule removed" ;;
  *) echo "usage: bash scripts/behavior-check.sh run-now | run | status | install-service [--load] | uninstall-service" >&2; exit 2 ;;
esac
