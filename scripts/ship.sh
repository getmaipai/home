#!/usr/bin/env bash
# Promote a landed commit to the live hub. --adopt-empty-live allows replacing an install
# when the running Home uses other data; migrate that data first whenever possible.
# --tag labels a shipped commit afterwards;
# the live .installed-tag remains sha-<first 7> so update checks do not treat it as a release.
set -euo pipefail
usage() { echo "usage: bash scripts/ship.sh status | hold \"<reason>\" | release | bash scripts/ship.sh [<sha>|main] [--before-green] [--tag] [--dry-run] [--adopt-empty-live] [--allow-big-copy] [--reinstall] [--retry]" >&2; }
die() { echo "ship.sh: $1" >&2; exit "${2:-1}"; }
common="$(git rev-parse --git-common-dir 2>/dev/null)" || die "run this inside a Home checkout."
[[ "$common" = /* ]] || common="$(cd "$(dirname "$common")" && pwd -P)/$(basename "$common")"
main="$(cd "$(dirname "$common")" && pwd -P)"
cd "$(git rev-parse --show-toplevel)"
# GITNET-01: remote git operations are bounded and retried (scripts/lib/gitnet.sh); a checkout that predates the helper runs plain git.
if [[ -f scripts/lib/gitnet.sh ]]; then source scripts/lib/gitnet.sh; gitnet_env; else GITNET_TIMED_OUT=0; gitnet() { git "$@"; }; PIPELINE_MAIN_REF=refs/pipeline/main; pipeline_main_state() { echo unknown; }; fi
git_env="${MAIPAI_LAND_GIT_ENV-$main/data-scratch/bin/https-git.env}"
[[ -z "$git_env" || ! -f "$git_env" ]] || source "$git_env"
data="${MAIPAI_SHIP_DATA:-$main/data-scratch/ship}"
watch="${MAIPAI_WATCH_DATA:-$main/data-scratch/watch}"
pending_t2="$watch/t2-wanted"
live="${MAIPAI_SHIP_LIVE:-/usr/local/maipai-home}"
promote="${MAIPAI_PROMOTE_BIN:-/usr/local/libexec/maipai-promote}"
sudo_cmd="${MAIPAI_SHIP_SUDO-sudo -n}"
stop_cmd="${MAIPAI_SHIP_STOP_DEV_CMD:-bash scripts/stop-dev-home.sh --live $live}"
health_cmd="${MAIPAI_SHIP_HEALTH_CMD:-}"
# The Stack's launchd service installs into this login's GUI domain; from a session without one the install stops with "Bootstrap failed: 5" (2026-10-28).
if [[ -n "${MAIPAI_SHIP_GUI_CHECK+x}" ]]; then gui_check="$MAIPAI_SHIP_GUI_CHECK"; elif [[ "$(uname)" == Darwin ]]; then gui_check='launchctl print "gui/$(id -u)" >/dev/null 2>&1'; else gui_check=""; fi
# SHIP-FIX-5: the hub is wherever its service file says, not where it should be. A working Home on another port is up: never a rollback.
expected_port=3000
service_plist="${MAIPAI_SHIP_PLIST:-/Library/LaunchDaemons/com.maipai.home.plist}"
configured_port() {
  local p; p="$(sed -n 's#.*<key>PORT</key><string>\([0-9]*\)</string>.*#\1#p' "$service_plist" 2>/dev/null | head -n1 || true)"
  echo "${p:-$expected_port}"
}
web_url="${MAIPAI_SHIP_WEB_URL:-http://localhost:$(configured_port)/}"
# The installer records the port it gave the Stack; 8770 only when nothing was recorded.
read_stack_port() { local p; p="$({ tr -dc '0-9' < "$live/stack/.port"; } 2>/dev/null || true)"; echo "${p:-8770}"; }
stack_port="$(read_stack_port)"
stack_url="${MAIPAI_SHIP_STACK_URL:-http://127.0.0.1:${stack_port}/healthz}"
# SHIP-FIX-1 (2026-12-16): the install closes data/ to other accounts, so hub.db and the launchd log cannot be read from here. The running
# hub reports the same facts on this endpoint; never loosen the data folder to make a check pass.
facts_url="${MAIPAI_SHIP_FACTS_URL:-${web_url%/}/api/health/ship}"
# The install may move the port (the Web port or the Stack's), so both are read again after. busy_cmd reads $stack_port when it runs.
refresh_urls() {
  stack_port="$(read_stack_port)"; stack_url="${MAIPAI_SHIP_STACK_URL:-http://127.0.0.1:${stack_port}/healthz}"
  [[ -n "${MAIPAI_SHIP_WEB_URL:-}" ]] || web_url="http://localhost:$(configured_port)/"
  facts_url="${MAIPAI_SHIP_FACTS_URL:-${web_url%/}/api/health/ship}"
}
port_note() {
  local p; p="$(configured_port)"
  [[ "$p" == "$expected_port" ]] || echo "Home is up on port $p, not $expected_port: its service file ($service_plist) names $p. The next install puts it back on $expected_port when that port is free."
}
hub_fact() { curl -fsS -m 5 "$facts_url" 2>/dev/null | python3 -c 'import json,sys; print(int(json.load(sys.stdin)[sys.argv[1]]))' "$1" 2>/dev/null; }
migrations_cmd="${MAIPAI_SHIP_MIGRATIONS_CMD:-hub_fact migrations}"
refused_cmd="${MAIPAI_SHIP_REFUSED_CMD:-hub_fact apps_refused}"
publish_cmd="${MAIPAI_PUBLISH_CMD:-bash scripts/publish-release.sh TAG --latest NOTES}"
health_timeout="${MAIPAI_SHIP_HEALTH_TIMEOUT:-90}"
# SHIP-HOLD-01 (2026-12-25): a hold is the file $data/HOLD (the same folder as shipped.jsonl, so every worktree sees it). While it exists a real
# ship refuses before it fetches or builds anything. Only `ship.sh release` lifts it; there is no override flag. Free text: who, when, why.
hold_file="$data/HOLD"
hold_words() { tr '\n' ' ' < "$hold_file" 2>/dev/null | sed 's/ *$//'; }
case "${1:-}" in
  hold)
    shift; reason="${*:-}"; [[ -n "$reason" ]] || die "say why: bash scripts/ship.sh hold \"<reason>\"" 2
    mkdir -p "$(dirname "$hold_file")" || die "could not create $(dirname "$hold_file")."
    printf 'held by %s on %s at %s: %s\n' "${USER:-unknown}" "$(hostname -s)" "$(date '+%Y-%m-%d %H:%M')" "$reason" > "$hold_file"
    echo "ship.sh: the hub is held. $(hold_words)"; echo "Lift it with: bash scripts/ship.sh release"; exit 0 ;;
  release)
    if [[ -f "$hold_file" ]]; then echo "ship.sh: lifted the hold ($(hold_words))."; rm -f "$hold_file"; else echo "ship.sh: no hold was set."; fi
    exit 0 ;;
esac
# `ship.sh status` answers "is a release deploying right now?" in one line, for people and sessions to run before they say the hub is up or down
# (2026-10-30: a session reported the hub down without knowing a ship was installing; the lock below was there, nothing read it).
if [[ "${1:-}" == status ]]; then
  pending_t2_count="$(find "$pending_t2" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ' || true)"
  status_lock="${MAIPAI_SHIP_LOCK:-$data/ship.lock.d}"
  status_tag="$(cat "$live/.installed-tag" 2>/dev/null || echo unknown)"
  if [[ -n "$health_cmd" ]]; then if eval "$health_cmd" >/dev/null 2>&1; then status_hub=yes; else status_hub=no; fi
  elif curl -fsS -m 5 -o /dev/null "${web_url%/}/healthz" 2>/dev/null; then status_hub=yes; else status_hub=no; fi
  status_pid="$(cat "$status_lock/pid" 2>/dev/null || true)"
  status_hold=""; [[ ! -f "$hold_file" ]] || status_hold="HOLD: $(hold_words) (only the owner lifts it: bash scripts/ship.sh release); "
  if [[ "$status_pid" =~ ^[0-9]+$ ]] && kill -0 "$status_pid" 2>/dev/null; then
    echo "${status_hold}deploy: IN PROGRESS ($(cat "$status_lock/what" 2>/dev/null || echo unknown), running $(ps -o etime= -p "$status_pid" 2>/dev/null | tr -d ' ')); live tag $status_tag; hub answering: $status_hub; pending safety tests: ${pending_t2_count:-0}. The hub can be down for a few minutes while it installs: wait for it, do not restart or ship anything."
  elif pgrep -f "$promote" >/dev/null 2>&1; then
    echo "${status_hold}deploy: IN PROGRESS (an install is running outside ship.sh); live tag $status_tag; hub answering: $status_hub; pending safety tests: ${pending_t2_count:-0}. Wait for it to finish."
  else
    echo "${status_hold}deploy: none running; live tag $status_tag; hub answering: $status_hub; pending safety tests: ${pending_t2_count:-0}."
    [[ "$status_hub" != yes ]] || port_note
  fi
  exit 0
fi
before_green=0; tag_after=0; dry=0; adopt_empty_live=0; allow_big_copy=0; reinstall=0; retry=0; target=main
while (($#)); do case "$1" in --before-green) before_green=1;; --tag) tag_after=1;; --dry-run) dry=1;; --adopt-empty-live) adopt_empty_live=1;; --allow-big-copy) allow_big_copy=1;; --reinstall) reinstall=1;; --retry) retry=1;; main) target=main;; --*) usage; exit 2;; *) target="$1";; esac; shift; done
if [[ -f "$hold_file" ]]; then
  hold_msg="the hub is held: $(hold_words). Only the owner lifts it, with: bash scripts/ship.sh release"
  if (( dry )); then echo "ship.sh: $hold_msg. A real ship would be refused; this dry run goes on." >&2
  else
    mkdir -p "$data" 2>/dev/null && printf '{"ts":%s,"sha":"%s","label":"","before_tag":"","result":"refused_hold","before_green":%s,"seconds":0}\n' "$(date +%s)" "$(git rev-parse --verify -q "${target/main/origin/main}^{commit}" 2>/dev/null || echo "$target")" "$([[ $before_green == 1 ]] && echo true || echo false)" >> "$data/shipped.jsonl" || true
    die "$hold_msg" 3
  fi
fi
# HOST-GUARD-09: a ship restarts the hub and the Stack and copies the install, the heaviest file and memory load there is. It does not
# start while the Mac is under memory pressure or the host guard paused heavy work (2026-11-12: 18 ships in a night under pressure 2).
# Nothing has been stopped yet; exit 75 means "try again later". MAIPAI_MEMORY_GATE=off is the owner's override.
if (( ! dry )) && [[ -f scripts/lib/hostmem.sh ]]; then source scripts/lib/hostmem.sh; hostmem_gate "Ship" || exit 75; fi
[[ "$target" == main || "$target" =~ ^[0-9a-f]{7,40}$ ]] || { usage; exit 2; }
# A fetch GitHub does not answer only leaves origin/main at its last known value, which can make this check stricter, never looser.
gitnet fetch origin || echo "ship.sh: GitHub did not answer$( ((GITNET_TIMED_OUT)) && echo ' in time'); judging against the last known origin/main." >&2
if [[ "$target" == main ]]; then sha="$(git rev-parse --verify 'origin/main^{commit}')" || die "could not resolve origin/main; fetch and retry."
else sha="$(git rev-parse --verify "$target^{commit}" 2>/dev/null)" || die "could not resolve $target to a commit; fetch or check the SHA and retry."; fi
if [[ -d "$pending_t2" ]]; then
  while IFS= read -r wanted; do
    [[ -f "$pending_t2/$wanted" ]] || continue
    if git merge-base --is-ancestor "$wanted" "$sha" 2>/dev/null; then
      wanted_branch="$(head -n 1 "$pending_t2/$wanted")"
      # DIRECT is "run first, checked after" (owner rule 2026-11-14: iteration must not wait on the watcher's suite): warn and ship. GATED refuses.
      [[ -f scripts/lib/mode.sh ]] && source scripts/lib/mode.sh
      if [[ "$(mode_get 2>/dev/null || echo unset)" == direct ]]; then
        echo "ship.sh: warning: sha ${sha:0:7} includes a safety change whose watcher tests have not passed yet (branch $wanted_branch); DIRECT mode ships it, the watcher result follows." >&2
      else
        die "sha ${sha:0:7} includes a safety change whose tests have not passed yet (branch $wanted_branch); wait for the watcher or run it"
      fi
    fi
  done < <(find "$pending_t2" -maxdepth 1 -type f -exec basename {} \;)
fi
if ! git merge-base --is-ancestor "$sha" origin/main; then
  # OUTBOX-01: a commit can be landed (on the pipeline's main) before the outbox has pushed it. A hub install pins what GitHub has, so wait for it.
  if git rev-parse --verify -q "$PIPELINE_MAIN_REF^{commit}" >/dev/null && git merge-base --is-ancestor "$sha" "$PIPELINE_MAIN_REF" 2>/dev/null; then
    die "${sha:0:7} is landed but not on GitHub main yet (the lander is still pushing it: $(pipeline_main_state . | sed 's/^ahead \([0-9]*\)$/main is ahead of GitHub by \1 commits/')); run bash scripts/pipeline.sh status, and ship again once it says 'GitHub main: in sync'."
  fi
  die "${sha:0:7} is not on origin/main; land it first with bash scripts/land.sh"
fi
label="sha-${sha:0:7}"
# BOOT-CHECK-01 (2026-11-11): a ship whose entry does not boot took the live hub down (a --before-green ship of main with another session's
# import cycle). Every ship, dry run included, first boots this exact commit's real entry on a scratch hub (about 30 s). With that proof the
# 20 to 30 minute watcher wait is no longer required: a ship without a watcher green run is allowed once the boot check passes and is recorded;
# the watcher still tests main afterwards and a red run is fixed forward at once. MAIPAI_SKIP_BOOT_CHECK=1 skips it (tests only).
# SINGLE-WRITER-01: an express landing boot-checked exactly this commit in the lander's checkout before it was pushed (land/boot-ok/<sha>).
land_boot_ok="${MAIPAI_LAND_DATA:-$main/data-scratch/land}/boot-ok/$sha"
if [[ "${MAIPAI_SKIP_BOOT_CHECK:-}" != 1 && -f "$land_boot_ok" ]]; then
  echo "ship.sh: ${sha:0:7} was boot-checked by the lander's express lane before it was pushed; not booting it again."
  boot_checked=1
elif [[ "${MAIPAI_SKIP_BOOT_CHECK:-}" != 1 && -f scripts/boot-check.sh ]]; then
  if [[ "$(git rev-parse HEAD)" == "$sha" ]]; then
    bash scripts/boot-check.sh || die "${sha:0:7} does not boot (see the lines above); nothing was stopped or installed. Fix it, land the fix, ship again."
    boot_checked=1
  else
    echo "ship.sh: this checkout is not at ${sha:0:7}, so the boot check was skipped; run ship.sh from a worktree whose HEAD is the commit (git fetch, then rebase onto origin/main) to get the boot check and skip the watcher wait." >&2
  fi
fi
# MODE-01 (scripts/lib/mode.sh). DIRECT: run first, checked after: ship-now before green is allowed (the boot check above still ran). GATED:
# checked first, then run: no --before-green; the commit needs a watcher green run or to be inside `stable` (the nightly pass), a boot check
# alone is not enough; a change to a safety surface (the T2 globs of scripts/wt.sh) ships only once `stable` holds it; and the installer's
# pre-upgrade copy of data/ is the backup that every ship takes (it stays mandatory here). Unset keeps the pipeline as it was.
ship_mode=unset; in_stable=0
if [[ -f scripts/lib/mode.sh ]]; then source scripts/lib/mode.sh; ship_mode="$(mode_get)"; fi
# FAST-TIER-01 (PREP-58): in DIRECT mode a ship waits up to 5 minutes for the watcher's quick verdict of this exact commit and refuses a red one.
# --before-green (and so rush-ship.sh) skips the wait; no running watcher, or no verdict in time, ships as before and says so.
if [[ "$ship_mode" == direct && "$before_green" == 0 ]] && (( ! dry )); then
  quick_wait="${MAIPAI_SHIP_VERDICT_SECONDS:-300}"; [[ "$quick_wait" =~ ^[0-9]+$ ]] || quick_wait=300
  watcher_pid="$(cat "$watch/watcher.pid" 2>/dev/null || true)"
  verdict=""; waited=0
  while :; do
    if [[ -f "$watch/green/$sha" ]]; then verdict=green; else verdict="$(cat "$watch/quick/$sha" 2>/dev/null || true)"; fi
    [[ -z "$verdict" ]] || break
    # The watcher says when it cannot answer (memory, slot, checkout). Only a fresh note counts: an old one may be over.
    cannot="$(python3 -c 'import os,sys,time; p=sys.argv[1]; print(open(p).read().strip() if time.time()-os.path.getmtime(p)<120 else "")' "$watch/cannot-answer" 2>/dev/null || true)"
    [[ -z "$cannot" ]] || { echo "ship.sh: the watcher cannot answer now ($cannot); not waiting"; break; }
    [[ "$watcher_pid" =~ ^[0-9]+$ ]] && kill -0 "$watcher_pid" 2>/dev/null || break
    (( waited < quick_wait )) || break
    (( waited )) || echo "ship.sh: waiting up to ${quick_wait}s for the watcher's quick verdict on ${sha:0:7} (--before-green skips the wait)"
    sleep 5; waited=$(( waited + 5 ))
  done
  case "$verdict" in
    green) echo "ship.sh: the watcher's verdict on ${sha:0:7} is green" ;;
    red) die "the watcher's quick verdict on ${sha:0:7} is red (see $watch/reds/$sha.md); nothing was stopped or installed. Fix it and land, or ship it anyway with --before-green." ;;
    *) echo "ship.sh: no verdict on ${sha:0:7} after ${waited}s (watcher busy or stopped); shipping, it is checked after" ;;
  esac
fi
if [[ "$ship_mode" == direct ]]; then before_green=1; echo "ship.sh: DIRECT: run first, checked after (ship before green allowed)"; fi
if [[ "$ship_mode" == gated ]]; then
  echo "ship.sh: GATED: checked first, then run"
  (( ! before_green )) || die "GATED: checked first, then run. --before-green is off in gated mode; wait for the watcher's green run or the nightly pass, or switch with bash scripts/mode.sh direct."
  stable_sha="$(git rev-parse --verify -q 'refs/heads/stable^{commit}' 2>/dev/null || git rev-parse --verify -q 'refs/remotes/origin/stable^{commit}' 2>/dev/null || true)"
  in_stable=0; [[ -n "$stable_sha" ]] && git merge-base --is-ancestor "$sha" "$stable_sha" 2>/dev/null && in_stable=1
  # GATED-PROOF-01 (2026-11-12): every refusal says in plain words what is missing: whether `stable` exists at all, how far behind the
  # commit it is, and whether the watcher that could give the green run is running (its pid file is in $watch/watcher.pid).
  if [[ -z "$stable_sha" ]]; then stable_words="stable does not exist yet (the nightly run has never passed on any commit)"
  elif (( in_stable )); then stable_words="stable ${stable_sha:0:7} holds ${sha:0:7}"
  else stable_words="stable is at ${stable_sha:0:7}, $(git rev-list --count "$stable_sha..$sha" 2>/dev/null || echo '?') commits behind ${sha:0:7}"; fi
  watcher_pid="$(cat "$watch/watcher.pid" 2>/dev/null || true)"
  if [[ "$watcher_pid" =~ ^[0-9]+$ ]] && kill -0 "$watcher_pid" 2>/dev/null && ps -p "$watcher_pid" -o command= 2>/dev/null | grep -Eq 'watcher\.sh'; then watcher_words="the watcher is running and tests main as it moves"
  else watcher_words="the watcher is stopped (bash scripts/pipeline.sh start runs it)"; fi
  echo "ship.sh: GATED: $stable_words; $([[ -f "$watch/green/$sha" ]] && echo "the watcher has a green run of ${sha:0:7}" || echo "the watcher has no green run of ${sha:0:7}")."
  if (( ! in_stable )) && [[ ! -f "$watch/green/$sha" ]]; then
    die "GATED: ${sha:0:7} cannot ship yet: it has no watcher green run and $stable_words. What gets it through: a nightly pass (bash scripts/nightly.sh run-now moves stable to the newest main) or a watcher green run of this exact commit ($watcher_words). Or switch with bash scripts/mode.sh direct."
  fi
  if (( ! in_stable )); then
    # A change to a safety surface ships only once `stable` holds it. With no `stable` yet, the base is what is live now (the install's
    # .installed-tag, sha-<7> or a release tag): anything on a safety surface changed since then is held until the nightly passes.
    t2_base="$stable_sha"; t2_base_words="stable ${stable_sha:0:7}"
    if [[ -z "$t2_base" ]]; then
      live_tag="$(cat "$live/.installed-tag" 2>/dev/null || true)"
      case "$live_tag" in
        sha-*) t2_base="$(git rev-parse --verify -q "${live_tag#sha-}^{commit}" 2>/dev/null || true)" ;;
        "") ;;
        *) t2_base="$(git rev-parse --verify -q "$live_tag^{commit}" 2>/dev/null || true)" ;;
      esac
      t2_base_words="the live hub (${live_tag:-no installed tag})"
      [[ -n "$t2_base" ]] || die "GATED: stable does not exist yet and the live install's tag (${live_tag:-none}) is not a commit this checkout knows, so it cannot be told whether ${sha:0:7} changes a safety surface. Run the nightly (bash scripts/nightly.sh run-now) so stable exists, or switch with bash scripts/mode.sh direct."
    fi
    t2_held="$(python3 - "$(git show "$sha:scripts/wt.sh" 2>/dev/null | sed -n 's/^export WT_T2_GLOBS="\(.*\)"$/\1/p' | head -n 1)" $(git diff --name-only "$t2_base" "$sha") <<'PY'
import fnmatch, sys
globs = sys.argv[1].split()
print(" ".join(f for f in sys.argv[2:] if any(fnmatch.fnmatch(f, g) for g in globs)))
PY
)"
    [[ -z "$t2_held" ]] || die "GATED: ${sha:0:7} changes a safety surface ($t2_held) since $t2_base_words, and $stable_words. It ships after a nightly pass moves stable past it (bash scripts/nightly.sh run-now), or switch with bash scripts/mode.sh direct."
    echo "ship.sh: GATED: no safety-surface change since $t2_base_words; the watcher green run is enough."
  fi
  boot_checked=0
fi
# A commit inside `stable` passed the full suite in the nightly run: that is a green run (GATED-PROOF-01; before, a gated ship of stable
# itself was refused here with advice to pass --before-green, which gated mode then refuses).
if (( ! before_green && ! in_stable )) && [[ ! -f "$watch/green/$sha" ]] && [[ "${boot_checked:-0}" != 1 ]]; then die "watcher has no green run for $sha; pass --before-green to ship anyway and record it."; fi
# The live hub is the install on the Mac Studio. Keep its marker beside the
# install, not inside it: promotion replaces the install directory. Accept the
# old in-directory marker during migration from earlier ship.sh versions.
marker="${MAIPAI_SHIP_MARKER:-${live}.live-hub}"
legacy_marker="$live/.live-hub"
if [[ -z "${MAIPAI_SHIP_LIVE:-}" && ! -f "$marker" && ! -f "$legacy_marker" ]]; then
  die "this Mac is not marked as the live hub ($marker is missing). Run ship.sh on the Mac Studio, or release from here with localrelease. On the Studio, create the marker once: sudo touch $marker"
fi
lock_path="${MAIPAI_HUB_LOCK_PATH:-$HOME/.maipai/home/hub.lock}"
live_data="$live/data"
lock_pid= lock_data= lock_port=
if [[ -f "$lock_path" ]]; then
  lock_pid="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("pid", ""))' "$lock_path" 2>/dev/null || true)"
  lock_data="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("dataDir", ""))' "$lock_path" 2>/dev/null || true)"
  lock_port="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("port", ""))' "$lock_path" 2>/dev/null || true)"
fi
pid_alive=0; [[ "$lock_pid" =~ ^[0-9]+$ ]] && kill -0 "$lock_pid" 2>/dev/null && pid_alive=1 || true
web_listening=0
if [[ -n "${MAIPAI_SHIP_TEST_WEB_LISTENER:-}" ]]; then web_listening=1
elif command -v lsof >/dev/null && lsof -nP -iTCP:"${MAIPAI_SHIP_WEB_PORT:-$(configured_port)}" -sTCP:LISTEN >/dev/null 2>&1; then web_listening=1; fi
if [[ -n "${MAIPAI_SHIP_TEST_PID_ALIVE:-}" ]]; then pid_alive=1; fi
other_data=0
if (( pid_alive || web_listening )); then
  if [[ -n "$lock_data" && "$lock_data" != "$live_data" && -d "$lock_data" && -d "$live_data" && -r "$live_data" ]]; then [[ "$(cd "$lock_data" && pwd -P)" != "$(cd "$live_data" && pwd -P)" ]] && other_data=1 || true; elif [[ -n "$lock_data" && "$lock_data" != "$live_data" ]]; then other_data=1; fi
fi
live_people=0; other_people=0; live_migrations=0; other_migrations=0
if command -v sqlite3 >/dev/null; then
  [[ -f "$live_data/hub.db" ]] && live_people="$(sqlite3 -readonly "$live_data/hub.db" 'select count(*) from people' 2>/dev/null || echo 0)" || true
  [[ -f "$live_data/hub.db" ]] && live_migrations="$(sqlite3 -readonly "$live_data/hub.db" 'select count(*) from __drizzle_migrations' 2>/dev/null || echo 0)" || true
  if [[ -n "$lock_data" && -f "$lock_data/hub.db" ]]; then
    other_people="$(sqlite3 -readonly "$lock_data/hub.db" 'select count(*) from people' 2>/dev/null || echo 0)"
    other_migrations="$(sqlite3 -readonly "$lock_data/hub.db" 'select count(*) from __drizzle_migrations' 2>/dev/null || echo 0)"
  fi
fi
guard_finding=0
if (( other_data )) && [[ -d "$live_data" && ! -r "$live_data" ]]; then
  # Closed data cannot be compared from here: refuse only when that other Home is really running.
  (( ! pid_alive )) || guard_finding=1
elif (( other_data )); then
  if [[ ! -f "$live_data/hub.db" ]]; then guard_finding=1
  elif (( live_people < other_people || live_migrations < other_migrations )); then guard_finding=1
  fi
fi
if (( guard_finding )); then
  finding="A Home is running on port ${lock_port:-${MAIPAI_SHIP_WEB_PORT:-3000}} using data directory $lock_data. Shipping would start an empty Home from $live_data. Migrate the data into the live install first, or ship to a machine whose live install already holds the data."
  if (( dry )); then echo "ship.sh: $finding" >&2; exit 1; fi
  (( adopt_empty_live )) || die "$finding Pass --adopt-empty-live only to override this guard."
fi
before_tag="$(cat "$live/.installed-tag" 2>/dev/null || echo none)"
# The installer stops the hub, then copies the data before it upgrades (a rollback needs it), and the hub stays stopped until the copy ends.
# 2026-10-30: a 127 GB Wikipedia in the copy held the release for over an hour. The installer now skips big files; this refuses, before
# anything is stopped, when what it would still copy is large, so a new kind of big data cannot do the same again.
snapshot_skip_min="${MAIPAI_SNAPSHOT_SKIP_MIN:-512M}"; max_copy_bytes="${MAIPAI_SHIP_MAX_COPY_BYTES:-$((5 * 1024 * 1024 * 1024))}"; copy_bytes=0
if [[ -d "$live_data" && ! -r "$live_data" ]]; then
  echo "ship.sh: the live data folder is closed to this account, so its copy size is not measured here; the installer keeps the copy under its own limit." >&2
elif [[ -d "$live_data" ]]; then
  # A folder the shipping user cannot read (root-only keys, say) makes find exit non-zero; that must not end the script (pipefail, set -e).
  copy_bytes="$( { find "$live_data" -type f ! -size "+$snapshot_skip_min" ! -path '*/logs/*' -exec stat -f %z {} + 2>/dev/null || true; } | awk '{s+=$1} END {print s+0}')"
fi
if (( copy_bytes > max_copy_bytes )); then
  finding="The installer's data copy before this upgrade would hold $((copy_bytes / 1048576)) MB (the limit is $((max_copy_bytes / 1048576)) MB), so the release would run long. Move the large downloaded data out of $live_data or make the installer skip it, then ship again."
  if (( dry )); then echo "ship.sh: $finding" >&2; exit 1; fi
  (( allow_big_copy )) || die "$finding Nothing was stopped. Pass --allow-big-copy only when the owner accepts the wait."
fi
# One ship at a time (2026-10-29: two sessions shipped at once, both installs and both rollbacks collided and the hub was down for minutes).
# The lock is a directory in the shared ship data folder, so every worktree and session sees it. A second ship waits for the first, then
# looks again at what is live: a hub that already runs this commit, or a newer one that includes it, needs no install.
lock_dir="${MAIPAI_SHIP_LOCK:-$data/ship.lock.d}"; lock_wait="${MAIPAI_SHIP_LOCK_WAIT:-900}"; held_lock=0
release_lock() { if (( held_lock )); then rm -rf "$lock_dir"; held_lock=0; fi; }
if (( ! dry )); then
  mkdir -p "$(dirname "$lock_dir")" || die "could not create the ship data folder $(dirname "$lock_dir")."
  waited=0; wait_started="$(date +%s)"
  until mkdir "$lock_dir" 2>/dev/null; do
    owner_pid="$(cat "$lock_dir/pid" 2>/dev/null || true)"
    stale=0
    if [[ "$owner_pid" =~ ^[0-9]+$ ]] && ! kill -0 "$owner_pid" 2>/dev/null; then stale=1
    elif [[ ! "$owner_pid" =~ ^[0-9]+$ ]]; then lock_mtime="$(stat -f %m "$lock_dir" 2>/dev/null || echo 0)"; (( $(date +%s) - lock_mtime > 120 )) && stale=1
    fi
    if (( stale )); then stale_dir="$lock_dir.stale.$$"; if mv "$lock_dir" "$stale_dir" 2>/dev/null; then rm -rf "$stale_dir"; echo "ship.sh: the ship that held the lock (pid ${owner_pid:-unknown}) is gone; clearing its lock." >&2; continue; fi; fi
    (( waited < lock_wait )) || die "another ship ($(cat "$lock_dir/what" 2>/dev/null || echo unknown)) is still running after ${lock_wait}s; wait for it, then run ship.sh again."
    (( waited % 30 )) || echo "ship.sh: waiting for another ship to finish ($(cat "$lock_dir/what" 2>/dev/null || echo starting)); ${waited}s so far." >&2
    sleep 2; waited=$((waited + 2))
  done
  held_lock=1; echo "$$" > "$lock_dir/pid"; echo "$label from $(hostname -s) pid $$" > "$lock_dir/what"
  trap release_lock EXIT
  before_tag="$(cat "$live/.installed-tag" 2>/dev/null || echo none)"
  # A ship of this very commit that failed while this one waited has just shown that the install does not work: repeating it only
  # stops the service again (2026-10-30: three ships of one commit in a row each failed, each stopped the hub and each rollback failed).
  if (( waited > 0 && ! retry && ! reinstall )) && [[ -f "$data/shipped.jsonl" ]]; then
    failed_line="$(python3 - "$data/shipped.jsonl" "$sha" "$wait_started" <<'PY'
import json, sys
path, sha, since = sys.argv[1], sys.argv[2], int(sys.argv[3])
last = None
for line in open(path):
    try:
        row = json.loads(line)
    except ValueError:
        continue
    try:
        at = int(row.get("ts", 0))
    except (TypeError, ValueError):
        continue
    if row.get("sha") == sha and at >= since:
        last = row
if last and last.get("result") != "shipped":
    print(last.get("result"))
PY
)"
    if [[ -n "$failed_line" ]]; then die "another ship of $label failed while this one waited (${failed_line}), so installing it again would only stop the hub again. Read the log in $data, fix the cause, then run ship.sh --retry."; fi
  fi
  # A ship that finished while this one waited may already include this commit.
  live_ref="${before_tag#sha-}"; live_sha="$(git rev-parse --verify -q "${live_ref}^{commit}" 2>/dev/null || true)"
  if (( ! reinstall )) && [[ -n "$live_sha" && "$live_sha" != "$sha" ]] && git merge-base --is-ancestor "$sha" "$live_sha" 2>/dev/null; then
    echo "ship.sh: the live hub already runs $before_tag, which includes $label; nothing to do. Pass --reinstall to install it again anyway."; exit 0
  fi
fi
# Re-promoting the commit that is already live gains nothing and can break a working hub: on 2026-10-27 a second ship of an
# installed commit failed part way, left the install without its dependencies and took the family's hub down. When the live tag
# is this commit and the hub answers, stop. A hub that is not answering still gets the install (that is a repair), and
# --reinstall forces it.
if (( ! reinstall )) && (( tag_after == 0 )) && [[ "$before_tag" == "$label" ]]; then
  if [[ -n "$health_cmd" ]]; then eval "$health_cmd" >/dev/null 2>&1 && live_answers=1 || live_answers=0
  elif [[ "$(curl -sS -o /dev/null -w '%{http_code}' "$web_url" 2>/dev/null || true)" == 200 ]] && curl -sS "$stack_url" 2>/dev/null | grep -q '"ok":true'; then live_answers=1; else live_answers=0; fi
  if (( live_answers )); then echo "ship.sh: $label is already live and the hub answers; nothing to do. Pass --reinstall to install it again anyway."; exit 0; fi
fi
if (( dry )); then printf 'plan: sha=%s label=%s live=%s current=%s before-green=%s tag=%s\n' "$sha" "$label" "$live" "$before_tag" "$([[ $before_green == 1 ]] && echo yes || echo no)" "$([[ $tag_after == 1 ]] && echo yes || echo no)"; exit 0; fi
if [[ ! -x "$promote" ]] || [[ "$(eval "$sudo_cmd \"$promote\" --check" 2>/dev/null || true)" != ok ]]; then die "promotion helper is not ready; run: sudo bash $main/scripts/install-promote.sh" 2; fi
if (( tag_after == 0 )) || [[ "$before_tag" != "$label" ]]; then
  if [[ -n "$gui_check" ]] && ! eval "$gui_check"; then die "this session has no desktop login (launchd gui domain), so the Stack's service cannot install. Nothing was stopped or changed. Run ship.sh from Terminal on the Mac's own screen, logged in as the console user."; fi
  mkdir -p "$data" || die "could not create ship log directory $data."
  # Do not cut off a picture, clip or chat someone is waiting on: wait for the engine to go quiet, then go on and say what was running.
  busy_cmd="${MAIPAI_SHIP_BUSY_CMD:-curl -fsS -m 5 http://127.0.0.1:\$stack_port/stack/v1/jobs | python3 -c 'import json,sys; print(sum(1 for j in json.load(sys.stdin).get(\"jobs\", []) if j.get(\"state\") in (\"queued\", \"running\")))'}"
  quiet_wait="${MAIPAI_SHIP_QUIET_WAIT:-180}"; quiet_for=0
  # DIRECT-FAST-07: the wait exists because the install restarts the Stack service, which drops running engine jobs. A direct install that
  # leaves the Stack running (same build, same service definition, answering: the installer's own stack_keepable, read from the commit's
  # installer) interrupts nothing, so there is nothing to wait for. Gated and unset modes, and any doubt, keep the wait.
  stack_stays=0
  if [[ "$ship_mode" == direct ]]; then
    if [[ -n "${MAIPAI_SHIP_STACK_STAYS_CMD:-}" ]]; then eval "$MAIPAI_SHIP_STACK_STAYS_CMD" >/dev/null 2>&1 && stack_stays=1 || true
    else
      inst_tmp="$(mktemp)" && git show "$sha:scripts/install.sh" > "$inst_tmp" 2>/dev/null \
        && bash -c 'source "$1"; stack_keepable "$2" "$(detect_os)" "$(detect_arch)" "$2/.bun/bin/bun"' _ "$inst_tmp" "$live" >/dev/null 2>&1 && stack_stays=1 || true
      rm -f "$inst_tmp"
    fi
  fi
  if (( stack_stays )); then
    busy="$(eval "$busy_cmd" 2>/dev/null || echo 0)"; [[ "$busy" =~ ^[0-9]+$ ]] || busy=0
    echo "ship.sh: DIRECT: the Stack stays running through this install; not waiting for engine jobs ($busy running)."
  fi
  while (( ! stack_stays )); do
    busy="$(eval "$busy_cmd" 2>/dev/null || echo 0)"; [[ "$busy" =~ ^[0-9]+$ ]] || busy=0
    (( busy > 0 )) || break
    if (( quiet_for >= quiet_wait )); then echo "ship.sh: $busy engine job(s) are still running after ${quiet_wait}s; installing anyway, they will be interrupted." >&2; break; fi
    (( quiet_for % 30 )) || echo "ship.sh: waiting for $busy running engine job(s) to finish before the install; ${quiet_for}s so far." >&2
    sleep 5; quiet_for=$((quiet_for + 5))
  done
  # Do not restart the hub under a conversation: while someone is talking with a robot (its floor is open, at most two minutes after the
  # last wake) wait for it to end, then go on and say so. A hub that does not report the fact (older build, not answering) is not waited for.
  floor_cmd="${MAIPAI_SHIP_FLOOR_CMD:-hub_fact robot_floor_open}"; floor_wait="${MAIPAI_SHIP_FLOOR_WAIT:-150}"; floor_for=0
  while :; do
    talking="$(eval "$floor_cmd" 2>/dev/null || echo 0)"; [[ "$talking" =~ ^[0-9]+$ ]] || talking=0
    (( talking > 0 )) || break
    if (( floor_for >= floor_wait )); then echo "ship.sh: someone is still talking with a robot after ${floor_wait}s; installing anyway, that conversation will be cut off." >&2; break; fi
    (( floor_for % 30 )) || echo "ship.sh: someone is talking with a robot; waiting for that conversation to end before the install; ${floor_for}s so far." >&2
    sleep 5; floor_for=$((floor_for + 5))
  done
  eval "$stop_cmd" || die "could not stop the development Home; stop it and retry."
  before_migrations="$(eval "$migrations_cmd" 2>/dev/null || echo 0)"; [[ "$before_migrations" =~ ^[0-9]+$ ]] || before_migrations=0
  before_refused="$(eval "$refused_cmd" 2>/dev/null || echo 0)"; [[ "$before_refused" =~ ^[0-9]+$ ]] || before_refused=0
  # A commit from before SHIP-FIX-1 has no facts to report; then only the pages, the Stack and the tag are checked.
  has_facts=1; [[ -n "${MAIPAI_SHIP_MIGRATIONS_CMD:-}" ]] || git cat-file -e "$sha:backend/src/lib/shipHealth.ts" 2>/dev/null || has_facts=0
  start="$(date +%s)"; log="$data/$start-${sha:0:7}.log"
  # DIRECT-FAST-03: in direct mode only, leave the installer a one-shot request (this exact commit, 15 minutes, read once) to skip the
  # 870 MB data copy. The root helper takes no flags; the installer reads this file (install.sh direct_install_requested). Gated and
  # unset modes write nothing, so the copy is taken as before. Removed again once the helper returns.
  direct_file="${MAIPAI_SHIP_DIRECT_FILE:-$HOME/.config/maipai/ship-direct}"
  if [[ "$ship_mode" == direct ]]; then
    mkdir -p "$(dirname "$direct_file")" && printf '%s %s\n' "$sha" "$(date +%s)" > "$direct_file" && echo "ship.sh: DIRECT: asking the installer to skip the data copy for ${sha:0:7}"
  else
    rm -f "$direct_file"
  fi
  if eval "$sudo_cmd \"$promote\" \"$sha\"" >"$log" 2>&1; then promote_status=0; else promote_status=$?; fi
  rm -f "$direct_file"
  expected_live_tag="$label"
  health_ok() {
    if [[ -n "$health_cmd" ]]; then eval "$health_cmd"; return $?; fi
    refresh_urls
    [[ "$(curl -sS -o /dev/null -w '%{http_code}' "$web_url" 2>/dev/null || true)" == 200 ]] || return 1
    curl -sS "$stack_url" 2>/dev/null | grep -q '"ok":true' || return 1
    if (( has_facts )); then
      after_migrations="$(eval "$migrations_cmd" 2>/dev/null || true)"; [[ "$after_migrations" =~ ^[0-9]+$ ]] && (( after_migrations >= before_migrations )) || return 1
      after_refused="$(eval "$refused_cmd" 2>/dev/null || true)"; [[ "$after_refused" =~ ^[0-9]+$ ]] && (( after_refused <= before_refused )) || return 1
    fi
    [[ "$(cat "$live/.installed-tag" 2>/dev/null || true)" == "$expected_live_tag" ]]
  }
  wait_health() { local deadline=$(( $(date +%s) + health_timeout )); while (( $(date +%s) <= deadline )); do health_ok && return 0; sleep 2; done; return 1; }
  result=shipped
  # The helper exits 64, 75 or 77 when it stopped before the installer started (SHIP-ROLLBACK-02): nothing was changed, so there is nothing to roll back.
  if [[ "$promote_status" == 64 || "$promote_status" == 75 || "$promote_status" == 77 ]]; then
    finish="$(date +%s)"; seconds=$((finish-start)); printf '{"ts":%s,"sha":"%s","label":"%s","before_tag":"%s","result":"aborted_before_install","before_green":%s,"seconds":%s}\n' "$finish" "$sha" "$label" "$before_tag" "$([[ $before_green == 1 ]] && echo true || echo false)" "$seconds" >> "$data/shipped.jsonl"
    echo "ship aborted before the install started; the live hub was not touched and still runs $before_tag. Check the install log at $log, then run the ship again."; exit 1
  fi
  if (( promote_status != 0 )) || ! wait_health; then
    expected_live_tag="$before_tag"
    # Go back to the release that was live when this ship began, never an older one.
    rollback_args="--rollback"; [[ "$before_tag" =~ ^(v[0-9]+\.[0-9]+\.[0-9]+|sha-[0-9a-f]{7})$ ]] && rollback_args="--rollback $before_tag"
    active_data="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("dataDir") or "")' "$lock_path" 2>/dev/null || true)"; [[ -n "$active_data" ]] || active_data="$live/data"
    # An installed root helper older than the repo's takes only a plain --rollback and answers a tag with exit 64 (usage). Then go back to the previous release the plain way.
    rollback_ok=0; rollback_status=0
    eval "$sudo_cmd \"$promote\" $rollback_args" >>"$log" 2>&1 || rollback_status=$?
    if (( rollback_status == 0 )); then rollback_ok=1
    elif [[ "$rollback_args" != "--rollback" ]] && (( rollback_status == 64 )); then eval "$sudo_cmd \"$promote\" --rollback" >>"$log" 2>&1 && rollback_ok=1; fi
    if (( rollback_status == 3 )); then
      result=rollback_refused
      if curl -fsS "$web_url" >/dev/null 2>&1; then answering="answering"; else answering="not answering"; fi
      outcome="Rollback refused: $before_tag cannot open the data as the new version left it, and there is no verified copy from before. $label is left in place; the hub is $answering at $web_url. Read $log, fix forward and ship the fix."
    elif (( rollback_ok )); then
      # The older release may have no facts endpoint.
      has_facts=0
      if wait_health || { if [[ -n "$health_cmd" ]]; then eval "$health_cmd" >/dev/null 2>&1; else curl -fsS "$web_url" >/dev/null 2>&1; fi; }; then
        result=rolled_back; outcome="rolled back to $(cat "$live/.installed-tag" 2>/dev/null || echo "$before_tag"); hub answers (data directory $active_data)"
      else
        result=rollback_failed; outcome="Rolled back to $(cat "$live/.installed-tag" 2>/dev/null || echo "$before_tag"), but the hub is not answering at $web_url (data directory $active_data). Check the install log at $log."
      fi
    else
      result=rollback_failed
      if curl -fsS "$web_url" >/dev/null 2>&1; then answering="answering"; else answering="not answering"; fi
      outcome="Rollback failed. The live hub is $answering at $web_url and uses data directory $active_data. Check the install log at $log."
    fi
    finish="$(date +%s)"; seconds=$((finish-start)); printf '{"ts":%s,"sha":"%s","label":"%s","before_tag":"%s","result":"%s","before_green":%s,"seconds":%s}\n' "$finish" "$sha" "$label" "$before_tag" "$result" "$([[ $before_green == 1 ]] && echo true || echo false)" "$seconds" >> "$data/shipped.jsonl"
    echo "$outcome"; exit 1
  fi
  finish="$(date +%s)"; seconds=$((finish-start)); printf '{"ts":%s,"sha":"%s","label":"%s","before_tag":"%s","result":"shipped","before_green":%s,"seconds":%s}\n' "$finish" "$sha" "$label" "$before_tag" "$([[ $before_green == 1 ]] && echo true || echo false)" "$seconds" >> "$data/shipped.jsonl"
  echo "shipped: $label live ($seconds s)"
  port_note
fi
if (( tag_after )); then
  latest="$(gitnet ls-remote --tags origin 'refs/tags/v[0-9]*' | awk -F/ '{print $NF}' | sed 's/\^{}//' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)"
  [[ -n "$latest" ]] || die "origin has no vX.Y.Z tag to increment; publish the first release tag manually."
  IFS=. read -r major minor patch <<< "${latest#v}"; next="v$major.$minor.$((patch + 1))"
  if gitnet ls-remote --exit-code --tags origin "refs/tags/$next" >/dev/null 2>&1; then die "$next already exists on origin; fetch tags and retry with the next patch version."; fi
  if git show-ref --verify --quiet "refs/tags/$next"; then
    local_sha="$(git rev-parse "$next^{commit}")"
    local_subject="$(git show -s --format=%s "$local_sha")"
    local_date="$(git for-each-ref --format='%(taggerdate:short)' "refs/tags/$next")"
    [[ -n "$local_date" ]] || local_date="$(git show -s --format=%cs "$local_sha")"
    printf 'local tag %s points at %s "%s", tagged %s, not on origin\n' "$next" "${local_sha:0:7}" "$local_subject" "$local_date" >&2
    printf 'git tag -d %s\n' "$next" >&2
    exit 1
  fi
  changelog_section=0
  changelog_version="${next#v}"; changelog_version="${changelog_version//./\\.}"
  if [[ -f CHANGELOG.md ]] && grep -Eq "^## \\[${changelog_version}\\]([[:space:]]|$)" CHANGELOG.md; then changelog_section=1; fi
  notes_file=
  notes_args=
  if (( changelog_section )); then
    echo "notes: changelog section"
  else
    notes_file="$(mktemp "${TMPDIR:-/tmp}/maipai-release-notes.XXXXXX")"
    trap '[[ -z "${notes_file:-}" ]] || rm -f "$notes_file"; release_lock' EXIT
    release_date="$(date +%F)"
    printf 'Release %s, cut from commit %s live on the hub on %s.\n' "$next" "${sha:0:7}" "$release_date" > "$notes_file"
    git log --format='- %s' --first-parent --reverse "$latest..$sha" >> "$notes_file"
    commit_count="$(git rev-list --first-parent --count "$latest..$sha")"
    printf 'notes: %s landed commits\n' "$commit_count"
    printf -v quoted_notes_file '%q' "$notes_file"
    notes_args="--notes-file $quoted_notes_file"
  fi
  git tag -a "$next" -m "$next" "$sha" || die "could not create $next; check local Git tag state."
  gitnet push origin "$next" || die "could not push $next$( ((GITNET_TIMED_OUT)) && echo ' (GitHub did not answer in time)'); check Git access and retry."
  # OPS-04: plain-words note for the Updates page; additive and failure-open (never blocks the ship).
  ( bash "$(dirname "$0")/ship-notes.sh" "$latest" "$next" "$live/docs/releases" ) 2>&1 | tee -a "${log:-/dev/null}" >&2 || true
  publish="${publish_cmd//TAG/$next}"; publish="${publish//NOTES/$notes_args}"; eval "$publish" || die "published tag $next on GitHub, but the latest-release update failed; run the publish command again."
  echo "tagged $next at ${sha:0:7}"
fi
