#!/usr/bin/env bash
# MaiPai Home installer for macOS and Linux. Installs the latest tagged
# release (never `main` - "the hub deploys from the latest release tag,
# not from main, so main can break without breaking the house") into a
# fixed system location, registers it as a background service (launchd
# on macOS, systemd on Linux) so it survives a reboot with no one logged
# in, and starts it. Also installs the MaiPai Stack (docs/dev.md's "The
# Stack inside Home's installer, designed", HOME-STACK-01): the Stack has
# no release or installer of its own (stack/AGENTS.md's own Limits), so
# this installer places it too, compiled locally from a pinned commit
# (STACK_TAG below), as the household's own logged-in account rather
# than this script's own root/system service (the Stack spawns engines
# that need a real GUI session's Metal/GPU access; Home's own service
# stays root, headless-correct, since it needs neither).
#
# Usage: curl -fsSL https://raw.githubusercontent.com/getmaipai/home/main/scripts/install.sh | bash
#        bash scripts/install.sh --dry-run   # see "Dry run" below
#        bash scripts/install.sh --plan recommended|moderate|minimal
#
# Idempotent: re-running upgrades an existing install in place (stop,
# snapshot data/, replace the source tree, keep data/backups untouched,
# restart) - the Stack's own binary is rebuilt from STACK_TAG and its
# service restarted the same way. A run that stopped part way is finished
# by running the same command again. `--rollback` goes back to the
# previous release and the data snapshot taken just before the upgrade.
#
# Ports: MAIPAI_PORT (Home, default 3000) and MAIPAI_STACK_PORT (Stack,
# default 8770) move either one; both are written into Home's service so
# the running app agrees with the installer.
set -euo pipefail

if [ "${1:-}" = "--check" ]; then
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  exec bun --cwd "${script_dir}/../backend" -e 'import { checkInstallPreflight } from "./src/lib/installPreflight.ts"; console.log(JSON.stringify(await checkInstallPreflight(), null, 2));'
fi

REPO="getmaipai/home"
STACK_REPO="getmaipai/stack"
# HOME-STACK-01: the Stack has no release of its own, so this is a
# commit, not a tag - bumped by whoever cuts a Home release, to whatever
# stack commit that release is meant to carry (docs/dev.md's own "What
# Home's release carries" paragraph). Today's value binds Muse Glimmer 30B
# as the chat model above 24 GB (STACK-MUSE-01, owner's rule 2026-10-16)
# on top of vision URL binding and the embed role on the processor, and
# carries the Muse projector pin (VISION-03a), keep-warm (STACK-WARM-01),
# the Instant judge role (INSTANT-02), the Pocket TTS requirements fix and
# the Chatterbox Turbo voice engine (VOICE-STUDIO-01), voices made from a clip with their own temperature and pitch (VOICES-02) and, from 2026-10-21, the optional Qwen3.6-35B-A3B chat model and a chat-model choice that survives a restart (MODEL-SWITCH-01) and the media job that finishes a companion character's clip (CMEDIA-STACK-01). A bump to this line
# must be checked against every one of those: an old value silently rebuilds
# the Stack without them.
STACK_TAG="471d136ecb6ba95d07ef5b7af1fc8830cbf84f3c"
# The Stack at STACK_TAG names its Commons packages in backend/package.json as
# file:../../commons-tags/<package>-<tag>/<package> (core-v0.1.0 and spec-v0.1.136 today). Those
# names are read from that file after the Stack is fetched (stack_commons_deps), so they cannot
# drift from STACK_TAG. What is pinned here is only the digest of GitHub's archive for each tag
# (commons_archive_sha256); the digest is verified before anything is extracted. A Stack bump that
# names a tag with no digest here stops with a message that says which one to add. The same table
# is in scripts/engine-computer/maipai-engine (its update), and a test keeps the two equal.
INSTALL_ROOT_LINUX="/opt/maipai-home"
INSTALL_ROOT_DARWIN="/usr/local/maipai-home"
SERVICE_USER="maipai"
DEFAULT_APP_PORT=3000
APP_PORT="${MAIPAI_PORT:-$DEFAULT_APP_PORT}"
# backend/src/lib/ports.ts is the app's side of these two names.
STACK_PORT_BASE="${MAIPAI_STACK_PORT:-8770}"
UPGRADE_KEEP=2
LOG_ROTATE_MAX_MB=20
ENGINE_STACK_USER=maipai-stack
ENGINE_STACK_ROOT=/opt/maipai-stack
ENGINE_STACK_DATA=/data/stack

log() { printf '%s\n' "$*"; }
# DIRECT-FAST-03: one timestamped line per phase, so the installer log shows where a ship's minutes went.
INSTALL_T0=$(date +%s 2>/dev/null || echo 0)
phase() { printf '[%s +%ss] phase: %s\n' "$(date +%H:%M:%S)" "$(( $(date +%s) - INSTALL_T0 ))" "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

valid_plan() {
  case "$1" in recommended|moderate|minimal) return 0 ;; *) return 1 ;; esac
}

record_setup_plan() {
  local data_dir="$1" requested="$2" dry_run="$3" record="${1}/setup-plan"
  if [ -n "$requested" ]; then
    if [ "$dry_run" = "yes" ]; then
      log "[dry-run] would record setup plan ${requested} in ${record}"
    else
      mkdir -p "$data_dir"
      printf '%s\n' "$requested" > "$record"
      chmod 0600 "$record"
      log "Recorded setup plan ${requested}. The setup wizard will use it after its checks."
    fi
  elif [ -f "$record" ]; then
    log "Keeping the saved setup plan $(cat "$record")."
  fi
}

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    die "this installer registers a system service and must run as root (try: sudo bash install.sh)"
  fi
}

detect_os() {
  case "$(uname -s)" in
    Linux) echo "linux" ;;
    Darwin) echo "darwin" ;;
    *) die "unsupported OS: $(uname -s) - MaiPai Home installs on macOS and Linux only (Windows: see install.ps1)" ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64) echo "x64" ;;
    aarch64|arm64) echo "arm64" ;;
    *) die "unsupported architecture: $(uname -m)" ;;
  esac
}

# GitHub's own public release API, no auth - the org standard's one
# periodic outbound call, mirrored here at install time the same way
# backend/src/lib/updates.ts checks it after install (see
# docs/dev/session-f.md's step 10). A person runs this installer once,
# never in a loop, so no rate limiter is needed at this single call site.
latest_tag() {
  local tag
  # Only Home's own release tags (v0.1.0, v1.2.3-rc1) count. The repo also
  # publishes data releases under other tag names (search-assist-weights-v2
  # was GitHub's "latest" on 2026-10-16), and installing one of those would
  # silently put an old snapshot of Home on the computer. The list is newest
  # first; the first v-tag wins.
  tag=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases?per_page=30" \
    | grep -o '"tag_name": *"[^"]*"' | sed -E 's/.*"tag_name": *"([^"]+)".*/\1/' \
    | grep -m1 -E '^v[0-9]+(\.[0-9]+)*([-.][0-9A-Za-z.-]+)?$' || true)
  [ -n "$tag" ] || die "could not find a published Home release (a v0.1.0-style tag) for ${REPO} yet - there is nothing to install. Cut a release, then run the installer again."
  echo "$tag"
}

# The TypeScript preflight (backend/src/lib/installPreflight.ts, the one
# definition the wizard's checks share). It imports Home's own packages,
# so it can only run once Bun is installed and the fetched backend has its
# dependencies: main() calls it right after build_app(), before the Stack
# build and before any service starts. Earlier versions ran it first, with
# `bun` from PATH and `../backend` next to this script: under `sudo` (a
# reset PATH) or `curl ... | bash` (no script directory) neither exists,
# so every real install died before doing anything.
# mode "installed" (an upgrade or --rollback of a finished install) leaves out
# the disk rows: they size a whole fresh setup, and this runs with the hub
# already stopped. check_plan_disk has checked the room an upgrade needs before
# the stop (2026-12-16: a 209 GB demand stopped an upgrade and its rollback).
# The filter is here, not in the TypeScript, because a rollback runs the older
# release's preflight.
run_install_preflight() {
  local bun_bin="$1" backend_dir="$2" port="$3" mode="${4:-}"
  local preflight_json blockers
  [ -x "$bun_bin" ] || die "Could not check this computer before install: the Bun runtime at ${bun_bin} is missing. Run the installer again."
  [ -d "$backend_dir" ] || die "Could not check this computer before install: ${backend_dir} is missing. Run the installer again."
  preflight_json=$(cd "$backend_dir" && PORT="$port" "$bun_bin" -e 'import { checkInstallPreflight } from "./src/lib/installPreflight.ts"; console.log(JSON.stringify(await checkInstallPreflight()));') \
    || die "Could not check this computer before install. Check that Bun runs (${bun_bin} --version), then run the installer again."
  blockers=$(printf '%s' "$preflight_json" | PREFLIGHT_MODE="$mode" "$bun_bin" -e 'const rows = JSON.parse(await Bun.stdin.text()); const installed = process.env.PREFLIGHT_MODE === "installed"; const blocked = rows.filter((row) => (row.severity === "critical" || row.severity === "error") && !(installed && String(row.id).startsWith("install.disk."))); for (const row of blocked) console.error(`${row.title}: ${row.text} Fix: ${row.fix?.label ?? "Check the system and try again."}`); console.log(blocked.length);')
  [ "$blockers" = "0" ] || die "This computer did not pass the install checks. Follow the fixes above, then run the installer again."
}

# Finds a free TCP port starting at the requested one, so a box that
# already has something on 3000 (or a previous manual run still holding
# it) gets a working install instead of a service that fails to bind.
# Checked with the same tool every platform ships (`curl` to localhost is
# unreliable pre-bind; a raw connect attempt via /dev/tcp is bash-native
# and needs nothing extra installed).
port_in_use() {
  local port="$1"
  (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null && { exec 3>&- 3<&-; return 0; }
  return 1
}

# True when a MaiPai Stack answers its liveness check on this port, so a
# port held by the Stack being upgraded is not mistaken for a stranger's.
stack_answers_on() {
  curl -sf -m 3 "http://127.0.0.1:${1}/healthz" 2>/dev/null | grep -q '"ok":true'
}

# The Stack's port for this install (2026-12-24: a ship moved it to 8771 because the old Stack was still stopping and did not answer in 3 s).
# A Stack answering on its last port keeps it. A port nobody holds is taken: the standard one first, so a Stack that drifted returns to it.
# While the old Stack still holds a port without answering, wait up to MAIPAI_STACK_PORT_WAIT_S (15) before treating the holder as a stranger.
choose_stack_port() {
  local prev="$1" base="$STACK_PORT_BASE" waited=0 limit="${MAIPAI_STACK_PORT_WAIT_S:-15}" poll="${MAIPAI_STACK_PORT_POLL_S:-1}" start now
  start=$(date +%s)
  while :; do
    if valid_port "$prev" && stack_answers_on "$prev"; then echo "$prev"; return 0; fi
    if ! port_in_use "$base"; then echo "$base"; return 0; fi
    if valid_port "$prev" && ! port_in_use "$prev"; then echo "$prev"; return 0; fi
    now=$(date +%s); (( now - start < limit )) || break
    sleep "$poll"
  done
  find_free_port "$base"
}

find_free_port() {
  local port="$1"
  local tries=0
  while port_in_use "$port"; do
    tries=$((tries + 1))
    [ "$tries" -lt 50 ] || die "could not find a free port near ${1} after 50 tries"
    port=$((port + 1))
  done
  echo "$port"
}

valid_port() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

valid_release_tag() {
  printf '%s' "$1" | grep -Eq '^(v[0-9]+(\.[0-9]+)*([-.][0-9A-Za-z.-]+)?|sha-[0-9a-f]{7,40})$'
}

source_mirror_path() {
  local root="${1:-${MAIPAI_INSTALL_ROOT:-${SOURCE_INSTALL_ROOT:-$INSTALL_ROOT_DARWIN}}}"
  echo "${MAIPAI_SOURCE_MIRROR:-$(dirname "$root")/maipai-home-src.git}"
}

ensure_source_mirror() {
  local sha="$1" root="${2:-${MAIPAI_INSTALL_ROOT:-$INSTALL_ROOT_DARWIN}}"
  local mirror remote="${MAIPAI_SOURCE_REMOTE:-https://github.com/${REPO}.git}"
  mirror=$(source_mirror_path "$root")
  if [ ! -d "$mirror" ]; then
    git clone --bare "$remote" "$mirror" >&2 || die "could not create source mirror at ${mirror}. Check Git access, then retry."
  else
    git -C "$mirror" fetch --prune origin '+refs/heads/*:refs/heads/*' >&2 \
      || die "could not refresh source mirror at ${mirror}. Check Git access, then retry."
  fi
  git -C "$mirror" rev-parse --verify "${sha}^{commit}" >/dev/null 2>&1 \
    || die "commit ${sha} was not found in the source mirror. Check the SHA and retry."
  git -C "$mirror" merge-base --is-ancestor "$sha" main \
    || die "commit ${sha} is not on main; land it first."
}

# Everything this installer calls that is not part of a bare macOS or
# Linux. Homebrew is never needed or used. On a Mac these ship with the
# system, so a miss means the Command Line Tools are damaged or absent.
check_required_tools() {
  local os="$1" missing="" tool
  for tool in curl tar rsync unzip df awk sed grep; do
    command -v "$tool" >/dev/null 2>&1 || missing="${missing} ${tool}"
  done
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    missing="${missing} shasum"
  fi
  if [ -n "$missing" ]; then
    if [ "$os" = "darwin" ]; then
      die "these tools are missing from this Mac:${missing}. Install Apple's Command Line Tools: at the Mac's own screen open Terminal, run xcode-select --install, wait for it to finish, then run this installer again."
    fi
    die "these tools are missing from this computer:${missing}. Install them with your package manager (on Ubuntu: sudo apt-get install curl tar rsync unzip coreutils), then run this installer again."
  fi
  if [ "$os" = "darwin" ] && ! xcode-select -p >/dev/null 2>&1; then
    log "Note: Apple's Command Line Tools are not installed. This installer does not need them; if a later step asks for them, run xcode-select --install at the Mac's own screen."
  fi
}

# The Stack is a per-user LaunchAgent and needs a logged-in desktop
# session (GPU access). Over SSH with nobody at the screen there is no
# such session, and install-service would fail with a message about a
# missing domain. Stop first, say why, and give the command to run at
# the Mac itself.
CONSOLE_PROBLEM=""
CONSOLE_FIX_HINT="run the installer again."
check_console_session() {
  local os="$1" user uid
  [ "$os" = "darwin" ] || return 0
  user=$(find_console_user darwin)
  if [ -z "$user" ]; then
    CONSOLE_PROBLEM="Nobody is logged in at this Mac's own screen, and an SSH session does not count. The AI engine needs that desktop session to use the graphics chip. Log in at the Mac (Screen Sharing works), then press Try again."
    log "error: nobody is logged in at this Mac's own screen. An SSH session does not count."
    log "The MaiPai Stack runs as the logged-in person and needs that desktop session to use the GPU."
    log "Fix: sit at the Mac (or use Screen Sharing), log in, then ${CONSOLE_FIX_HINT}"
    return 1
  fi
  uid=$(id -u "$user" 2>/dev/null || true)
  if [ -z "$uid" ] || ! launchctl print "gui/${uid}" >/dev/null 2>&1; then
    CONSOLE_PROBLEM="${user} is the console user but has no desktop session Home can reach (the lock screen counts as logged out). Log in as ${user} at the Mac's own screen, then press Try again."
    log "error: ${user} is the console user but has no desktop session that this installer can reach."
    log "Fix: log in as ${user} at the Mac's own screen (the lock screen counts as logged out), then ${CONSOLE_FIX_HINT}"
    return 1
  fi
}

# Runs a command as the console user. On macOS it joins that user's
# login session first (launchctl asuser), which is what lets the Stack
# register its LaunchAgent in gui/<uid>. Arguments after the user are
# env-style: NAME=value pairs, then the program.
run_as_console_user() {
  local os="$1" user="$2" uid home
  shift 2
  if [ "$os" = "darwin" ]; then
    uid=$(id -u "$user") || return 1
    home=$(dscl . -read "/Users/${user}" NFSHomeDirectory 2>/dev/null | awk '{print $2}')
    [ -n "$home" ] || home="/Users/${user}"
    # launchctl asuser needs root; the installer already is, the
    # uninstaller is not.
    local elevate=""
    [ "$(id -u)" -eq 0 ] || elevate=sudo
    $elevate launchctl asuser "$uid" sudo -u "$user" env "HOME=${home}" "$@"
  else
    sudo -u "$user" env "$@"
  fi
}

# Opens the finished install's address in the person's default browser.
# macOS: the installer is root, so open it as the console user inside
# their login session. Linux: only with a desktop session (DISPLAY or
# WAYLAND_DISPLAY) and xdg-open. Only on a first install (no prior tag) and
# never when MAIPAI_NO_BROWSER is yes, 1 or true. Never fails the install.
open_setup_page() {
  local os="$1" url="$2" dry_run="${3:-no}" prior_tag="${4:-}" user skip=""
  case "${MAIPAI_NO_BROWSER:-}" in
    yes|1|true) skip="MAIPAI_NO_BROWSER is set" ;;
    *) [ -z "$prior_tag" ] || skip="this is an update (set nothing; it only opens on a first install)" ;;
  esac
  if [ -n "$skip" ]; then
    if [ "$dry_run" = "yes" ]; then
      log "[dry-run] would not open a browser: ${skip}"
    else
      log "Not opening a browser: ${skip}."
    fi
    return 0
  fi
  user=$(find_console_user "$os" 2>/dev/null || true)
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] would open ${url} in the default browser as ${user:-<no console user found>}"
    return 0
  fi
  [ -n "$user" ] || return 0
  if [ "$os" = "darwin" ]; then
    run_as_console_user darwin "$user" open "$url" >/dev/null 2>&1 \
      || log "Could not open the browser for you. Open the address below by hand."
  elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    run_as_console_user linux "$user" "DISPLAY=${DISPLAY:-}" "WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-}" xdg-open "$url" >/dev/null 2>&1 \
      || log "Could not open the browser for you. Open the address below by hand."
  fi
  return 0
}

# Free disk the installer needs (INSTALL-DISK-01). One table holds every size:
# shared/diskPlan.json, a copy of the Stack's docs/disk-plan.json, built from
# the pins' byte counts and measured install sizes. Its "installer" block has
# one line per figure, so this script reads it without a JSON tool:
#   "p64.required_free_bytes": N   Home, the AI engine and its models for the
#                                  plan's default setup: the installed size,
#                                  20 percent more, and the space an install
#                                  needs while it runs.
#   "p64.home_required_free_bytes", "p64.ai_required_free_bytes": the two parts.
# The tier is the plan level (--plan, default recommended) capped by what this
# computer's memory can run. Each folder is checked on its own disk, so a data
# folder on another disk is judged by that disk, and folders that share a disk
# add up. Low headroom warns; a shortfall stops the install before any change.
DATA_RESERVE_BYTES=2147483648   # Home's own records; mirrors DATA_RESERVE_BYTES in shared/diskPlanMath.ts
GIB_BYTES=1073741824

nearest_existing_dir() {
  local p="$1"
  while [ ! -d "$p" ] && [ "$p" != "/" ] && [ "$p" != "." ]; do p=$(dirname "$p"); done
  echo "$p"
}

free_gb_at() {
  df -Pk "$(nearest_existing_dir "$1")" 2>/dev/null | awk 'NR==2 {printf "%d", $4/1048576}'
}

free_bytes_at() {
  df -Pk "$(nearest_existing_dir "$1")" 2>/dev/null | awk 'NR==2 {printf "%.0f", $4*1024}'
}

# The disk a folder is on: the filesystem and where it is mounted.
volume_id_at() {
  df -Pk "$(nearest_existing_dir "$1")" 2>/dev/null | awk 'NR==2 {print $1 "|" $6}'
}

# A byte count as the figure a person reads: whole GB from 10 up, one decimal
# below. "up" rounds a need up and "down" rounds free space down, so the
# sentence never promises room that is not there.
gb_text() {
  awk -v b="$1" -v mode="$2" 'BEGIN { g = b / 1073741824; if (g >= 10) { v = (mode == "up") ? int(g) + (g > int(g)) : int(g); printf "%d", v } else { t = g * 10; v = (mode == "up") ? int(t) + (t > int(t)) : int(t); printf "%.1f", v / 10 } }'
}

check_disk_space() {
  local root="$1" need="$2" what="${3:-Home}" free
  free=$(free_gb_at "$root")
  [ -n "$free" ] || { log "Could not read the free disk space for ${root}; continuing."; return 0; }
  if [ "$free" -lt "$need" ]; then
    DISK_PROBLEM="This computer has ${free} GB free where ${root} lives, and ${what} needs ${need} GB. Free up space (empty the Trash, remove large files), then try again."
    log "error: not enough free disk space: ${DISK_PROBLEM}"
    return 1
  fi
  log "Disk space: ${free} GB free, ${need} GB needed for ${what}."
}

# Whole GiB of memory the AI can use: a Mac's total (its memory is shared with
# the graphics), otherwise an NVIDIA card's. Empty when it cannot be read.
machine_memory_gb() {
  local os="$1" bytes mib
  if [ "$os" = "darwin" ]; then
    bytes=$(sysctl -n hw.memsize 2>/dev/null || true)
    [ -n "$bytes" ] && echo $(( (bytes + GIB_BYTES / 2) / GIB_BYTES ))
  elif command -v nvidia-smi >/dev/null 2>&1; then
    mib=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | awk '{s += $1} END {if (s > 0) printf "%d", s}')
    [ -n "$mib" ] && echo $(( (mib + 512) / 1024 ))
  fi
  return 0
}

# The tier a computer with this much memory reaches; the smallest when it is
# below it or unknown (the setup wizard says whether the AI can run at all).
tier_for_memory_gb() {
  local gb="${1:-0}"
  if [ "$gb" -ge 128 ]; then echo p128
  elif [ "$gb" -ge 64 ]; then echo p64
  elif [ "$gb" -ge 32 ]; then echo p32
  else echo p16
  fi
}

# The tier a plan level installs: the level's own tier, never more than the
# computer can run (Recommended on a 64 GB Mac is the p64 plan).
tier_for_level() {
  local level="$1" machine="$2" cap rank_cap rank_machine
  case "$level" in minimal) cap=p16 ;; moderate) cap=p32 ;; *) cap=p128 ;; esac
  case "$cap" in p16) rank_cap=1 ;; p32) rank_cap=2 ;; p64) rank_cap=3 ;; *) rank_cap=4 ;; esac
  case "$machine" in p16) rank_machine=1 ;; p32) rank_machine=2 ;; p64) rank_machine=3 ;; *) rank_machine=4 ;; esac
  if [ "$rank_cap" -lt "$rank_machine" ]; then echo "$cap"; else echo "$machine"; fi
}

# One figure from the table's installer block, or nothing.
disk_plan_value() {
  local file="$1" key="$2" escaped
  escaped=$(printf '%s' "$key" | sed 's/\./\\./g')
  sed -n "s/.*\"${escaped}\": *\([0-9][0-9]*\).*/\1/p" "$file" | head -1
}

# Puts the table for a release in a file and prints its path. The release tag
# is tried first, then main (a release cut before the table existed has none);
# MAIPAI_DISK_PLAN_FILE names a local copy (tests, an offline install).
fetch_disk_plan() {
  local tag="$1" dest
  if [ -n "${MAIPAI_DISK_PLAN_FILE:-}" ]; then
    [ -r "$MAIPAI_DISK_PLAN_FILE" ] && echo "$MAIPAI_DISK_PLAN_FILE"
    return 0
  fi
  dest=$(mktemp "${TMPDIR:-/tmp}/maipai-disk-plan.XXXXXX") || return 0
  if curl -fsSL --max-time 20 "https://raw.githubusercontent.com/${REPO}/${tag}/shared/diskPlan.json" -o "$dest" 2>/dev/null \
    || curl -fsSL --max-time 20 "https://raw.githubusercontent.com/${REPO}/main/shared/diskPlan.json" -o "$dest" 2>/dev/null; then
    echo "$dest"
  else
    rm -f "$dest"
  fi
  return 0
}

# Checks the disks against the plan. scope "full": Home, the AI engine and its
# models for the plan level (a fresh install). scope "home": Home and the AI
# engine program only (an upgrade, or the wizard's engine step), because the
# models are already there or the wizard sizes them itself. Sets DISK_PROBLEM
# and returns 1 on a shortfall; warns and returns 0 when headroom is low.
check_plan_disk() {
  local plan_file="$1" level="$2" scope="$3" os="$4" root="$5"
  local memory tier machine_tier headroom what
  memory=$(machine_memory_gb "$os")
  machine_tier=$(tier_for_memory_gb "$memory")
  tier=$(tier_for_level "$level" "$machine_tier")
  headroom=$(disk_plan_value "$plan_file" "headroom_warn_bytes")
  : "${headroom:=5368709120}"
  local home_need ai_need total_need
  home_need=$(disk_plan_value "$plan_file" "${tier}.home_required_free_bytes")
  ai_need=$(disk_plan_value "$plan_file" "${tier}.ai_required_free_bytes")
  total_need=$(disk_plan_value "$plan_file" "${tier}.required_free_bytes")
  if [ -z "$home_need" ] || [ -z "$ai_need" ] || [ -z "$total_need" ]; then
    log "Could not read the disk sizes for the ${tier} plan; the setup wizard checks the disk again before it downloads."
    return 0
  fi
  if [ "$scope" = "home" ]; then what="Home and the AI engine"; else what="the ${level} setup"; fi

  # The folders and the disk each is on. Folders on one disk are asked for the sum.
  local data_dir="${MAIPAI_DATA_DIR:-${root}/data}" ai_dir="${STACK_DATA_DIR:-${root}/stack/data}"
  local slots=0 i sid skinds sfree
  local kind path vid vfree
  for kind in home data ai; do
    case "$kind" in home) path="$root" ;; data) path="$data_dir" ;; *) path="$ai_dir" ;; esac
    [ "$scope" = "home" ] && [ "$kind" != "home" ] && continue
    vid=$(volume_id_at "$path"); vfree=$(free_bytes_at "$path")
    [ -n "$vid" ] && [ -n "$vfree" ] || { log "Could not read the free disk space for ${path}; continuing."; continue; }
    i=1; local merged="no"
    while [ "$i" -le "$slots" ]; do
      eval "sid=\$SLOT${i}_ID"
      if [ "$sid" = "$vid" ]; then
        eval "SLOT${i}_KINDS=\"\$SLOT${i}_KINDS ${kind}\""
        eval "sfree=\$SLOT${i}_FREE"
        [ "$vfree" -lt "$sfree" ] && eval "SLOT${i}_FREE=$vfree"
        merged="yes"; break
      fi
      i=$((i + 1))
    done
    if [ "$merged" = "no" ]; then
      slots=$((slots + 1))
      eval "SLOT${slots}_ID=\"$vid\"; SLOT${slots}_FREE=$vfree; SLOT${slots}_KINDS=\"$kind\""
    fi
  done

  local state="green" worst_need=0 worst_free=0 need
  i=1
  while [ "$i" -le "$slots" ]; do
    eval "skinds=\$SLOT${i}_KINDS; sfree=\$SLOT${i}_FREE"
    need=0
    case " $skinds " in
      *" home "*"ai "*|*" ai "*" home "*) need=$total_need ;;
      *" home "*) need=$home_need ;;
      *" ai "*) need=$ai_need ;;
    esac
    case " $skinds " in *" data "*) need=$((need + DATA_RESERVE_BYTES)) ;; esac
    if [ "$sfree" -lt "$need" ]; then
      state="red"; worst_need=$need; worst_free=$sfree; break
    elif [ "$sfree" -lt $((need + headroom)) ] && [ "$state" = "green" ]; then
      state="amber"; worst_need=$need; worst_free=$sfree
    fi
    if [ "$state" = "green" ]; then worst_need=$need; worst_free=$sfree; fi
    i=$((i + 1))
  done
  [ "$slots" -gt 0 ] || return 0

  if [ "$state" = "red" ]; then
    DISK_PROBLEM="This computer needs about $(gb_text "$worst_need" up) GB free for ${what}; it has $(gb_text "$worst_free" down) GB. Free up space (empty the Trash, remove large files), or choose a smaller plan with --plan moderate or --plan minimal. Then run the installer again."
    log "error: not enough free disk space: ${DISK_PROBLEM}"
    return 1
  fi
  if [ "$state" = "amber" ]; then
    log "Warning: disk space is tight. ${what} needs about $(gb_text "$worst_need" up) GB and this computer has $(gb_text "$worst_free" down) GB free. Your chats, pictures and updates need room too."
  else
    log "Disk space: $(gb_text "$worst_free" down) GB free, about $(gb_text "$worst_need" up) GB needed for ${what} (the ${tier} plan)."
  fi
  return 0
}

# The plan level the disk check uses: --plan or MAIPAI_PLAN, else the one an
# earlier run saved, else Recommended (the installer's default).
disk_check_level() {
  local requested="$1" root="$2" saved
  if [ -n "$requested" ]; then echo "$requested"; return 0; fi
  saved=$(cat "${root}/data/setup-plan" 2>/dev/null || true)
  if valid_plan "$saved"; then echo "$saved"; else echo recommended; fi
}

# The table for a disk check: the copy in an installed Home when it has one,
# otherwise the release's (fetch_disk_plan).
disk_plan_file_for() {
  local root="$1" tag="$2"
  if [ -r "${root}/shared/diskPlan.json" ]; then echo "${root}/shared/diskPlan.json"; else fetch_disk_plan "$tag"; fi
}

# macOS only. A downloaded binary carries the quarantine flag and an
# unsigned one is killed on Apple Silicon. curl and tar do not set the
# flag, but a browser-downloaded copy of this folder would, so clear it,
# then make sure each executable has a valid signature (ad-hoc is enough).
clear_quarantine_and_sign() {
  local os="$1" dir="$2" bin
  shift 2
  [ "$os" = "darwin" ] || return 0
  if command -v xattr >/dev/null 2>&1; then
    if [ "${INSTALL_DEPS_REUSE:-no}" = "yes" ] || [ "${INSTALL_QUARANTINE_LIGHT:-no}" = "yes" ]; then
      # DIRECT-FAST-08: a direct install walks only what the release brings. The walk over the whole install root took about 44 s on the
      # 2026-11-12 ships (the Stack folder alone is 637k files, 450 GB of models; 13 data.rolled-back-* copies sit beside it); none of
      # that comes from this run's download, and kept or removed dependencies (2.6 GB, 5.6 s) are not walked either.
      local entry
      for entry in "$dir"/* "$dir"/.[!.]*; do
        [ -e "$entry" ] || continue
        case "$(basename "$entry")" in node_modules|.deno|.coding|.bot-host|.bun|data|data.rolled-back-*|backups|received-backups|upgrade-backups|data-scratch) continue ;; esac
        # The Stack folder is skipped only when it stays as it is (STACK_KEEP=yes); a rebuilt Stack is cleared again by install_stack_service.
        [ "$(basename "$entry")" != "stack" ] || [ "${STACK_KEEP:-no}" != "yes" ] || continue
        xattr -dr com.apple.quarantine "$entry" 2>/dev/null || true
      done
    else
      xattr -dr com.apple.quarantine "$dir" 2>/dev/null || true
    fi
  fi
  command -v codesign >/dev/null 2>&1 || return 0
  for bin in "$@"; do
    [ -x "$bin" ] || continue
    if ! codesign --verify "$bin" >/dev/null 2>&1; then
      codesign --force --sign - "$bin" >/dev/null 2>&1 \
        || log "Could not sign ${bin}. If macOS blocks it, open System Settings, Privacy and Security, and choose Allow Anyway."
    fi
  done
}

# Polls one URL until it answers. Home answers / (the app), the Stack
# answers /healthz. HEALTH_TRIES overrides the count (half a second each).
wait_for_url() {
  local url="$1" label="$2" max_tries="${3:-60}" tries=0
  [ -n "${HEALTH_TRIES:-}" ] && max_tries="$HEALTH_TRIES"
  # -m 5: a server that accepts the connection but never answers (the Stack held by a macOS permission prompt, 2026-11-29) must not hang this loop.
  while ! curl -sf -m 5 -o /dev/null "$url" 2>/dev/null; do
    tries=$((tries + 1))
    if [ "$tries" -ge "$max_tries" ]; then
      log "${label} did not answer at ${url} in time."
      return 1
    fi
    sleep 0.5
  done
  log "${label} is answering at ${url}"
}

# The port a previous install used, read back from its service file, so
# an upgrade keeps the address people bookmarked.
previous_home_port() {
  local os="$1" port=""
  if [ "$os" = "darwin" ]; then
    port=$(sed -n 's#.*<key>PORT</key><string>\([0-9]*\)</string>.*#\1#p' "${HOME_PLIST:-/Library/LaunchDaemons/com.maipai.home.plist}" 2>/dev/null | head -n1)
  else
    port=$(sed -n 's#^Environment=PORT=\([0-9]*\)$#\1#p' "${HOME_UNIT:-/etc/systemd/system/maipai-home.service}" 2>/dev/null | head -n1)
  fi
  if valid_port "$port"; then echo "$port"; fi
  return 0
}

# Prints a short note about what happens after a restart. Home is a
# LaunchDaemon and starts by itself. The Stack is a per-user agent and
# starts when that person logs in.
print_reboot_note() {
  local os="$1" auto="" vault=""
  if [ "$os" = "darwin" ]; then
    log "After a restart: Home starts by itself. The MaiPai Stack starts when the Mac's user logs in."
    auto=$(defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser 2>/dev/null || true)
    vault=$(fdesetup status 2>/dev/null || true)
    if [ -z "$auto" ]; then
      log "To make that automatic, turn on automatic login: System Settings, Users and Groups, Automatic login."
    fi
    case "$vault" in *"is On"*) log "FileVault is on, which blocks automatic login. After a restart someone must log in once at the Mac for the Stack to start." ;; esac
  else
    log "After a restart: Home and the Stack both start by themselves."
  fi
}

# ---- Upgrade safety: markers, data snapshot, rollback ----
read_marker() { if [ -f "$1" ]; then tr -d '[:space:]' < "$1"; fi; }

# Written as soon as the data copy exists, not with the final markers: an upgrade that dies part way
# never reaches the final markers, and --rollback would otherwise go to an older, stale version.
record_previous_tag() {
  local root="$1" installed="$2" target="$3"
  if [ -n "$installed" ] && [ "$installed" != "$target" ]; then printf '%s\n' "$installed" > "${root}/.previous-tag"; fi
}

# DIRECT-FAST-03 (2026-11-12): in direct mode (data is disposable) ship.sh skips the pre-upgrade data copy (870 MB, tens of seconds).
# The root helper takes no flags and sudo resets the environment, so ship.sh leaves a one-shot request in the console user's own
# ~/.config/maipai/ship-direct: "<full commit sha> <epoch seconds>". It is honored only for that exact commit, for 15 minutes, once
# (it is deleted when read), and only when the file belongs to the console user. --skip-data-snapshot does the same by hand. Gated mode
# never writes the file, so the copy stays. A rollback after a skipped copy leaves the data as it is (restore_snapshot reads .snapshot-skipped).
direct_install_requested() {
  local sha="$1" user home f line want at now
  [ -n "$sha" ] || return 1
  user="${SUDO_USER:-}"; [ -n "$user" ] && [ "$user" != root ] || return 1
  home=$(dscl . -read "/Users/${user}" NFSHomeDirectory 2>/dev/null | awk '{print $2}')
  [ -n "$home" ] || home=$(eval echo "~${user}" 2>/dev/null || true)
  f="${MAIPAI_SHIP_DIRECT_FILE:-${home}/.config/maipai/ship-direct}"
  [ -f "$f" ] && [ ! -L "$f" ] || return 1
  [ "$(stat -f '%Su' "$f" 2>/dev/null || stat -c '%U' "$f" 2>/dev/null)" = "$user" ] || return 1
  read -r want at < "$f" || true
  rm -f "$f"
  now=$(date +%s)
  [ "$want" = "$sha" ] && printf '%s' "$at" | grep -Eq '^[0-9]+$' && [ $(( now - at )) -ge 0 ] && [ $(( now - at )) -le 900 ]
}

# DIRECT-FAST-04 (2026-11-12): dependencies are kept between direct-mode ships when nothing that decides them changed. The hash covers
# bun.lock, the root, backend and frontend package.json, the Bun version and the platform; ${root}/.deps-hash holds the hash of the install
# that produced the node_modules now on disk. Equal hash plus all three node_modules folders present: they are verified (bun install
# --frozen-lockfile) instead of removed and installed again. Any difference or any failure runs the full fresh install (2026-10-30 rule).
sha256_stdin() { if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}'; else shasum -a 256 | awk '{print $1}'; fi; }
deps_hash() {
  local root="$1" bun_bin="$2" os="$3" arch="$4" f
  { for f in bun.lock package.json backend/package.json frontend/package.json; do printf '== %s\n' "$f"; cat "${root}/${f}" 2>/dev/null || true; done
    "$bun_bin" --version 2>/dev/null; printf '%s %s\n' "$os" "$arch"; } | sha256_stdin
}
deps_reusable() {
  local root="$1" bun_bin="$2" os="$3" arch="$4" want
  want=$(read_marker "${root}/.deps-hash")
  [ -n "$want" ] && [ "$want" = "$(deps_hash "$root" "$bun_bin" "$os" "$arch")" ] \
    && [ -d "${root}/node_modules" ] && [ -d "${root}/backend/node_modules" ] && [ -d "${root}/frontend/node_modules" ]
}

snapshot_data() {
  local root="$1" from_tag="$2" ts dest d skipped_text skip_args=() prune_paths=() skipped=()
  # These folders are downloaded again on demand and would make the copy take an hour.
  local SNAPSHOT_SKIP_DIRS=(reference models deno sidecars cache tmp engines)
  [ -d "${root}/data" ] || return 0
  ts=$(date +%Y%m%d-%H%M%S)
  dest="${root}/upgrade-backups/${ts}-from-${from_tag:-unknown}"
  mkdir -p "$dest" || return 1
  chmod 0700 "${root}/upgrade-backups" "$dest" 2>/dev/null || true
  # The hub is down while this runs, so the copy is bounded (SHIP-BACKUP-01, after the 2026-10-30 ship held the hub down 40 minutes
  # gzipping a 120 GB data folder). Three limits: any file over MAIPAI_SNAPSHOT_SKIP_MIN (512 MB) is left out, regenerable bulk folders
  # (engines, models, caches) are left out, and if the rest is still over MAIPAI_SNAPSHOT_MAX_MB (4096) the biggest files go until it fits.
  # The copy is a plain tar (no gzip: the database is the bulk and compressing it costs more time than disk). Everything left out is
  # listed in excluded.txt so a rollback puts it back from the data that was set aside.
  for d in "${SNAPSHOT_SKIP_DIRS[@]}"; do
    skip_args+=(--exclude="data/${d}")
    prune_paths+=(-o -path "data/${d}")
    if [ -d "${root}/data/${d}" ]; then skipped+=("$d"); fi
  done
  if [ "${#skipped[@]}" -gt 0 ]; then
    printf -v skipped_text '%s, ' "${skipped[@]}"
    log "Skipped in the data copy (downloaded again when needed): ${skipped_text%, }"
  fi
  ( cd "$root" && find data \( -path 'data/logs' "${prune_paths[@]}" \) -prune -o -type f ! -path 'data/hub.db*' -size "+${MAIPAI_SNAPSHOT_SKIP_MIN:-512M}" -print 2>/dev/null ) > "${dest}/excluded.txt" || : > "${dest}/excluded.txt"
  ( cd "$root" && for d in data/engines data/models data/cache; do [ -e "$d" ] && echo "$d"; done; true ) >> "${dest}/excluded.txt"
  # Still over the budget: leave out the biggest remaining files until what is left fits.
  ( cd "$root" && find data \( -path 'data/logs' "${prune_paths[@]}" \) -prune -o -type f -exec du -k {} + 2>/dev/null ) \
    | awk -F'\t' -v budget="$(( ${MAIPAI_SNAPSHOT_MAX_MB:-4096} * 1024 ))" -v skip="${dest}/excluded.txt" '
        BEGIN { while ((getline line < skip) > 0) out[line] = 1 }
        !($2 in out) { total += $1; if ($2 !~ /^data\/hub\.db/) kb[$2] = $1 }
        END { while (total > budget) { big = ""; for (f in kb) if (big == "" || kb[f] > kb[big]) big = f; if (big == "") break; print big; total -= kb[big]; delete kb[big] } }' >> "${dest}/excluded.txt" || true
  if ! tar -cf "${dest}/data.tar" --exclude='data/logs' "${skip_args[@]}" -X "${dest}/excluded.txt" -C "$root" data; then
    rm -rf "$dest"
    return 1
  fi
  log "Saved a copy of your data to ${dest}/data.tar"
  prune_snapshots "${root}/upgrade-backups"
}

prune_snapshots() {
  local dir="$1" entries=() line count i
  while IFS= read -r line; do entries+=("$line"); done < <(ls -1 "$dir" 2>/dev/null | sort)
  count=${#entries[@]}
  i=0
  while [ $((count - i)) -gt "$UPGRADE_KEEP" ]; do
    rm -rf "${dir:?}/${entries[$i]}"
    i=$((i + 1))
  done
}

# Keep only the newest rollback data copies. Names are installer timestamps,
# so lexical order is chronological; only real directories are eligible.
prune_rolled_back_copies() {
  local root="$1" keep="${2:-2}" entry name count i
  [[ "$keep" =~ ^[0-9]+$ ]] || keep=2
  local entries=() sorted=()
  for entry in "$root"/data.rolled-back-*; do
    [ -d "$entry" ] && [ ! -L "$entry" ] || continue
    name=${entry##*/}
    [[ "$name" =~ ^data\.rolled-back-[0-9-]+$ ]] || continue
    entries+=("$name")
  done
  [ "${#entries[@]}" -gt 0 ] || return 0
  while IFS= read -r name; do sorted+=("$name"); done < <(printf '%s\n' "${entries[@]}" | sort)
  count=${#sorted[@]}; i=0
  while [ $((count - i)) -gt "$keep" ]; do
    if ! rm -rf -- "${root:?}/${sorted[$i]}"; then log "Could not remove old rollback copy ${root}/${sorted[$i]}"; fi
    i=$((i + 1))
  done
}

# The newest snapshot taken while upgrading away from <tag>.
find_snapshot() {
  local root="$1" tag="$2"
  ls -1 "${root}/upgrade-backups" 2>/dev/null | sort | grep -- "-from-${tag}\$" | tail -n1 || true
}

restore_snapshot() {
  local root="$1" tag="$2" snap ts d
  local SNAPSHOT_SKIP_DIRS=(reference models deno sidecars cache tmp engines)
  if [ -n "$(read_marker "${root}/.snapshot-skipped")" ] && [ "$(read_marker "${root}/.snapshot-skipped")" = "$tag" ]; then
    log "No data copy was taken for the upgrade from ${tag} (direct mode), so the data stays as it is."
    return 0
  fi
  snap=$(find_snapshot "$root" "$tag")
  [ -n "$snap" ] || { log "There is no saved data copy from ${tag}, so the data stays as it is."; return 0; }
  ts=$(date +%Y%m%d-%H%M%S)
  if [ -d "${root}/data" ]; then
    mv "${root}/data" "${root}/data.rolled-back-${ts}" || return 1
    log "Your newer data was kept at ${root}/data.rolled-back-${ts}"
  fi
  # Copies from before SHIP-BACKUP-01 are gzipped data.tar.gz; newer ones are a plain data.tar.
  if [ -f "${root}/upgrade-backups/${snap}/data.tar" ]; then tar -xf "${root}/upgrade-backups/${snap}/data.tar" -C "$root" || return 1
  else tar -xzf "${root}/upgrade-backups/${snap}/data.tar.gz" -C "$root" || return 1; fi
  for d in "${SNAPSHOT_SKIP_DIRS[@]}"; do
    if [ -d "${root}/data.rolled-back-${ts}/${d}" ] && [ ! -e "${root}/data/${d}" ]; then
      mv "${root}/data.rolled-back-${ts}/${d}" "${root}/data/${d}" || return 1
      log "Kept ${d} from the newer data"
    fi
  done
  # The big downloaded files were not in the copy; they come back from the data that was set aside.
  if [ -s "${root}/upgrade-backups/${snap}/excluded.txt" ] && [ -d "${root}/data.rolled-back-${ts}" ]; then
    while IFS= read -r rel; do
      [ -n "$rel" ] && [ -e "${root}/data.rolled-back-${ts}/${rel#data/}" ] || continue
      mkdir -p "$(dirname "${root}/${rel}")" && mv "${root}/data.rolled-back-${ts}/${rel#data/}" "${root}/${rel}"
    done < "${root}/upgrade-backups/${snap}/excluded.txt"
  fi
  log "Restored your data from ${snap}"
}

# SHIP-FIX-2 (2026-12-16): a rollback put schema-185 code over a schema-187 database, which refuses to open it. A rollback across a
# migration restores a copy proven to fit the older release, or changes nothing; an upgrade that carries a migration always takes the copy.
# Prints "<schema version> <migration count>" of a release; fails when it cannot be read.
release_schema() {
  local tag="$1" root="$2" tmp="" mirror src version count
  local file=backend/src/db/schema-version.ts journal=backend/src/db/migrations/meta/_journal.json
  tmp=$(mktemp -d) || return 1
  if [[ "$tag" == sha-* ]]; then
    mirror=$(source_mirror_path "$root")
    [ -d "$mirror" ] || (ensure_source_mirror "${tag#sha-}" "$root") >&2 || true
    mkdir -p "$tmp/$(dirname "$journal")"
    git -C "$mirror" show "${tag#sha-}:${file}" > "$tmp/$file" 2>/dev/null || true
    git -C "$mirror" show "${tag#sha-}:${journal}" > "$tmp/$journal" 2>/dev/null || true
    src="$tmp"
  else
    src="$tmp/src"
    (fetch_release_source "$tag" "$src") >&2 || true
  fi
  version=$(sed -n 's/^export const CURRENT_SCHEMA_VERSION = \([0-9]*\);.*/\1/p' "$src/$file" 2>/dev/null | head -n1)
  count=$(grep -o '"tag"' "$src/$journal" 2>/dev/null | wc -l | tr -d ' ')
  rm -rf "$tmp"
  [ -n "$version" ] || return 1
  echo "$version ${count:-0}"
}
# The same two numbers for a database file.
# One value from a database: sqlite3 when the computer has it (a Mac does), else the install's own Bun.
database_value() {
  local db="$1" sql="$2" bun="${3:-}"
  if command -v sqlite3 >/dev/null 2>&1; then sqlite3 "$db" "$sql" 2>/dev/null; return; fi
  [ -x "$bun" ] || return 1
  "$bun" -e 'import { Database } from "bun:sqlite"; const row = new Database(process.argv[1]).query(process.argv[2]).get(); console.log(Object.values(row)[0]);' "$db" "$sql" 2>/dev/null
}
database_schema() {
  local db="$1" bun="${2:-}" version count
  version=$(database_value "$db" 'PRAGMA user_version' "$bun") || return 1
  count=$(database_value "$db" 'select count(*) from __drizzle_migrations' "$bun" || echo 0)
  [[ "$version" =~ ^[0-9]+$ && "$count" =~ ^[0-9]+$ ]] || return 1
  echo "$version $count"
}
# 0: the database is newer than the release ("upgrade": the release is newer than the database); 1: not; 2: cannot tell.
schema_differs() {
  local root="$1" tag="$2" direction="${3:-rollback}" have want hv hm wv wm
  [ -f "${root}/data/hub.db" ] || return 1
  have=$(database_schema "${root}/data/hub.db" "${root}/.bun/bin/bun") || return 2
  want=$(release_schema "$tag" "$root") || return 2
  read -r hv hm <<< "$have"; read -r wv wm <<< "$want"
  if [ "$direction" = "upgrade" ]; then
    [ "$wv" -gt "$hv" ] || [ "$wm" -gt "$hm" ]
  else
    [ "$hv" -gt "$wv" ] || { [ "$wm" -gt 0 ] && [ "$hm" -gt "$wm" ]; }
  fi
}
# True when the copy taken from <tag> holds a sound database that <tag> can open.
verified_snapshot() {
  local root="$1" tag="$2" want have hv hm wv wm
  [ "$(read_marker "${root}/.snapshot-skipped")" != "$tag" ] || return 1
  [ -n "$(find_snapshot "$root" "$tag")" ] || return 1
  want=$(release_schema "$tag" "$root") || return 1
  have=$(snapshot_schema "$root" "$tag") || return 1
  read -r hv hm <<< "$have"; read -r wv wm <<< "$want"
  [ "$hv" -le "$wv" ] && { [ "$wm" -eq 0 ] || [ "$hm" -le "$wm" ]; }
}
# "<schema version> <migration count>" of the newest copy taken from <tag>, only when its database opens and passes the integrity check.
snapshot_schema() {
  local root="$1" tag="$2" snap tmp tarfile have="" ok=1
  snap=$(find_snapshot "$root" "$tag")
  [ -n "$snap" ] || return 1
  tarfile="${root}/upgrade-backups/${snap}/data.tar"
  [ -f "$tarfile" ] || tarfile="${tarfile}.gz"
  tmp=$(mktemp -d "${root}/upgrade-backups/.verify.XXXXXX") || return 1
  if tar -xf "$tarfile" -C "$tmp" data/hub.db 2>/dev/null; then
    tar -xf "$tarfile" -C "$tmp" data/hub.db-wal 2>/dev/null || true
    if [ "$(database_value "$tmp/data/hub.db" 'PRAGMA integrity_check' "${root}/.bun/bin/bun")" = "ok" ] && have=$(database_schema "$tmp/data/hub.db" "${root}/.bun/bin/bun"); then ok=0; fi
  fi
  rm -rf "$tmp"
  [ "$ok" = 0 ] && echo "$have"
}
# Runs before anything is stopped. Exit 3 (ship.sh reads it) means refused: nothing was changed.
rollback_guard() {
  local root="$1" tag="$2" status=0
  schema_differs "$root" "$tag" || status=$?
  [ "$status" -ne 1 ] || return 0
  if [ "$status" -eq 0 ] && verified_snapshot "$root" "$tag"; then
    ROLLBACK_CROSSES="yes"
    return 0
  fi
  log "Rollback refused: ${tag} cannot open the data as it is now, and there is no verified copy of the data from before the upgrade. The newer version is left in place and nothing was changed. Fix the newer version and install it again."
  exit 3
}

# SHIP-FIX-3 (2026-12-16): placeholders left behind held 3000 and 3001. Only this install's own, matched by its full script path.
stop_stale_progress_servers() {
  local root="$1" pid
  for pid in $(ps -axww -o pid=,command= 2>/dev/null | awk -v p="${root}/scripts/lib/install-progress/server.ts" 'index($0, p) {print $1}'); do
    kill "$pid" 2>/dev/null || true
  done
  return 0
}
# Waits for the old service (or a placeholder) to let go of the port.
wait_for_port_free() {
  local port="$1" tries=0
  while port_in_use "$port"; do
    tries=$((tries + 1))
    [ "$tries" -lt "${PORT_WAIT_TRIES:-30}" ] || return 1
    sleep 0.5
  done
}
# SHIP-FIX-5: the port an upgrade should use. MAIPAI_PORT wins. A service port just above the default that nobody chose is drift from failed
# runs (each one moved Home up a port), and goes back to the default when that is free. Otherwise the service's own port stays.
upgrade_port() {
  local root="$1" previous="$2"
  if [ -n "${MAIPAI_PORT:-}" ]; then echo "$MAIPAI_PORT"; return 0; fi
  [ -n "$previous" ] || return 0
  if [ "$previous" != "$(read_marker "${root}/.port-chosen")" ] && [ "$previous" -gt "$DEFAULT_APP_PORT" ] && [ "$previous" -lt $((DEFAULT_APP_PORT + 50)) ] \
    && wait_for_port_free "$DEFAULT_APP_PORT"; then
    echo "$DEFAULT_APP_PORT"
  else
    echo "$previous"
  fi
}
port_taken_message() {
  printf 'Port %s is in use by another program, so Home was not moved to a different address. See what holds it with: sudo lsof -nP -iTCP:%s -sTCP:LISTEN. Stop that program, then run the installer again.' "$1" "$1"
}

# SHIP-ROLLBACK-02: the data copy is put back only when the failed upgrade got as far as starting the hub (the migrations).
# A failure before that never touched the data, so the live data stays as it is.
mark_migrations_started() { date +%s > "${1}/.migrations-started"; }
rollback_restore_data() {
  local root="$1" tag="$2"
  if [ ! -f "${root}/.migrations-started" ] && [ "${ROLLBACK_CROSSES:-no}" != "yes" ]; then
    log "The failed upgrade stopped before the migrations began, so your data was not changed and stays as it is."
    return 0
  fi
  restore_snapshot "$root" "$tag" || return 1
  rm -f "${root}/.migrations-started"
}

# ---- Home keeper (HOME-KEEPER-01, docs/plans/home-keeper-2026-12-16.md) ----
# The lock names the live installer, so the keeper and a second installer stand back. A dead pid is not a lock.
install_lock_holder() {
  local pid boot
  pid=$(read_marker "$1/.install.lock")
  # A lock from before the last start is stale: another process may have that pid now.
  boot=$(boot_time); [ "$(file_mtime "$1/.install.lock")" -ge "${boot:-0}" ] || return 1
  [[ "$pid" =~ ^[0-9]+$ ]]&& [ "$pid" != "$$" ] && [ "$pid" != "${MAIPAI_INSTALL_LOCK_PID:-}" ] && ps -p "$pid" >/dev/null 2>&1 && echo "$pid"
}
# <root> <seconds to wait>. Fails only when another live installer holds it; a folder that cannot be written fails later anyway.
install_lock_take() {
  local root="$1" wait="$2" waited=0
  mkdir -p "$root" 2>/dev/null || return 0
  while true; do
    if (set -C; printf '%s\n' "$$" > "$root/.install.lock") 2>/dev/null; then break; fi
    [ -f "$root/.install.lock" ] || return 0
    if [ -z "$(install_lock_holder "$root")" ]; then
      # Ours already (a re-run of this installer), or left by one that died.
      [ "$(read_marker "$root/.install.lock")" = "${MAIPAI_INSTALL_LOCK_PID:-}" ] && return 0
      rm -f "$root/.install.lock"; continue
    fi
    [ "$waited" -lt "$wait" ] || return 1
    sleep 1; waited=$((waited + 1))
  done
  export MAIPAI_INSTALL_LOCK_PID=$$
}
install_lock_release() {
  [ "$(read_marker "$1/.install.lock")" != "$$" ] || rm -f "$1/.install.lock"
  return 0
}

installed_schema() { sed -n 's/^export const CURRENT_SCHEMA_VERSION = \([0-9]*\);.*/\1/p' "$1/backend/src/db/schema-version.ts" 2>/dev/null | head -n1 || true; }
# Written after a passed health check (and daily by the keeper): the versions this computer has seen work.
record_known_good() {
  local root="$1" tag schema file="$1/known-good.jsonl"
  tag=$(read_marker "${root}/.installed-tag"); schema=$(installed_schema "$root")
  [ -n "$tag" ] && [ -n "$schema" ] || return 0
  printf '{"tag":"%s","schema":%s,"healthyAt":"%s"}\n' "$tag" "$schema" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$file" || return 0
  tail -n 200 "$file" > "${file}.tmp" && mv -f "${file}.tmp" "$file"
  return 0
}

published_release_tags() { git -C "$(source_mirror_path "$1")" tag -l 'v*' --sort=-v:refname 2>/dev/null | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true; }
tag_schema() {
  local tag="$1" root="$2" version
  version=$(git -C "$(source_mirror_path "$root")" show "${tag}:backend/src/db/schema-version.ts" 2>/dev/null | sed -n 's/^export const CURRENT_SCHEMA_VERSION = \([0-9]*\);.*/\1/p' | head -n1)
  [ -n "$version" ] || { version=$(release_schema "$tag" "$root") || return 1; version=${version%% *}; }
  echo "$version"
}
# Never a version older than the database: the newest known-good one with the same schema, else the newest published one that can
# open it. Exit 3 when there is none.
pick_repair_tag() {
  local db="$1" root="$2" tag schema
  tag=$(sed -n 's/^{"tag":"\([^"]*\)","schema":\([0-9]*\),.*/\1 \2/p' "${root}/known-good.jsonl" 2>/dev/null | awk -v d="$db" '$2 == d { t = $1 } END { print t }' || true)
  if printf '%s' "$tag" | grep -Eq '^(v[0-9]+\.[0-9]+\.[0-9]+|sha-[0-9a-f]{7,40})$'; then echo "$tag"; return 0; fi
  for tag in $(published_release_tags "$root"); do
    schema=$(tag_schema "$tag" "$root") || continue
    if [ "$schema" -ge "$db" ]; then echo "$tag"; return 0; fi
  done
  return 3
}

repair_home_pid() {
  if [ "$1" = "linux" ]; then systemctl show -p MainPID --value maipai-home.service 2>/dev/null | grep -v '^0$' || true
  else launchctl print system/com.maipai.home 2>/dev/null | awk '$1 == "pid" { print $3; exit }'; fi
}
repair_home_answers() { [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$1/" 2>/dev/null)" = "200" ]; }
# Up to 90 seconds.
repair_wait_home() {
  local port="$1" tries=0
  while ! repair_home_answers "$port"; do
    tries=$((tries + 1))
    [ "$tries" -lt "${HEALTH_TRIES:-45}" ] || return 1
    sleep 2
  done
}
repair_port_held() { port_in_use "$2" && [ -z "$(repair_home_pid "$1")" ]; }
repair_restart_home() {
  local os="$1"
  if [ "$os" = "linux" ]; then systemctl restart maipai-home.service 2>/dev/null || true; return 0; fi
  launchctl kickstart -k system/com.maipai.home 2>/dev/null \
    || launchctl bootstrap system "${HOME_PLIST:-/Library/LaunchDaemons/com.maipai.home.plist}" 2>/dev/null || true
}
repair_stop_home() {
  if [ "$1" = "linux" ]; then systemctl stop maipai-home.service 2>/dev/null || true
  else launchctl bootout system "${HOME_PLIST:-/Library/LaunchDaemons/com.maipai.home.plist}" 2>/dev/null || true; fi
}
repair_tree_ok() {
  local root="$1"
  [ -f "$root/backend/src/index.ts" ] && [ -n "$(installed_schema "$root")" ] && [ -x "$root/.bun/bin/bun" ] \
    && [ -d "$root/node_modules" ] && [ -d "$root/backend/node_modules" ]
}
repair_database_version() {
  local root="$1"
  [ -f "$root/data/hub.db" ] || { echo 0; return 0; }
  database_value "$root/data/hub.db" 'PRAGMA user_version' "$root/.bun/bin/bun" | grep -E '^[0-9]+$'
}
# Installs <tag> on <port> as its own bash process: inside an `if`, a called function ignores `set -e`, so a failed build would
# carry on and be marked installed. It runs from a copy, because the install rewrites the tree. MAIPAI_PORT holds the
# configured port in every installer.
repair_install() {
  local which="--version" value="$1" self status=0
  if [[ "$value" == sha-* ]]; then which="--commit"; value="${value#sha-}"; fi
  self=$(mktemp "${TMPDIR:-/tmp}/maipai-repair.XXXXXX") || return 1
  cp "${MAIPAI_REPAIR_SCRIPT:-${BASH_SOURCE[0]}}" "$self" || return 1
  MAIPAI_REPAIR=1 MAIPAI_PORT="$2" bash "$self" "$which" "$value" || status=$?
  rm -f "$self"
  return "$status"
}
# When this computer started, in Unix seconds; 0 when it cannot be told.
boot_time() {
  if [ -r /proc/stat ]; then awk '$1 == "btime" { print $2 }' /proc/stat
  else sysctl -n kern.boottime 2>/dev/null | sed -n 's/^{ sec = \([0-9]*\),.*/\1/p'; fi
}
file_mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0; }

# The verified data copy and the reinstall. Sets REPAIR_RESULT and REPAIR_REINSTALLED; 0 healthy, 1 still down, 3 nothing changed.
repair_reinstall() {
  local os="$1" root="$2" port="$3" db tag installed copy="" before after UPGRADE_KEEP=1000
  db=$(repair_database_version "$root") || { REPAIR_RESULT=copy_unverified; return 3; }
  REPAIR_DB_SCHEMA="$db"
  SOURCE_INSTALL_ROOT="$root"
  tag=$(pick_repair_tag "$db" "$root") || { REPAIR_RESULT=no_matching_tag; return 3; }
  installed=$(read_marker "${root}/.installed-tag")
  if [ -f "$root/data/hub.db" ]; then
    repair_stop_home "$os"
    before=$(ls -1 "${root}/upgrade-backups" 2>/dev/null | sort || true)
    if snapshot_data "$root" "${installed:-unknown}"; then
      after=$(ls -1 "${root}/upgrade-backups" 2>/dev/null | sort || true)
      copy=$(comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after") | tail -n1)
    fi
    if [ -z "$copy" ] || [ "$(snapshot_schema "$root" "${installed:-unknown}" | cut -d' ' -f1)" != "$db" ]; then
      [ -z "$copy" ] || rm -rf "${root:?}/upgrade-backups/${copy}"
      repair_restart_home "$os"
      REPAIR_RESULT=copy_unverified; return 3
    fi
    rm -f "${root}/.snapshot-skipped"
  fi
  REPAIR_REINSTALLED=1
  log "Repair: installing ${tag}, which can open the data (schema ${db})."
  if repair_install "$tag" "$port" && repair_wait_home "$port"; then REPAIR_RESULT=ok; return 0; fi
  REPAIR_RESULT=install_failed; return 1
}

# `install.sh --repair`, run by the keeper. MAIPAI_REPAIR_STEPS holds what this run may do: cleanup, restart, reinstall.
# The result goes to MAIPAI_REPAIR_RESULT as typed words only. Exit 0 healthy, 1 still down, 3 refused, 75 an installer is running.
run_repair() {
  local os="$1" root steps port code=1 started step=cleanup t_cleanup=0 t_restart=0 t_reinstall=0 have want
  root="${MAIPAI_INSTALL_ROOT:-}"
  [ -n "$root" ] || { [ "$os" = "linux" ] && root="$INSTALL_ROOT_LINUX" || root="$INSTALL_ROOT_DARWIN"; }
  steps=" ${MAIPAI_REPAIR_STEPS:-cleanup restart reinstall} "
  REPAIR_RESULT=still_down REPAIR_REINSTALLED=0 REPAIR_DB_SCHEMA=""
  if ! install_lock_take "$root" 0; then log "Another installer is running. Nothing was changed."; return 75; fi
  port=$(previous_home_port "$os"); port="${port:-$DEFAULT_APP_PORT}"
  if [[ "$steps" == *" cleanup "* ]]; then
    started=$(date +%s); stop_stale_progress_servers "$root"; t_cleanup=$(( $(date +%s) - started ))
  fi
  if [[ "$steps" == *" restart "* ]]; then
    step=restart; started=$(date +%s)
    repair_restart_home "$os"
    if repair_wait_home "$port"; then code=0; REPAIR_RESULT=ok; fi
    t_restart=$(( $(date +%s) - started ))
  fi
  if [ "$code" -ne 0 ]; then
    have=$(repair_database_version "$root") || have=0
    want=$(installed_schema "$root")
    REPAIR_DB_SCHEMA="$have"
    if ! repair_tree_ok "$root" || { [ -n "$want" ] && [ "$have" -gt "$want" ]; }; then
      if [[ "$steps" == *" reinstall "* ]]; then
        step=reinstall; started=$(date +%s); code=0
        repair_reinstall "$os" "$root" "$port" || code=$?
        t_reinstall=$(( $(date +%s) - started ))
      else
        REPAIR_RESULT=schema_ahead
      fi
    elif [[ "$steps" == *" restart "* ]] && repair_port_held "$os" "$port"; then
      REPAIR_RESULT=port_held
    fi
  fi
  if [ -n "${MAIPAI_REPAIR_RESULT:-}" ]; then
    printf 'step=%s result=%s reinstalled=%s db_schema=%s cleanup_s=%s restart_s=%s reinstall_s=%s\n' \
      "$step" "$REPAIR_RESULT" "$REPAIR_REINSTALLED" "$REPAIR_DB_SCHEMA" "$t_cleanup" "$t_restart" "$t_reinstall" > "$MAIPAI_REPAIR_RESULT"
  fi
  install_lock_release "$root"
  return "$code"
}

# The keeper and its copy of the root helper live outside the install tree, so a broken install cannot break them. The keeper is
# root and needs no sudo rule. Never fails the install.
keeper_paths() {
  KEEPER_BIN_PATH="${KEEPER_BIN:-/usr/local/libexec/maipai-home-keeper}"
  KEEPER_HELPER_PATH="${KEEPER_HELPER_BIN:-/usr/local/libexec/maipai-promote}"
  KEEPER_PLIST_PATH="${KEEPER_PLIST:-/Library/LaunchDaemons/com.maipai.home-keeper.plist}"
  KEEPER_UNIT_PATH="${KEEPER_UNIT:-/etc/systemd/system/maipai-home-keeper.service}"
  KEEPER_STATUS_PATH="${KEEPER_STATUS_DIR:-/usr/local/var/maipai-home-keeper}"
}
place_root_file() {
  mkdir -p "$(dirname "$2")" && install -m 0755 "$1" "$2.new" && mv -f "$2.new" "$2"
}
install_keeper() {
  local root="$1" os="$2"
  keeper_paths
  # Only the root installer places these; a test names its own paths.
  [ "$(id -u)" = 0 ] || [ -n "${KEEPER_BIN:-}" ] || return 0
  [ -f "${root}/scripts/keeper/maipai-home-keeper" ] || return 0
  if ! place_root_file "${root}/scripts/keeper/maipai-home-keeper" "$KEEPER_BIN_PATH" \
    || ! place_root_file "${root}/scripts/maipai-promote" "$KEEPER_HELPER_PATH" \
    || ! mkdir -p "$KEEPER_STATUS_PATH" || ! chmod 0755 "$KEEPER_STATUS_PATH"; then
    log "The Home keeper was not installed. Home works without it; run the installer again to retry."
    return 0
  fi
  if [ "$os" = "linux" ]; then
    cat >"$KEEPER_UNIT_PATH" <<EOF
[Unit]
Description=MaiPai Home keeper
After=maipai-home.service

[Service]
Environment=KEEPER_ROOT=${root}
ExecStart=${KEEPER_BIN_PATH}
Restart=always
RestartSec=60

[Install]
WantedBy=multi-user.target
EOF
    # A repair reinstall or an update from the Updates page runs under the keeper itself: restarting it here would stop the run.
    if [ "${MAIPAI_REPAIR:-}" != "1" ] && [ "${MAIPAI_FROM_KEEPER:-}" != "1" ]; then
      systemctl daemon-reload || true
      systemctl enable maipai-home-keeper.service || true
      systemctl restart maipai-home-keeper.service || log "The Home keeper did not start. It starts at the next restart."
    fi
  else
    cat >"$KEEPER_PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.maipai.home-keeper</string>
  <key>ProgramArguments</key>
  <array><string>${KEEPER_BIN_PATH}</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>KEEPER_ROOT</key><string>${root}</string>
    <key>HOME</key><string>/var/root</string>
    <key>PATH</key><string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
</dict>
</plist>
EOF
    chmod 0644 "$KEEPER_PLIST_PATH"
    if [ "${MAIPAI_REPAIR:-}" != "1" ] && [ "${MAIPAI_FROM_KEEPER:-}" != "1" ]; then
      launchctl bootout system "$KEEPER_PLIST_PATH" 2>/dev/null || true
      launchctl bootstrap system "$KEEPER_PLIST_PATH" 2>/dev/null || log "The Home keeper did not start. It starts at the next restart."
    fi
  fi
  return 0
}
uninstall_keeper() {
  keeper_paths
  if [ "$1" = "linux" ]; then
    if [ -f "$KEEPER_UNIT_PATH" ]; then systemctl disable --now maipai-home-keeper.service 2>/dev/null || true; rm -f "$KEEPER_UNIT_PATH"; fi
  elif [ -f "$KEEPER_PLIST_PATH" ]; then
    launchctl bootout system "$KEEPER_PLIST_PATH" 2>/dev/null || true
    rm -f "$KEEPER_PLIST_PATH"
  fi
  rm -f "$KEEPER_BIN_PATH"
  rm -rf "${KEEPER_STATUS_PATH:?}"
}

# ---- Logs: size-capped copies, daily, for the files launchd owns ----
install_log_rotation() {
  local os="$1" dir="$2" plist="${LOGROTATE_PLIST:-/Library/LaunchDaemons/com.maipai.logrotate.plist}"
  [ "$os" = "darwin" ] || return 0
  [ -f "${dir}/scripts/rotate-logs.sh" ] || { log "Log rotation script missing at ${dir}/scripts/rotate-logs.sh; skipping it."; return 0; }
  cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.maipai.logrotate</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${dir}/scripts/rotate-logs.sh</string>
    <string>${dir}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>LOG_MAX_MB</key><string>${LOG_ROTATE_MAX_MB}</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>15</integer></dict>
  <key>RunAtLoad</key><false/>
</dict>
</plist>
EOF
  chmod 644 "$plist"
  launchctl bootout system "$plist" 2>/dev/null || true
  launchctl bootstrap system "$plist" 2>/dev/null || log "Could not register log rotation; logs will keep growing until you run it. Run: sudo launchctl bootstrap system ${plist}"
}

ensure_bun_system_wide() {
  local bun_home="$1" bun_bin="${1}/bin/bun" bun_version
  if [ -x "$bun_bin" ]; then
    bun_version=$("$bun_bin" --version 2>/dev/null) && [ -n "$bun_version" ] && return 0
    log "The Bun runtime at ${bun_bin} is not runnable; replacing it..."
    rm -rf "$bun_home" || die "Could not remove the unusable Bun runtime at ${bun_home}"
  fi
  log "Installing the Bun runtime to ${bun_home}..."
  mkdir -p "$bun_home" || die "Could not create the Bun runtime directory ${bun_home}"
  curl -fsSL https://bun.sh/install | BUN_INSTALL="$bun_home" bash \
    || die "Could not install Bun into ${bun_home}"
  [ -x "$bun_bin" ] || die "Bun install did not produce an executable at ${bun_bin}"
  bun_version=$("$bun_bin" --version 2>/dev/null) \
    || die "Bun was installed at ${bun_bin}, but it could not run"
  [ -n "$bun_version" ] || die "Bun at ${bun_bin} returned an empty version"
}

# Deno runs the built-in data packages (music, news, sports, the almanac set). Pinned like
# Commons: one release, one SHA-256 per platform, checked before anything is unpacked. To
# bump it, change DENO_VERSION and the four digests (the .zip files on the release page).
DENO_VERSION="2.9.7"

deno_target() {
  case "${1}/${2}" in
    darwin/arm64) echo "aarch64-apple-darwin" ;;
    darwin/x64) echo "x86_64-apple-darwin" ;;
    linux/arm64) echo "aarch64-unknown-linux-gnu" ;;
    linux/x64) echo "x86_64-unknown-linux-gnu" ;;
    *) return 1 ;;
  esac
}

deno_zip_sha256() {
  case "$1" in
    aarch64-apple-darwin) echo "5cd46d6268f6f78f5d88bdc7159d20bd44cdaa4b3303474839f87ec6fe7ae25c" ;;
    x86_64-apple-darwin) echo "95daaff11c116a52ad54785e7914c8e9c9cdcaba793c5ed929c74ca2d8e6259a" ;;
    aarch64-unknown-linux-gnu) echo "c832298b1ad4422481334855f6003e0f54145762c5a134f20a489511d2f65bbf" ;;
    x86_64-unknown-linux-gnu) echo "c6527f24f4b16031d3ae4fa9f658d5f11534c8d84ce7dc8502420280919c3490" ;;
    *) return 1 ;;
  esac
}

# The robot gateway (commons bot-host, ROBOT-NET-02): Home starts it for a robot added in gateway mode. It is plain Python 3.12 with no
# dependencies beyond the standard library, so it gets its own small environment under <install_root>/.bot-host, built with a pinned uv
# (downloaded and checked here, like Deno). The tarball of the commit behind the tag is checked against the digest below. Never fatal:
# without it "Add a robot" in gateway mode says the command is not configured. Re-running with the pinned commit there changes nothing.
BOT_HOST_TAG="bot-host-v0.89.0"
BOT_HOST_COMMIT="8ddb5cd754e7eb89c3290d814788436582bad374"
BOT_HOST_TARBALL_SHA256="177bcbfd2ccb8bb755c0ba0f17c23c07a00900fc63ed5e9b197c04589dd71dd6"
UV_VERSION="0.13.1"

uv_tar_sha256() {
  case "$1" in
    aarch64-apple-darwin) echo "cfe454573412ff7380d15fc7dae5997ab53ffce72fce0a78e91ddbc84001acd2" ;;
    x86_64-apple-darwin) echo "bb7b805bdcf3d0bc8c74ceb94569e6b3e8aa35bd492acdbb9d46bf46d9d4ff6b" ;;
    aarch64-unknown-linux-gnu) echo "9041c73c99fdc5892cf128140beb354eca9231d502068cc36e6cb53a8e59ad14" ;;
    x86_64-unknown-linux-gnu) echo "eadd9d27c134ab5ac1ffd4473b97a741407f3ea238288f03121fc4deddf90220" ;;
    *) return 1 ;;
  esac
}

bot_host_command() { echo "${1}/.bot-host/venv/bin/maipai-bot-host"; }

# One line for the service definition: the env var when the gateway is installed, nothing otherwise.
bot_host_env_line() {
  local cmd; cmd=$(bot_host_command "$1")
  [ -x "$cmd" ] || return 0
  case "$2" in
    plist) printf '    <key>MAIPAI_BOT_HOST_COMMAND</key><string>%s</string>\n' "$cmd" ;;
    unit) printf 'Environment=MAIPAI_BOT_HOST_COMMAND=%s\n' "$cmd" ;;
  esac
}

ensure_bot_host() {
  local install_root="$1" os="$2" arch="$3" dry_run="${4:-no}"
  local home="${install_root}/.bot-host" target tmp uv_bin
  target=$(deno_target "$os" "$arch") || { log "There is no robot gateway build for ${os}/${arch}, so robots cannot be added in gateway mode."; return 0; }
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] would install the robot gateway ${BOT_HOST_TAG} (commit ${BOT_HOST_COMMIT}) with uv ${UV_VERSION} into ${home}"
    return 0
  fi
  if [ -x "$(bot_host_command "$install_root")" ] && [ "$(read_marker "${home}/.installed")" = "${BOT_HOST_COMMIT}" ]; then
    return 0
  fi
  log "Installing the robot gateway ${BOT_HOST_TAG} into ${home}..."
  tmp=$(mktemp -d) || { log "Could not create a temporary folder for the robot gateway, so robots cannot be added in gateway mode. Check that the temp folder is writable, then run the installer again."; return 0; }
  uv_bin="${tmp}/uv-${target}/uv"
  if curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${target}.tar.gz" -o "${tmp}/uv.tar.gz" \
    && [ "$(sha256_file "${tmp}/uv.tar.gz")" = "$(uv_tar_sha256 "$target")" ] \
    && tar -xzf "${tmp}/uv.tar.gz" -C "$tmp" \
    && curl -fsSL "https://github.com/getmaipai/commons/archive/${BOT_HOST_COMMIT}.tar.gz" -o "${tmp}/commons.tar.gz" \
    && [ "$(sha256_file "${tmp}/commons.tar.gz")" = "$BOT_HOST_TARBALL_SHA256" ] \
    && mkdir -p "${tmp}/src" && tar -xzf "${tmp}/commons.tar.gz" -C "${tmp}/src" --strip-components=1 "commons-${BOT_HOST_COMMIT}/bot-host" \
    && rm -rf "$home" && mkdir -p "$home" \
    && export UV_PYTHON_INSTALL_DIR="${home}/python" UV_CACHE_DIR="${tmp}/uv-cache" \
    && "$uv_bin" venv --managed-python --python 3.12 "${home}/venv" >/dev/null \
    && "$uv_bin" pip install --python "${home}/venv/bin/python" --no-deps "${tmp}/src/bot-host" >/dev/null \
    && printf '%s\n' "$BOT_HOST_COMMIT" > "${home}/.installed" \
    && "$(bot_host_command "$install_root")" run --help >/dev/null 2>&1; then
    unset UV_PYTHON_INSTALL_DIR UV_CACHE_DIR; rm -rf "$tmp"
    return 0
  fi
  unset UV_PYTHON_INSTALL_DIR UV_CACHE_DIR; rm -rf "$tmp" "$home"
  log "Could not install the robot gateway ${BOT_HOST_TAG} (a download, a checksum or the Python setup failed), so robots cannot be added in gateway mode. Check the internet connection, then run the installer again."
  return 0
}

# Installs the pinned Deno into <install_root>/.deno/bin/deno. Never fatal: Home runs without
# Deno, with the Deno-backed packages off, and prime_deno_cache says what to do. Re-running
# with the pinned version already there changes nothing.
ensure_deno() {
  local install_root="$1" os="$2" arch="$3" dry_run="${4:-no}"
  local deno_home="${install_root}/.deno" deno_bin="${install_root}/.deno/bin/deno" target expected actual tmp
  target=$(deno_target "$os" "$arch") || { log "There is no Deno build for ${os}/${arch}, so the built-in data packages stay off."; return 0; }
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] would install Deno ${DENO_VERSION} (sha256 $(deno_zip_sha256 "$target")) from https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/deno-${target}.zip into ${deno_bin}"
    return 0
  fi
  if [ -x "$deno_bin" ] && "$deno_bin" --version 2>/dev/null | head -n 1 | grep -q "^deno ${DENO_VERSION} "; then
    return 0
  fi
  log "Installing Deno ${DENO_VERSION} to ${deno_bin}..."
  tmp=$(mktemp -d) || { log "Could not create a temporary folder for Deno, so the built-in data packages stay off. Check that the temp folder is writable, then run the installer again."; return 0; }
  expected=$(deno_zip_sha256 "$target")
  if curl -fsSL "https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/deno-${target}.zip" -o "${tmp}/deno.zip" \
    && actual=$(sha256_file "${tmp}/deno.zip") && [ "$actual" = "$expected" ] \
    && unzip -qo "${tmp}/deno.zip" deno -d "${tmp}/out" \
    && mkdir -p "${deno_home}/bin" && cp "${tmp}/out/deno" "${deno_bin}.new" && chmod 755 "${deno_bin}.new" \
    && mv -f "${deno_bin}.new" "$deno_bin" \
    && "$deno_bin" --version >/dev/null 2>&1; then
    rm -rf "$tmp"
    return 0
  fi
  rm -rf "$tmp" "${deno_bin}.new"
  log "Could not install Deno ${DENO_VERSION} (the download, its checksum or the unpacking failed), so the built-in data packages (music, news, sports and the almanac set) stay off. Check the internet connection, then run the installer again."
  return 0
}

# The coding component (PREP-37): the Stack owns it (rules E1, E3): which programs, which versions, their checksums and downloads are all
# in the Stack's scripts/coding-component/. This only runs that step from the Stack source just fetched, into <install_root>/.coding
# (root-owned, kept across upgrades), and the service definitions point Home there. Never fatal: without it Home says what is missing.
install_stack_coding() {
  local install_root="$1" source_dir="$2" bun_bin="$3" dry_run="${4:-no}"
  local step="${source_dir}/scripts/coding-component/install.sh"
  if [ "$dry_run" = "yes" ]; then log "[dry-run] would run the Stack's coding component step into ${install_root}/.coding"; return 0; fi
  # A Stack pinned before PREP-37 (a rollback) has no such step: leave whatever is there.
  [ -f "$step" ] || return 0
  if bash "$step" "${install_root}/.coding" "$bun_bin"; then
    rm -f "${install_root}/.coding.failed"
  else
    : >"${install_root}/.coding.failed" 2>/dev/null || true  # makes the next run build the Stack again, so the step is retried
    log "Codex and Claude Code stay off until the coding component installs. Run the installer again."
  fi
  return 0
}

fetch_release_source() {
  local tag="$1" dest="$2"
  if [[ "$tag" == sha-* ]]; then
    local mirror full_sha
    mirror=$(source_mirror_path)
    ensure_source_mirror "${tag#sha-}"
    full_sha=$(git -C "$mirror" rev-parse --verify "${tag#sha-}^{commit}" 2>/dev/null) \
      || die "commit label ${tag} is ambiguous or missing in ${mirror}. Use its full SHA and retry."
    log "Fetching commit ${full_sha:0:7} of main..."
    mkdir -p "$dest" || return 1
    git -C "$mirror" archive --format=tar "$full_sha" | tar -x -C "$dest" \
      || return 1
    return 0
  fi
  log "Fetching ${REPO}@${tag}..."
  local tmp
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' RETURN
  if ! curl -fsSL "https://github.com/${REPO}/archive/refs/tags/${tag}.tar.gz" -o "${tmp}/src.tar.gz" \
    || ! mkdir -p "$dest" \
    || ! tar -xzf "${tmp}/src.tar.gz" -C "$dest" --strip-components=1; then
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  trap - RETURN
  rm -rf "$tmp"
}

# Home's own backend/ and frontend/ package.json name their Commons packages as
# file:../../commons-tags/<package>-<tag>/<package>, which resolves to <parent of the install
# root>/commons-tags (/usr/local/commons-tags on macOS, /opt/commons-tags on Linux). A release
# tarball does not carry them, so stage each one (digest-checked) before bun install runs. The
# pins are read from the manifests, so they cannot drift; a test fails when one has no digest.
fetch_home_commons() {
  local dir="$1" work deps pkg cdir tag m
  work=$(dirname "$dir")
  local one all=""
  for m in backend frontend; do
    [ -f "${dir}/${m}/package.json" ] || continue
    grep -q 'file:\.\./\.\./commons-tags/' "${dir}/${m}/package.json" || continue
    one=$(stack_commons_deps "${dir}/${m}/package.json" "Home's ${m}/package.json") || { printf '%s\n' "$one"; return 1; }
    all="${all}${one}"$'\n'
  done
  deps=$(printf '%s' "$all" | sort -u)
  while read -r pkg cdir tag; do
    [ -n "$pkg" ] || continue
    if [ -f "${work}/commons-tags/${cdir}/${pkg}/package.json" ]; then continue; fi
    fetch_one_stack_commons "$work" "$pkg" "$cdir" "$tag" || return 1
  done <<< "$deps"
  link_commons_siblings "$work" "$deps"
}

# Before anything on this computer is stopped or replaced: every Commons tag the fetched Home source pins has a digest
# in this script (or is already staged). Run against the new source, so a missing digest ends the install while the
# old Home is still intact, not after its dependencies were removed (issue 248, 249).
check_home_pins() {
  local dir="$1" label="${2:-this version}" work m deps one pkg cdir tag
  work=$(dirname "$dir")
  for m in backend frontend; do
    [ -f "${dir}/${m}/package.json" ] || continue
    grep -q 'file:\.\./\.\./commons-tags/' "${dir}/${m}/package.json" || continue
    one=$(stack_commons_deps "${dir}/${m}/package.json" "Home's ${m}/package.json") || { printf '%s\n' "$one"; return 1; }
    deps="${deps:-}${one}"$'\n'
  done
  while read -r pkg cdir tag; do
    [ -n "$pkg" ] || continue
    [ -f "${work}/commons-tags/${cdir}/${pkg}/package.json" ] && continue
    if ! commons_archive_sha256 "$tag" >/dev/null; then
      log "${label} pins Commons ${tag}, and this installer has no SHA-256 for it. Nothing was replaced and the running Home is untouched. Add the digest of https://github.com/getmaipai/commons/archive/refs/tags/${tag}.tar.gz to commons_archive_sha256 in scripts/install.sh and scripts/engine-computer/maipai-engine, then run the installer again."
      return 1
    fi
  done <<< "$(printf '%s' "${deps:-}" | sort -u)"
}

# A commit install runs the installer that commit carries. When the script that is running is not the fetched
# commit's own scripts/install.sh, run that one instead, so the digests and steps always match the source.
reexec_with_source_installer() {
  local src="$1"; shift
  [ -z "${MAIPAI_INSTALL_SOURCE_REEXEC:-}" ] || return 0
  [ -f "${src}/scripts/install.sh" ] && [ -f "$0" ] || return 0
  [ "$(sha256_file "$0")" != "$(sha256_file "${src}/scripts/install.sh")" ] || return 0
  local copy
  copy=$(mktemp "${TMPDIR:-/tmp}/maipai-install.XXXXXX") && cp "${src}/scripts/install.sh" "$copy" || return 0
  log "This installer is not the one the commit carries. Running the commit's own installer."
  MAIPAI_INSTALL_SOURCE_REEXEC=1 MAIPAI_INSTALL_SELF_COPY="$copy" exec bash "$copy" "$@"
}

# One Commons package can name another as file:../<name> (core and ui name spec). A checkout of
# Commons has the packages side by side, but here each tag sits in its own folder, so the sibling
# is missing and bun install fails on it. Point each such name at the folder Home already staged.
# The third argument, when given, is the rows to link; the second is then only where siblings are looked up.
link_commons_siblings() {
  local work="$1" deps="$2" only="${3:-$2}" pkg cdir tag name sibling_dir
  while read -r pkg cdir tag; do
    [ -n "$pkg" ] || continue
    for name in $(grep -oE '"file:\.\./[a-z0-9-]+"' "${work}/commons-tags/${cdir}/${pkg}/package.json" | sed -E 's/^"file:\.\.\/(.*)"$/\1/'); do
      sibling_dir=$(printf '%s\n' "$deps" | awk -v n="$name" '$1 == n { print $2; exit }')
      # A real folder stays. A link made for an earlier pairing (the same ui tag next to another spec tag) is pointed at the
      # sibling this Home names, so a package never imports the old spec folder, which has no dependencies installed.
      [ -L "${work}/commons-tags/${cdir}/${name}" ] || { [ -e "${work}/commons-tags/${cdir}/${name}" ] && continue; }
      [ -n "$sibling_dir" ] || continue
      ln -sfn "../${sibling_dir}/${name}" "${work}/commons-tags/${cdir}/${name}" \
        || die "Could not link ${name} next to ${pkg} in ${work}/commons-tags/${cdir}. Check that the folder is writable, then run the installer again."
    done
  done <<< "$only"
}

build_app() {
  local dir="$1" bun_bin="$2" reuse_deps="${3:-no}" deps_now="${4:-}" fast_build="${5:-no}" deps_ok="no" build_script="build"
  fetch_home_commons "$dir" || die "could not fetch the Commons packages Home needs. Read the message above, fix what it names, then run the installer again."
  log "Installing dependencies and building the frontend (this can take a minute)..."
  # A fresh Mac has no system node, and dependency install scripts (ssh2) run
  # `node`, and package scripts (the frontend prebuild) run `bun` from a child shell
  # that has no Bun on PATH under sudo. Put `node` and `bun`, both the resolved
  # Bun, on PATH for these commands only.
  local shim
  shim=$(mktemp -d) && ln -s "$bun_bin" "${shim}/node" && ln -s "$bun_bin" "${shim}/bun" \
    || die "could not create the temporary node shim. Check that the temp folder is writable, then run the installer again."
  # DIRECT-FAST-04: unchanged lockfile and package files since the install that made these node_modules (deps_reusable): verify them
  # in place (about a second) instead of the fresh install below; if the check fails, fall through to the fresh install.
  if [ "$reuse_deps" = "yes" ]; then
    if (cd "$dir/frontend" && PATH="${shim}:${PATH}" "$bun_bin" install --frozen-lockfile >/dev/null 2>&1); then
      log "Dependencies are unchanged since the last install; kept and verified instead of reinstalled."
      deps_ok="yes"
    else
      log "The kept dependencies did not verify; installing them fresh."
    fi
  fi
  if [ "$deps_ok" != "yes" ]; then
    rm -f "${dir:?}/.deps-hash"
    # Every build starts from clean dependency folders. bun install on top of the previous version's node_modules can leave a
    # package linked to the old version (2026-10-30: the type check read spec 0.1.272 on an install that pinned 0.1.275, then the
    # rollback built on the same leftovers and failed too, and the hub stayed down). The cost is one fresh install from Bun's cache.
    rm -rf "${dir:?}/node_modules" "${dir:?}/backend/node_modules" "${dir:?}/frontend/node_modules" \
      || { rm -rf "$shim"; return 1; }
    (cd "$dir/backend" && PATH="${shim}:${PATH}" "$bun_bin" install --production) \
      || { rm -rf "$shim"; return 1; }
    (cd "$dir/frontend" && PATH="${shim}:${PATH}" "$bun_bin" install) \
      || { rm -rf "$shim"; return 1; }
    [ -z "$deps_now" ] || printf '%s\n' "$deps_now" > "${dir}/.deps-hash"
  fi
  # DIRECT-FAST-05: `build` is `tsc --noEmit && vite build` (about 22 of its 24 s is the type check). Every commit was type-checked when it
  # landed (the lander's static check), so a direct-mode install runs `build:app` (the same prebuild and vite build, no type check). Gated
  # mode, a rollback and a source tree without the script keep the full `build`.
  if [ "$fast_build" = "yes" ] && grep -q '"build:app"' "$dir/frontend/package.json" 2>/dev/null; then build_script="build:app"; fi
  (cd "$dir/frontend" && PATH="${shim}:${PATH}" "$bun_bin" run "$build_script") \
    || { rm -rf "$shim"; return 1; }
  rm -rf "$shim"
  prime_deno_cache "$dir"
}

# The built-in data packages run under Deno with --cached-only, so nothing
# downloads while Home runs. That makes this the one place their pinned
# dependencies (jsr: and npm: imports) are fetched, once, into a Deno cache
# inside the install that the service points DENO_DIR at. Without it every
# package that imports one fails its boot smoke test and starts switched off.
# A missing Deno is not fatal: those packages stay off and Home says so.
prime_deno_cache() {
  local dir="$1" deno_bin cache="$1/data/deno" entry failed=0 n=0
  if [ -x "$1/.deno/bin/deno" ]; then deno_bin="$1/.deno/bin/deno"; else deno_bin=$(command -v deno 2>/dev/null || true); fi
  if [ -z "$deno_bin" ]; then
    log "Deno is not installed, so the built-in data packages (music, news, sports and the almanac set) will stay off until it is. The installer could not fetch it; check the internet connection, then run the installer again."
    return 0
  fi
  log "Fetching the pinned Deno dependencies for the built-in packages (one time)..."
  mkdir -p "$cache" || { log "Could not create ${cache}; the built-in data packages may start switched off."; return 0; }
  for entry in "$dir"/backend/packages/*/handler_test.ts; do
    [ -f "$entry" ] || continue
    n=$((n + 1))
    DENO_NO_PACKAGE_JSON=1 DENO_DIR="$cache" "$deno_bin" cache --no-check "$entry" >/dev/null 2>&1 || failed=$((failed + 1))
  done
  if [ "$failed" -gt 0 ]; then
    log "${failed} of ${n} built-in packages could not fetch their dependencies (no network to JSR or npm?). They start switched off; run the installer again when the network is back."
  fi
  if [ "${SERVICE_USER:-}" != "" ] && id "$SERVICE_USER" >/dev/null 2>&1; then
    chown -R "$SERVICE_USER" "$cache" 2>/dev/null || true
  fi
}

# Home runs as the unprivileged service account on Linux, inside a
# read-only sandbox, and the Stack step needs root and a normal filesystem
# (it chowns the Stack's folder and registers a user service). So the step is
# its own one-shot unit that Home starts, and the service account may run
# exactly one command as root: start that unit. The scripts folder is
# root-owned and not writable by the service account, so it cannot swap in a
# different script.
STACK_STEP_UNIT=maipai-stack-install.service
install_stack_step_unit() {
  local root="$1" unit="${STACK_STEP_UNIT_FILE:-/etc/systemd/system/${STACK_STEP_UNIT}}" rule="${SUDOERS_FILE:-/etc/sudoers.d/maipai-home}" tmp systemctl_bin
  chown -R root:root "${root}/scripts" 2>/dev/null || true
  chmod -R go-w "${root}/scripts" 2>/dev/null || true
  mkdir -p "${root}/data/logs"
  cat >"$unit" <<UNIT
[Unit]
Description=MaiPai Home: install the AI engine (started by the setup wizard)

[Service]
Type=oneshot
User=root
ExecStart=/bin/bash ${root}/scripts/install.sh --stack-only
StandardOutput=append:${root}/data/logs/stack-install.log
StandardError=append:${root}/data/logs/stack-install.log
UNIT
  systemctl daemon-reload 2>/dev/null || true
  systemctl_bin=$(command -v systemctl || echo /usr/bin/systemctl)
  tmp=$(mktemp)
  printf '%s ALL=(root) NOPASSWD: %s start --no-block %s\n' "$SERVICE_USER" "$systemctl_bin" "$STACK_STEP_UNIT" > "$tmp"
  if command -v visudo >/dev/null 2>&1 && ! visudo -cf "$tmp" >/dev/null 2>&1; then
    rm -f "$tmp"
    log "Could not write the rule that lets Home install the AI engine from the setup wizard. If the wizard cannot, run: sudo bash ${root}/scripts/install.sh --stack-only"
    return 0
  fi
  install -m 0440 -o root -g root "$tmp" "$rule" 2>/dev/null || { cp "$tmp" "$rule" && chmod 0440 "$rule"; }
  rm -f "$tmp"
}

install_systemd_unit() {
  local dir="$1" bun_bin="$2" port="$3" stack_port="${4:-$STACK_PORT_BASE}"
  local unit=/etc/systemd/system/maipai-home.service
  cat >"$unit" <<EOF
[Unit]
Description=MaiPai Home
After=network.target

[Service]
Type=simple
User=${SERVICE_USER}
WorkingDirectory=${dir}/backend
Environment=PATH=$(dirname "$bun_bin"):${dir}/.coding/bin:${dir}/.deno/bin:/usr/local/bin:/usr/bin:/bin
Environment=NODE_ENV=production
Environment=MAIPAI_SUPERVISED=1
Environment=PORT=${port}
Environment=MAIPAI_STACK_PORT=${stack_port}
Environment=DENO_DIR=${dir}/data/deno
$(bot_host_env_line "$dir" unit)
Environment=MAIPAI_ACP_DIR=${dir}/.coding
ExecStart=${bun_bin} run start
Restart=on-failure
RestartSec=5
# Kept narrow to what the app actually needs on disk: its own install
# tree. Least-privilege matches CLAUDE.md's credentials rule ("readable
# only by the service account, SYSTEM and administrators") extended to
# the process itself, not just its secret files.
ProtectSystem=strict
ReadWritePaths=${dir}

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now maipai-home.service
}

ensure_service_user_linux() {
  if ! id "$SERVICE_USER" >/dev/null 2>&1; then
    log "Creating the ${SERVICE_USER} system account..."
    useradd --system --home-dir "$INSTALL_ROOT_LINUX" --shell /usr/sbin/nologin "$SERVICE_USER" 2>/dev/null \
      || useradd -r -d "$INSTALL_ROOT_LINUX" -s /usr/sbin/nologin "$SERVICE_USER"
  fi
  # stack/ is excluded: HOME-STACK-01's setup_stack() (called before
  # this, in main()) already chowns it to the Stack's own console user,
  # never ${SERVICE_USER} - the Stack needs a real GUI-capable session
  # for Metal/GPU access, which a headless system account never has. A
  # plain recursive chown of the whole install root would silently
  # overwrite that the moment this function runs, breaking the Stack's
  # own service on every Linux install; found by re-reading this
  # function's own ordering against setup_stack's, not run live (this
  # session has no Linux box - see docs/dev.md's own stated gap).
  find "$INSTALL_ROOT_LINUX" -mindepth 1 -maxdepth 1 ! -name stack -exec chown -R "${SERVICE_USER}:${SERVICE_USER}" {} +
}

# The Mac app helper (native/app-helper): a small user-level LaunchAgent that lets Home list and quit big apps when a job needs room.
# It is installed for the person logged in at the Mac's own screen, built on this Mac, with no privileges and nothing sent anywhere;
# `bash scripts/app-helper.sh remove` undoes it. Installing it does not turn Close apps on. Never fails the install: without the Swift
# toolchain or a login session the Close apps card and the setup wizard show "Helper not installed" with an Install button.
install_app_helper() {
  local os="$1" dir="$2"
  [ "$os" = "darwin" ] || return 0
  [ -f "${dir}/scripts/app-helper.sh" ] || return 0
  log "Installing the Mac app helper (it lets Home close big apps for room, only if you turn that on)."
  local status=0
  bash "${dir}/scripts/app-helper.sh" install || status=$?
  if [ "$status" -ne 0 ]; then
    log "The Mac app helper was not installed (exit ${status}). Home works without it. Install it later from Settings, AI and models, Performance, Close apps."
  fi
  return 0
}

install_launchd_daemon() {
  local dir="$1" bun_bin="$2" port="$3" stack_port="${4:-$STACK_PORT_BASE}"
  local plist="${HOME_PLIST:-/Library/LaunchDaemons/com.maipai.home.plist}"
  mkdir -p "${dir}/data/logs"
  cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.maipai.home</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bun_bin}</string>
    <string>run</string>
    <string>start</string>
  </array>
  <key>WorkingDirectory</key><string>${dir}/backend</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$bun_bin"):${dir}/.coding/bin:${dir}/.deno/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>NODE_ENV</key><string>production</string>
    <key>MAIPAI_SUPERVISED</key><string>1</string>
    <key>PORT</key><string>${port}</string>
    <key>MAIPAI_STACK_PORT</key><string>${stack_port}</string>
    <key>DENO_DIR</key><string>${dir}/data/deno</string>
$(bot_host_env_line "$dir" plist)
    <key>MAIPAI_ACP_DIR</key><string>${dir}/.coding</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <!-- The setup wizard starts the AI engine install from Home. If Home restarts
       while it runs, launchd must not kill that install. -->
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>${dir}/data/logs/launchd.out.log</string>
  <key>StandardErrorPath</key><string>${dir}/data/logs/launchd.err.log</string>
</dict>
</plist>
EOF
  chmod 644 "$plist"
  # Modern launchctl (bootstrap/enable), not the deprecated load/unload -
  # matches Apple's own current guidance for LaunchDaemons.
  launchctl bootout system "$plist" 2>/dev/null || true
  launchctl bootstrap system "$plist"
  launchctl enable system/com.maipai.home
}

# ---------------------------------------------------------------------
# The Stack (HOME-STACK-01). Every function below is written to also
# support --dry-run (see main()): given dry_run=yes it logs what it
# would do and returns without touching the filesystem, sudo, or a
# service manager - the render-style functions (render_stack_binary_name,
# stack_service_env_summary) are pure and have their own tests.
# ---------------------------------------------------------------------

# macOS: the account actually logged into the console (not root, even
# under sudo) - the Stack needs a real GUI session for Metal/GPU access,
# which a LaunchDaemon/root session never has. Linux: the account that
# invoked sudo, so a headless box still gets a real (if session-less)
# user account to run the Stack as; loginctl enable-linger (below) keeps
# its systemd --user instance alive with nobody logged in.
find_console_user() {
  local os="$1" user
  if [ "$os" = "darwin" ]; then
    # `stat -f%Su /dev/console` answers "root" when nobody is logged
    # into the console (a headless Mac reached only over SSH, or the
    # gap between a logout and the next login) - a real, not
    # theoretical, state for a box this installer runs on unattended.
    # Treated as "no console user" rather than a valid one: this
    # installer's whole point in finding one is to avoid running the
    # Stack as root, so root here is exactly the answer it exists to
    # refuse, not to accept because it happened to be non-empty. Found
    # by a code review.
    user=$(stat -f%Su /dev/console)
  else
    # The person who ran the installer. The wizard starts the Stack step
    # through sudo as the Home service account, so SUDO_USER is then the
    # service account, not a person: the installer's own record wins.
    local recorded="${INSTALL_USER_FILE:-${INSTALL_ROOT_LINUX}/.install-user}"
    if [ -f "$recorded" ]; then user=$(tr -d '[:space:]' < "$recorded")
    else user=$(logname 2>/dev/null || echo "${SUDO_USER:-}")
    fi
    [ "$user" = "$SERVICE_USER" ] && user=""
  fi
  [ "$user" = "root" ] && user=""
  echo "$user"
}

render_stack_binary_name() {
  local os="$1" arch="$2"
  echo "maipai-stack-${os}-${arch}"
}

fetch_stack_source() {
  local dest="$1" dry_run="$2"
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] would fetch ${STACK_REPO}@${STACK_TAG} into ${dest}"
    return
  fi
  log "Fetching ${STACK_REPO}@${STACK_TAG}..."
  local tmp
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' RETURN
  if ! curl -fsSL "https://github.com/${STACK_REPO}/archive/${STACK_TAG}.tar.gz" -o "${tmp}/stack.tar.gz" \
    || ! mkdir -p "$dest" \
    || ! tar -xzf "${tmp}/stack.tar.gz" -C "$dest" --strip-components=1; then
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  trap - RETURN
  rm -rf "$tmp"
}

# The SHA-256 of GitHub's archive for one Commons tag (the tags the Stack at STACK_TAG names; see
# the comment above STACK_TAG). Fails, printing nothing, for a tag with no pinned digest.
commons_archive_sha256() {
  case "$1" in
    core-v0.1.0) printf '%s\n' "d3c60aec818e73c00079e5a819d86477ecb590a0172f214a0aee80890d8427f4" ;;
    spec-v0.1.136) printf '%s\n' "5dece57ae0495d27f8c3e565b7de14217e0f5d1495b0a09feee7e10b625e4342" ;;
    core-v0.1.5) printf '%s\n' "d2fb1699c872ae0200fec895cc2b29f44d4134520e5c2dc903fd5a8c1719be17" ;;
    spec-v0.1.151) printf '%s\n' "1b00dce8dd76676e626f055b4f0aa4a9e33935c3a30c1e8a79401656d05f005f" ;;
    ui-v0.5.231) printf '%s\n' "d52dc6e8ac64f2b5b50c8b9d53267d3459c68baa32ab9240b37cd4b1c0c62dd1" ;;
    spec-v0.1.152) printf '%s\n' "62c1d1f084bf8cfb06eb8e13a6d9a006c10ead436a8c4165053ec380e5a4ea1e" ;;
    ui-v0.5.233) printf '%s\n' "562f0dcca00341cd115b69bd416e96f6d9c8ba721a70b990bb0efdcdc5bc5168" ;;
    ui-v0.5.236) printf '%s\n' "188fabdadcc2f8dbd5999b3eb4fa8e02ba51b58eb500ae9b246bc47fc5418214" ;;
    ui-v0.5.237) printf '%s\n' "e45fdcfba031b5d1f27bb716049ce2625d1b605fbe673cbc1fcb52a08111c860" ;;
    spec-v0.1.153) printf '%s\n' "ba55e798108fa563bc06246f46addfe9e212c7bf42d17267a2acf099645dfa1c" ;;
    ui-v0.5.239) printf '%s\n' "59551bb28888f95afea046fcbc897146824b08a21a4276fb0cd14169950feb68" ;;
    ui-v0.5.240) printf '%s\n' "cc12ed3ae1ba52bf66d2ef48e9ab032d2626032494eed78223f06bbcce124246" ;;
    ui-v0.5.241) printf '%s\n' "66426df1ba3758e3bb11b482ba88bec75e2263dbc96884a973a2367c68853db8" ;;
    ui-v0.5.242) printf '%s\n' "ff70f8a24e87c503a14edb9d96fda2f3865a6c62086e82954aeb6c5cd49a9858" ;;
    ui-v0.5.243) printf '%s\n' "946d499f5e995752a2630af8e206762168b37bfb2fe8ac5ff4675b8fac1e9101" ;;
    ui-v0.5.244) printf '%s\n' "b3cbae2f61c4a666b10ecc340ef3c2edb6d9154cacd9a9b19384ea8b677c2193" ;;
    spec-v0.1.154) printf '%s\n' "907f2563d8135c57debfee8a079164ad9b5303fbdecfc16c1f5e325c4633fb41" ;;
    spec-v0.1.155) printf '%s\n' "fca47c676baf49a47e1e80597a0298ca4efd2310ebbdde0fec72075e5aac3c18" ;;
    ui-v0.5.245) printf '%s\n' "a1f443fdd2f9e9a21d5080d38ae1fa284fbbb3292764fd0f5af6e8c2d5770eda" ;;
    ui-v0.5.246) printf '%s\n' "41b89e971cd57d50a5d8d2098442d0281edd2123bc3577b92310a8603faa3a37" ;;
    spec-v0.1.156) printf '%s\n' "ae71e840bb196595981f5ea4c7a7ed81db20d9d3e27e9174bc87eee72db5e3f8" ;;
    spec-v0.1.157) printf '%s\n' "49767a3badead66901f6d77a083a270696db59779b4533fc151cea81b6424dae" ;;
    spec-v0.1.163) printf '%s\n' "b8cccc646a8f4c7da177beb9e35cb8df0626fecb63b6778f9f9481d32c7dcb57" ;;
    ui-v0.5.255) printf '%s\n' "d84f2397d4ee71d01ca51146eb6aa6a33c4efaa304aa9ba1a21fcbfb32b81d85" ;;
    ui-v0.5.247) printf '%s\n' "531d1b9ea51ec484cce197964f94f9964d644ea538f1398bb661a961e8c40e1e" ;;
    ui-v0.5.248) printf '%s\n' "01e815d0c58a9ea7583ff109122ce85dc96fe1cbe7207f2fdc25a5a040f3efbc" ;;
    ui-v0.5.249) printf '%s\n' "a41284da441aa4d42a76b51d08f6a029f92e2d3f3027f11ccb2e5f69377462ce" ;;
    ui-v0.5.250) printf '%s\n' "86a33e65cd55124a55842359d45aa6b2e9663168a6f4c7e77725909af0857b68" ;;
    ui-v0.5.254) printf '%s\n' "d5f2d8a9f55413230e309f970f73513c8d41c41db82f90f5a8965eb73233487d" ;;
    ui-v0.5.259) printf '%s\n' "842d856291698b6dc24aa71b76339560a903415ce02a38ca94ea7320f3318257" ;;
    ui-v0.5.260) printf '%s\n' "3d0f906333d6796680e0fa9a2d0ef16b26c5f659d21c563afbb580f0c0db73ba" ;;
    spec-v0.1.164) printf '%s\n' "3f9f4e68a10f0c4dcfe1171929d4d4c73331b1feb842ec52bc20268f12cd2722" ;;
    spec-v0.1.166) printf '%s\n' "12d6594ede6c2da439250749c03bc14b2a1b03b7329d1be22f71fe078e706077" ;;
    spec-v0.1.168) printf '%s\n' "f50db828f1fc989c24404f606a2daa326250befb77e7f427985b6d5bde67fdea" ;;
    spec-v0.1.169) printf '%s\n' "ddae785302ffddb0bd7dff90c6b41893d5983f0f37b1b4bf68320cd56155bdf3" ;;
    ui-v0.5.261) printf '%s\n' "f8e890bc1dea73d25f10c58435154c22ec4256ee0bcbd284738f8b287867a8ae" ;;
    spec-v0.1.172) printf '%s\n' "22ab22c489c876468a93294db871f40f09f88153956f9fefa8c3324b48560628" ;;
    ui-v0.5.265) printf '%s\n' "3870aff8af85909daca142f31e70a3da7e32ac871e22658840ffab2c7256e5c8" ;;
    ui-v0.5.268) printf '%s\n' "e4468b36fe71567214805c34eb35221f391c2b21546773e024966669a68f3b0f" ;;
    ui-v0.5.272) printf '%s\n' "2448f37efb6acc382d6f94ad984e073c67c7bfef391bb7b84f96429709a85108" ;;
    ui-v0.5.276) printf '%s\n' "cb4846fcaf046c377d726d7fdee92bb76187898437aa375bab21b43784b71e4c" ;;
    spec-v0.1.173) printf '%s\n' "642b52e8cad4e859db1c2d36204521c2e395c8381ce17bbe3979e4b3a2a19dd7" ;;
    spec-v0.1.175) printf '%s\n' "02dbd96aa478b811eeea04cf267de0067836414c8e9d609557e366a9b7a3a5ac" ;;
    spec-v0.1.178) printf '%s\n' "e551ca0da659cd95416df4f7b47ad55d8fe35f3eaa4907f628c18d9a834cbec9" ;;
    spec-v0.1.179) printf '%s\n' "404e9a96f7217adffd232f82fabd50080e87b9be4a62bd5049fa9ebd999ad906" ;;
    spec-v0.1.183) printf '%s\n' "1c42359a9a0d8042034e0f1500e8077bc3228ebde758aa7d06d818c23f02b09a" ;;
    spec-v0.1.184) printf '%s\n' "11e36d2dbd4ae6d197c1d1846bb685e88e789908da206751109f032bc5c56595" ;;
    spec-v0.1.185) printf '%s\n' "a98c04d29d51bcf40364347afac192de2c817a38d703333fc233566fabc4fadf" ;;
    ui-v0.5.277) printf '%s\n' "ae65a67ad6ab83c7a877503014465cde44cfff2876628a05ea799bf317346fbf" ;;
    ui-v0.5.278) printf '%s\n' "4c86149ec80538072216c879146a2c47edc6dec773ce4703625b0c205718a4da" ;;
    spec-v0.1.187) printf '%s\n' "de8c6dc4cd033adb223c5ceb880f64177cb23e415bb106422ff67e97b052301c" ;;
    spec-v0.1.188) printf '%s\n' "baa0452d951eb8a0e8466195998436a671b8f3b89d386c8a27f0c789244e1043" ;;
    spec-v0.1.189) printf '%s\n' "ce9f7c653e08df83b05896d706351eeb3b2cf6a989e316dcac61eb45305a6760" ;;
    spec-v0.1.192) printf '%s\n' "5ba605c864974fdba6770c3425790fe39f4e40a080ff2009a54c2a8edb07322e" ;;
    spec-v0.1.193) printf '%s\n' "f8ff7c11ae2dbd67d686a73a1af1508d4bbf21f0186a02b8e66183a44749d32b" ;;
    spec-v0.1.194) printf '%s\n' "7f5a7408999bbb708a0067d227435fa04456b4475b4929de05ead04bfd9d41ff" ;;
    spec-v0.1.195) printf '%s\n' "6261d3f27dfb689c5d8ded521b0e62ccee84871098834458de50aa84fa220533" ;;
    spec-v0.1.197) printf '%s\n' "5f5a403d9c968fb312bd51c13a593498391e00c3591d2846879ef690dc385b43" ;;
    spec-v0.1.199) printf '%s\n' "b24dddcd4f7a621668c048f59c5b9048e39059fd594e05baaa29f1bf61fc3edb" ;;
    spec-v0.1.200) printf '%s\n' "96d4d62def4c71cf82ccd449d90ea818e49e1caf1b9354a531b6bf8309c39e33" ;;
    spec-v0.1.201) printf '%s\n' "ddcb0182766b9504f78ae58fbd4b8c69f79f14a0b4c1f6796fb72375521da981" ;;
    spec-v0.1.202) printf '%s\n' "240583f924872d069a1b007eb6ff051ad3d1de08f0011456d6860c9aaebd65cd" ;;
    ui-v0.5.279) printf '%s\n' "fe9d3250e7d1d8253d39e41e90b56d25739523b47e486059985acbaec5eba05b" ;;
    ui-v0.5.280) printf '%s\n' "a0b49373184e9678453c200364325c0cefd4e4e8861043b7667b10bf3adc8b5c" ;;
    ui-v0.5.281) printf '%s\n' "cc91fc50b42a66f794f2d9ebbe6c3e2d1b2c5a0a3d5a9a8f8fbeb33ab30d008c" ;;
    ui-v0.5.282) printf '%s\n' "b2ebbc67ebb152b5ecf3403dee9f5d6d853b2822c1d4c44ce3e67849637d9341" ;;
    ui-v0.5.284) printf '%s\n' "98489b7f9c4d10395d11926646bc2d3a9c07f67bbfbd3d672c6490522a9e3762" ;;
    ui-v0.5.286) printf '%s\n' "2e2cacb3c66a1245e8270438a9251e7d76f49328364b9e90b6be262df4985a2c" ;;
    ui-v0.5.287) printf '%s\n' "11772da1e1be1fcd598b9e5108dfc1772c5015c68592e5124df2009492767854" ;;
    ui-v0.5.288) printf '%s\n' "497a851e0bf5fc450681f2392d145bf74c6bdd181decb53a590718a606e3d5f1" ;;
    ui-v0.5.289) printf '%s\n' "fe0c7df2c7df0302aa07fb032587f450dffe5a31e8eb3820fe97e55e8cb4b948" ;;
    ui-v0.5.292) printf '%s\n' "479206c8b8d7234a8d8e234d104c98e0ec269b42c1d87c2892a81d1535bdaa09" ;;
    ui-v0.5.293) printf '%s\n' "1c5c7f536531253575fd98fc9590ea64407ccf00b25b2c3548fa8150d02bd1ca" ;;
    ui-v0.5.294) printf '%s\n' "895f6a0b779dff2bd41c1038a1a1e137fca530f2914d74339304368a887fcf44" ;;
    ui-v0.5.296) printf '%s\n' "d307f926da4e26aea3d99341aab2a8e93bd73c5a37039bac3795d9ec0bfd467a" ;;
    ui-v0.5.297) printf '%s\n' "a1e573d0cb70fccf3b1db0c49a4192bff019d8ad3c1e33c8ecaaedcfba679d92" ;;
    ui-v0.5.299) printf '%s\n' "6d7074cdb3388ca6b0780bad79799a0ade60dc6117d4943f311accd5a3fc0e80" ;;
    ui-v0.5.301) printf '%s\n' "ce6e1fb9fed45bae99c151c652c1d135afb424e80ea0a30cafc5493861ad357d" ;;
    ui-v0.5.302) printf '%s\n' "8b380ee3905e211de8d476514eaa52768d8d2c9760de1ecaf22934cf36b5168f" ;;
    ui-v0.5.303) printf '%s\n' "a11afe837350f69c55d6dab7cd5aa6261bb18ecc6caaa763d077952881d77f3c" ;;
    ui-v0.5.304) printf '%s\n' "c2fe2f48fd1ab05c5bd5eacc22237f6a958ea6fd6b041c9a684e5bec4b093f10" ;;
    ui-v0.5.305) printf '%s\n' "8c1cbb38163a7ad6d47b106638ca1058188cb023f86cf85960f93bf496ee83f1" ;;
    ui-v0.5.307) printf '%s\n' "e03105e3cc51288f36081f707d1c8cde95b2b8f953bde2ee9d18b76098007542" ;;
    ui-v0.5.310) printf '%s\n' "da189d4beff3831e4fa90bf8a4aa3b6ecd17591b409497fe423c9bf1d7d50bdd" ;;
    ui-v0.5.312) printf '%s\n' "1da911aa0e705aa2541ad651329a6694cf07e466811a0c2eb13391d50f85c099" ;;
    ui-v0.5.317) printf '%s\n' "43134529fc4d2639236eca11d67d8d27838b120c8b967e968ab03107db7326d6" ;;
    ui-v0.5.318) printf '%s\n' "7cf6a29da06e5c7382872a0ccdfa0f2e25ec5a5df7bb66862d1578e5682315c6" ;;
    ui-v0.5.320) printf '%s\n' "e19158e7f3cd8edef97f696b79d272e859286b05579f05c872f51d5becab7a46" ;;
    ui-v0.5.322) printf '%s\n' "b2db635099d1bdec76a2b73fb79d88083314a8e83ed85dec7c63e3ffa5320c08" ;;
    ui-v0.5.323) printf '%s\n' "1ded2736a3b3a70476e6e9e13dc6c608d3a48ee76dcc242ef41c53841d417360" ;;
    ui-v0.5.324) printf '%s\n' "90eaeb413c5fdb5983aabfaab51e314599017e421f5ae59a0c758855f80f2af1" ;;
    ui-v0.5.326) printf '%s\n' "0b0c9119a90fb90db13a288e02d73878d8b13b436555073ec714f6b7653404c4" ;;
    ui-v0.5.327) printf '%s\n' "c8ea087c3b8a533d04acdca052037c30212820df936c4e31bc194a1cf012e047" ;;
    ui-v0.5.330) printf '%s\n' "fa2dd395eae6f8f3b110ba948c033440f585ca14f8a63ffd2deb6fed36ad2be4" ;;
    ui-v0.5.328) printf '%s\n' "7b3b67f869f18bcaf1dfcf66817991ea5c52abd712f19a90679821fef270c71b" ;;
    spec-v0.1.203) printf '%s\n' "78d0d5663a19dc8274c6d222be142251de70aa3e937ecee78e34c097c320ea71" ;;
    spec-v0.1.204) printf '%s\n' "1fe37f7ff49ec4021dda7fa62ba877e3126e6e74069640ce9d3a935be2a34333" ;;
    spec-v0.1.206) printf '%s\n' "b597613454a5429cf649daa2b5aa8f04850b1ce0a8634ebad7aa99b1b5a11c55" ;;
    spec-v0.1.207) printf '%s\n' "0f2eb7efffd6e5f4c41542803a3c94a2d5f0ae7e5db62e602eda2519fc29852d" ;;
    spec-v0.1.208) printf '%s\n' "d4ef6758603bb6182471517e49b126ff621bc77940e52585e7f22e108f6bdbe0" ;;
    spec-v0.1.215) printf '%s\n' "cbb443caaf679e3ba77027ce218330248f9b222cc79a725903189d458b7b8209" ;;
    spec-v0.1.217) printf '%s\n' "1b5d5c9359186ce316d682cbb0a4f569d2c4b85b3ff9c9a85b88fa55740a05e9" ;;
    spec-v0.1.219) printf '%s\n' "2809af78786a1da6bbd3376c99a52628ceaca38ecabcd8045179c2f412041e76" ;;
    spec-v0.1.220) printf '%s\n' "f2bc28d054156d5499ee0d6537927238bdccf4c2a0948827940296d1e2c2061f" ;;
    spec-v0.1.221) printf '%s\n' "12c526223691dea72b1a32cbc0d1d2063bd8dd148c39baa468e951304ba2a8fb" ;;
    spec-v0.1.223) printf '%s\n' "f00865b0a374145e10e1bdfcfbac16a787fa702bf5d1b36d3839cbcb3fd7f660" ;;
    spec-v0.1.225) printf '%s\n' "0c84f31e75daa38532a3b79b19499fd6d7ba7c31c00d3422ebcbf66b61ee4ed0" ;;
    spec-v0.1.226) printf '%s\n' "7e3ef34be782f7446cfc58dc27b336ddfb040442edf2e22c20e6191796177ddd" ;;
    spec-v0.1.227) printf '%s\n' "dab7d30e293b7c50aae525f97f31f4b257e80d75b571f849f7282a67b646cc6f" ;;
    ui-v0.5.331) printf '%s\n' "afc3b904310f1c1534bfa77c703868ecfb17b53a312c7d41ae2a73761aa3cbf9" ;;
    ui-v0.5.332) printf '%s\n' "f021a34b0d8b7d6c40a0b942f623ef75998e6e0650aeea16524d79335cbfa040" ;;
    ui-v0.5.333) printf '%s\n' "016a4724b667f4c672ca7105cf181e85e7cc2eb85d59cd43da9934abb383d426" ;;
    ui-v0.5.334) printf '%s\n' "51162261974c29f60a99c5034d9c473df8470be63117409d1271683392186b9c" ;;
    ui-v0.5.335) printf '%s\n' "ed1f22de80aad9ace8ea2c23c382ed6d131a08dc38cd188e1bdcb1e161a7a703" ;;
    ui-v0.5.336) printf '%s\n' "d4870de390f8f8fb73f66e098b094ab75d1c5e09acd0c69d7b2c544bd8752e47" ;;
    ui-v0.5.337) printf '%s\n' "5bb0f267316082f4946abc17c0d08bee46623cf38313b7318a1e9f79868ef84e" ;;
    ui-v0.5.338) printf '%s\n' "c6bfe00c50bb5df15a388f4d65ab705931eada4146613bd1339f04b6c0d9ee3f" ;;
    ui-v0.5.339) printf '%s\n' "e868dfa5c60b49c4a9deb4a5658fd0a8b101f02862acc58e7fbe4e6dc2967935" ;;
    ui-v0.5.340) printf '%s\n' "c2cfcec9f1f8d56bb84785ed7bc7e9d49270e304d60112252c47d3c8bb2734f6" ;;
    ui-v0.5.341) printf '%s\n' "c6322e4c50e8881c9719309489338bbe8b61f965aab4b46805fc976811929fdc" ;;
    ui-v0.5.342) printf '%s\n' "00477218c77879ec3f892443d9e61e96e9cb24df40eaeefb6424cc7810d156ba" ;;
    ui-v0.5.343) printf '%s\n' "07baec22cad2d031d83764a2a5c5de75ef7b51ef41296cbe0d6d88bf6d413cdf" ;;
    ui-v0.5.344) printf '%s\n' "c98f857cbf7eed0cf14fbf3ded167f7a62f771b36a4c5df012505aa70e78f2a0" ;;
    spec-v0.1.228) printf '%s\n' "32a992cca56dbb4944f04a568199ea0e04bc16f95be51433438d2aaafb8f631e" ;;
    ui-v0.5.346) printf '%s\n' "fc86d9fe1e364f5d5c14c582ca980abd92c9663ff12ad7fbd766feb94f927b09" ;;
    ui-v0.5.347) printf '%s\n' "c3e214dde4d8719a31927b30bbfa8d9dbebf17b71f880e39a814a4103e022e61" ;;
    spec-v0.1.234) printf '%s\n' "fc2ace89db728ccf16006cd7c59b51c944b6067512e4b3021c6c0c75bf83d654" ;;
    ui-v0.5.349) printf '%s\n' "ab54f0a823ff346402e4b40f86cf25e1c18448f3ec47b9def2c6cb9d5e452d78" ;;
    ui-v0.5.351) printf '%s\n' "d055cb6ed56f1e0b1e9687e07447ebb4883425ad4c1a7358768bcb3831af0483" ;;
    ui-v0.5.352) printf '%s\n' "1765af6cff0f0d39cc8a6ad77b38f85c42e4e89323552c95473ab48c0f4ec679" ;;
    ui-v0.5.353) printf '%s\n' "ac1be4fb8bdce5183cbd3be6fe649b42d0d85b32d798746d230c6300fd61b582" ;;
    ui-v0.5.356) printf '%s\n' "0f82879977acc80fe5518a86ceddb3f59ffc03df7c5e04c8d79ecaf7924e88b8" ;;
    ui-v0.5.357) printf '%s\n' "f553dcbb549e84ae94a14c8948717d230d803feed067e4b74692432654193ffc" ;;
    spec-v0.1.236) printf '%s\n' "f0a7bfe9c6ede4835188cbc408463954279231a3cf6a0ba068f39282fbdc80e4" ;;
    spec-v0.1.237) printf '%s\n' "4c21e8191e5cec45319e4a579f95a86dbb790c6652fe41d37d5e0b59a58a412b" ;;
    spec-v0.1.238) printf '%s\n' "f45e3b81ff32ae035c47b0bfbb5a949ba815e69a27702d7aad941cc29ad93d69" ;;
    ui-v0.5.359) printf '%s\n' "8d5b15ffa636ee5d2bcfad619ff7deafdc5f62db402831bb08adae2598f4d349" ;;
    spec-v0.1.239) printf '%s\n' "0c6110979716b3deb5c31dcc222208a173d8ecdcda41dc3192e59f36685664e2" ;;
    ui-v0.5.363) printf '%s\n' "3a9f13f57736d1be30b020be02e008aa2774fb0579023412ebe51e05205d788c" ;;
    spec-v0.1.240) printf '%s\n' "95ac2032d84825d685c02968e6028d0969382f86eeabdee9e8d68988ccaf4331" ;;
    spec-v0.1.241) printf '%s\n' "c3aaba5053cc9285546219386ff1c44cabf5c70c35b012a32ed1883c5f34fe56" ;;
    ui-v0.5.364) printf '%s\n' "4c3a623ecb9ff545e37adfbac358d957c9d251ce3542d493a6c9f71334aeab0d" ;;
    spec-v0.1.242) printf '%s\n' "602bd09b225d44c1206327ec198c5de05f4132a094fa574eb76d8a18b62d0f2b" ;;
    spec-v0.1.243) printf '%s\n' "97768e67099bc87bd19651873a3c0d5c8968caf939d5e0ccbcdbd1d1b3b51e8f" ;;
    ui-v0.5.365) printf '%s\n' "def1af128392b6fde6ca49f68cd634cd70f5905fcee47f78f27bc4742ef8ba43" ;;
    ui-v0.5.366) printf '%s\n' "041dc5f2e853106dceff765f1babb221bd7ed5315d58bbe298ab338b6504814f" ;;
    spec-v0.1.244) printf '%s\n' "988531b67269a8ff560c6de452979655b0c892b7b8f9aa2a781ca6ed8919fe95" ;;
    spec-v0.1.245) printf '%s\n' "600e616cd96503fb16e74ce6acfff3e4506f96a61508a00924d0202b6cb4e1b6" ;;
    ui-v0.5.367) printf '%s\n' "d7daf96a59b1c23df40253d16b9b7388458d36c72347a79502c0add249f7d33d" ;;
    ui-v0.5.368) printf '%s\n' "2a25f92732e12b8b80cc0caf999944cdaaed9e67afef4882bd762aa2d3329184" ;;
    ui-v0.5.369) printf '%s\n' "e5b35d6d0909399d57ad99f102fa1b6216010a9b5d8098cf66b88509b6c50504" ;;
    ui-v0.5.370) printf '%s\n' "65b42cb7413a1c5f6664923374794d1a259e6f55fc10357d0e74741037397071" ;;
    ui-v0.5.371) printf '%s\n' "29614c2b8a88f0ec4cbccdc327aea536ab9469e8cba6c3a324b01186ba41b564" ;;
    ui-v0.5.373) printf '%s\n' "2dac8b8ad73de3805eb563c65047eb2bb8a331ae11ac218a342cffc967c1d2f8" ;;
    spec-v0.1.246) printf '%s\n' "7a96f0a2fa7a149821528fa8cc597576695511dfd7b76f67d558886c211d141c" ;;
    ui-v0.5.374) printf '%s\n' "a273da9e8e88161518d4c5668ebe17fcfb8373262b181af2678271cc6dc4bad3" ;;
    spec-v0.1.247) printf '%s\n' "894a2dc8334939808404658074de2507d662d178596efb1ff523605ced9e80af" ;;
    ui-v0.5.376) printf '%s\n' "eb0e8248415690edfda1643565bb4073eb6d5e8952f19478382ac3da11f02c63" ;;
    ui-v0.5.378) printf '%s\n' "70cba140277fc61a716c5834566ff55a9d42ebae0c766cfb7167c4573daa7737" ;;
    ui-v0.5.379) printf '%s\n' "173e4a8fc67184c5c01527f471de6bdfcd08b50f7800e6d97bf38a7d76dc45ee" ;;
    ui-v0.5.380) printf '%s\n' "64012003da92a561f4056b7bc8f8936e26e9b8c274213ca4322e214a9c991ce2" ;;
    ui-v0.5.381) printf '%s\n' "87995c1be36cab7a7f24186199d35decc69da868fc7603c82e4abea741b26564" ;;
    ui-v0.5.382) printf '%s\n' "69e138ac2533b331dbd358a70bb12bfaac8d206f1fd642537473de7140e38909" ;;
    ui-v0.5.383) printf '%s\n' "0d2c14439fa9b9cfa2fdcb7d08e4246ebdc98115b7058746f055d5f2afaff6b2" ;;
    ui-v0.5.384) printf '%s\n' "8b9fad76dfd045a91be8528e1c30c56099c8ca760aa264bc5536563b88e5ea64" ;;
    ui-v0.5.385) printf '%s\n' "91ab539c20d9a8b612896dcceee24208849f083814e03a6ba4ba865ba6cdfcc5" ;;
    ui-v0.5.386) printf '%s\n' "5e8037e38cca6631d89e627be6b030cabfe8e96d9e25a8740adb914d41cdc2ba" ;;
    ui-v0.5.387) printf '%s\n' "4e3a7aa53b4fec67677191c6f7c939cf47ae11d9f185f22cb9c89b436234d6b1" ;;
    ui-v0.5.388) printf '%s\n' "f906ad7a642bd89c2b6f594916cdffd6d3993d077aa94c1ec68439a2d191044a" ;;
    ui-v0.5.389) printf '%s\n' "c9b87efe0ab8e3618129150b6c5f1b5ed266c10b5ef1076151b0c61a23723473" ;;
    ui-v0.5.391) printf '%s\n' "37a1c7bf9a216fee45f8d11d1a1450e4c9cfaebe5efbe0fb9ef904f74730c4f8" ;;
    ui-v0.5.393) printf '%s\n' "68e9c4407347e075b7d289a2933f2aa158020bc73b1f6e882d21839487c6d84a" ;;
    ui-v0.5.395) printf '%s\n' "14b104ec5a012e93b107ec546659935f25a58ad5fdfc782e91945956d5d5fd27" ;;
    spec-v0.1.251) printf '%s\n' "5fbaff57fc94fad07d70c6808eeb03108abe1d7d7dbb227afb47e025e0afc9e0" ;;
    spec-v0.1.252) printf '%s\n' "c8980fa131eddd05cdb81b2c5869ba6220c05a8ab46fa787a5c8dc8bce310f00" ;;
    ui-v0.5.396) printf '%s\n' "e88452086311c59646dbea826b10a9f03ea9d1ece576be81f0d3227d3d37ced0" ;;
    ui-v0.5.397) printf '%s\n' "69c9a043eadef421499bef21884f2e3fd56df9fee1b2e3992f88f6dd698c0792" ;;
    ui-v0.5.398) printf '%s\n' "38befcd24fd0d4ebfb5ca4338d9a216d8b2c180c79323180612535499f48595a" ;;
    spec-v0.1.253) printf '%s\n' "d9a579f0600f5d77d72e1ce206a0defa07c9db9c69515ce7a6935f583a011144" ;;
    spec-v0.1.254) printf '%s\n' "78743bd49ed006489b93a606aa2651c1554016bdb8776811da8f6255279cb1e1" ;;
    ui-v0.5.399) printf '%s\n' "1699864713517162f8bd069cbe8a659c25c740259f5f355f81dc2bcbabb3a7b4" ;;
    spec-v0.1.255) printf '%s\n' "96aeec0beaf6964f4ebfc3f48e5989bc4ead61bba77bdfbabc0f08bcf604022f" ;;
    spec-v0.1.256) printf '%s\n' "48563e526138431811e28147ca2fd7b5b3af8f89a0d69c3f45fe8aa111f677bc" ;;
    spec-v0.1.257) printf '%s\n' "7c307a04b329339ef3b4807bce3d06ddf53560c5763ab6ec88585e7da628a5f0" ;;
    spec-v0.1.258) printf '%s\n' "f4506d83b3d2c76741d24a23d40c1b957af4947ac7d64148f2026668a3e3d0e1" ;;
    ui-v0.5.400) printf '%s\n' "d6331edbd2203ccd17095c97761149f6df04fe7d47227e0aa11e80f68bd2915f" ;;
    spec-v0.1.259) printf '%s\n' "fd98774bb077ec26d5a4d9e1bbb19fe10c253cbb0a2b32ce36285289b5b729c2" ;;
    spec-v0.1.261) printf '%s\n' "577f983ff2064524b21323b3ee875397e9344ab3734850c33cd321fc6fa99923" ;;
    ui-v0.5.401) printf '%s\n' "be30085f3490a74e1d39d1ae7460615fc00fd8a71b2db289b9df6e7fe855341e" ;;
    core-v0.1.6) printf '%s\n' "197e5e8d61b54fb833bda79a02c1bf62909041b4ec65f714acc1987b4d34c3f2" ;;
    spec-v0.1.262) printf '%s\n' "3652d0ad3f9ee013660c111c373193718d602e0debcb70f307583a3e3368fc47" ;;
    core-v0.1.7) printf '%s\n' "dafb421983daf216e363536e0da77d22a8eacaed252b1080e6cccac571d83b41" ;;
    spec-v0.1.263) printf '%s\n' "8715d97f6fe3757588d2628412fd256224e64750a5e18d2f547a3c1ed4e14bf9" ;;
    ui-v0.5.402) printf '%s\n' "b43899b3cfa378a7b97eb2b5efff8d7440733797c84c4db3271d017ef0802a74" ;;
    spec-v0.1.264) printf '%s\n' "6a9cd6ba5a5ff72d7b079b92eac22aedc06cd569ba2eebf799e7a84b72c962f7" ;;
    ui-v0.5.403) printf '%s\n' "c629abb63832aa364dbc3130d2847b7247370c68af582c6a9237a5e2eebf4cc6" ;;
    spec-v0.1.266) printf '%s\n' "98ab3b254d989e306815d74cca26849b147deeb3b3e62143fc6e7e23802c43d1" ;;
    ui-v0.5.405) printf '%s\n' "7a7be4376de1335ab2fdaa1fcbb75ee6d4adbec03743f3bdcbd805849f70e4c6" ;;
    ui-v0.5.406) printf '%s\n' "d4a254cae882f3e9a3e47f3e33476af2a2551bf969a164c0e6f6b0186587f799" ;;
    spec-v0.1.267) printf '%s\n' "ea29c8854daa0954dd457ff9b8d9192e99bb63bfbdec5fecba488fb274c2d5ef" ;;
    ui-v0.5.407) printf '%s\n' "f315d30f6831dfd629e2ddde56ee7732c93bb73afa94951722215eb790aa7f17" ;;
    ui-v0.5.408) printf '%s\n' "0392485b754dc0b6e700cd75a5496bfe2a3c812d4e98e99d609acd9bdd221d96" ;;
    ui-v0.5.409) printf '%s\n' "a078ae85cecbd5482ae359b3572fc88c5a258b439b2f83e0f8ba04dbf939166b" ;;
    ui-v0.5.410) printf '%s\n' "7ab382b48257196f16a63a71dfcd952148ccfcd1c19bd9e12af756e3c7cf722b" ;;
    ui-v0.5.411) printf '%s\n' "20797ad642c59f7fed790e9dc25cce1012477af6d721a3efc3682dff8b83f711" ;;
    ui-v0.5.412) printf '%s\n' "227ad2bef44f7fa5fb870d1fcc9bc173fa16eb78099c388f558de1f4ac615cc7" ;;
    ui-v0.5.413) printf '%s\n' "d65f434c8ef6ea45cccc3571387970ce3dd15ddca530e4b39351e6047876996e" ;;
    ui-v0.5.414) printf '%s\n' "fc1c88fb0d87d5b0e5515368d40e1fd03dd069b75bbf830cde99068436ee2c70" ;;
    spec-v0.1.269) printf '%s\n' "af1c9a446fbbef9592331de12ecce083a55aa0efd763679325844e76f0e20673" ;;
    spec-v0.1.270) printf '%s\n' "cd14e96acd8fa70aa9b31a4aa334f9d8f3c23b3051cbe7078e4498377e04c15c" ;;
    spec-v0.1.271) printf '%s\n' "763580a36a5482497267e290f62457ae20b62cfc7ad597aaac1c65d0e7bdda85" ;;
    ui-v0.5.415) printf '%s\n' "c58578bbec3ef258c0308fef5893d14c10ea321452811b8c08f6a7dbd5ed5d6e" ;;
    ui-v0.5.416) printf '%s\n' "4edce3b2d4ac33a3bb7c6de23baf0a275ec44f8dc15cc235c52c74aa728dc184" ;;
    ui-v0.5.417) printf '%s\n' "6f71cf28ccd8e74698504870e01ed4f6419059afe9623752de29d8b71ff67b8d" ;;
    ui-v0.5.418) printf '%s\n' "1f50a32c65e4a7ecbc08343aab8c634c1dec7eef561f8cb7b04382431c3ff2a8" ;;
    ui-v0.5.419) printf '%s\n' "e87abb5f8f72a8b62e2fbe4c789fc41ee1be0babfeac693e77e91c19fa2532ca" ;;
    spec-v0.1.272) printf '%s\n' "90b0a7a86e49af8254e083184a0eb55e0ea58be8bf908333dee76090461bed09" ;;
    ui-v0.5.420) printf '%s\n' "a51dbc83f80d96784d8cb71741cd38e563d973102f6ab6a3ffaa384dc648850b" ;;
    ui-v0.5.421) printf '%s\n' "fdef46dc011db4b21cc9a75556c460255f6921188fd262733aab7e945948f811" ;;
    ui-v0.5.423) printf '%s\n' "e79ecb467f5f24bd7c6aa2c7c803ef7c9a2a040b1285957628d6421204e01068" ;;
    ui-v0.5.424) printf '%s\n' "b28950f4a2ee1b1ed4c2e4db3769bed90d1580013186dae8c81424a0eb118e06" ;;
    ui-v0.5.425) printf '%s\n' "e2dfba51b58d09f7814b3f52a85bf9ebcfba9d24b252a2b739f6e2f774f08220" ;;
    spec-v0.1.273) printf '%s\n' "5cac39a011b2c814e2c8a50e06f1604e3aeccfdbc46a24f8c74d29aae4581611" ;;
    spec-v0.1.275) printf '%s\n' "f879e5803076dca06bf220bede8f67cfc58f77796611941dcb128f390f94827b" ;;
    ui-v0.5.426) printf '%s\n' "8760cbc5a9c448faa9da41cd3a4fb6a3074a99ad57a233fca22dc6a755a5f7fb" ;;
    spec-v0.1.276) printf '%s\n' "f8df10e326f81f88c6568bc46b4d0b02519ad6c9519d0fa38a1bbb782b7d5d09" ;;
    spec-v0.1.277) printf '%s\n' "d7d722a7aff72c727afa08d5c0cf4b7b198380f0f45d4c1d29653c141d61c9da" ;;
    ui-v0.5.427) printf '%s\n' "02faf981a0717b78f4588c95eb07da55c693dba76bb143ab7a970af1ad6a5950" ;;
    ui-v0.5.428) printf '%s\n' "ba24d367bc5a8a5f9994382f8fb1a12cfb5532de981d20ef11ffe0c1fb2a8118" ;;
    spec-v0.1.278) printf '%s\n' "b08ee1508aee233ceb45e48c27136c00a11bd613a2dd20c63ce2413beb081f69" ;;
    ui-v0.5.429) printf '%s\n' "755a63018930f4d0ac67f1962ba5099eb9c9c44d7e13cd96db678f8b745d89e9" ;;
    spec-v0.1.279) printf '%s\n' "e09e5b07c969efcd448ffc9b34d7f746fcd6b7f2c7ac0336a2133ff69b4cc2df" ;;
    ui-v0.5.430) printf '%s\n' "2915d901fcebc878a1c9ab5ac5e897fd2091e3c9d2caa0e0ad4259f792dc7f73" ;;
    spec-v0.1.280) printf '%s\n' "a4f6795d6f7b32ef7fa5168820b2763d4f03c22bb5638f7053228ff715e93d6a" ;;
    spec-v0.1.281) printf '%s\n' "c499d3d836f830f80a4e00d71167ad1c5fc445c49c9e6c97e18b9029a31f1cfa" ;;
    ui-v0.5.431) printf '%s\n' "20c53c9da113d11ce32ec1a275962be04d057a33d4c6225fb57a2633d7a1b2d3" ;;
    ui-v0.5.432) printf '%s\n' "41f07addb1273013c6b200a4dfc7947a439f985db130f58ce8f3126e8de81fa4" ;;
    ui-v0.5.434) printf '%s\n' "6383391cce0ab6aa5bb5e5ea02966ca18037a8a9476d4f49145303c1e101e0b0" ;;
    spec-v0.1.284) printf '%s\n' "e171a28dfdb8439e9be0ef47447a3c1199612c526d31b6eed2071a64d18d2e6d" ;;
    ui-v0.5.435) printf '%s\n' "e5bf9c82b07053e2610f820a85661775fb9a15f1fcd95d3e388f2343e9bb50de" ;;
    spec-v0.1.285) printf '%s\n' "9805d6cad7198e73af66ec12c3c2739198ab9f2993add6b86aa38d403513d473" ;;
    ui-v0.5.436) printf '%s\n' "fc89a1de3e78e312c00ffbf331ab9f2739564f9d58d6f785de776b54420a454e" ;;
    ui-v0.5.438) printf '%s\n' "c571b96f26c2cd416875c406572d9b6512174434b959078fb85bab9de3e37d42" ;;
    spec-v0.1.286) printf '%s\n' "9ef9802020a447141a2842d5d339b1b9f43eafe78d5cd373b23d63911906ef48" ;;
    ui-v0.5.439) printf '%s\n' "8669389f3254c49a0d554f03d287d0715b1c69a8c59629ba0ab6daeb56c3137e" ;;
    ui-v0.5.440) printf '%s\n' "9ca19a24f3e6fb0a6489b16fcaad3610e6445e2375be5725ebc4c6f840f01706" ;;
    spec-v0.1.287) printf '%s\n' "cfe7e3233df8030e159e7d3feb25cdd91d47b16163ad764a4b564a758d7361f6" ;;
    ui-v0.5.441) printf '%s\n' "3a1182db10e6cf50fa382e23126e86929f30fd6003cebb964e5409f9163c22f2" ;;
    ui-v0.5.442) printf '%s\n' "19a70af0796c62a8573a6526255e060475c3fc040fad06bc3094ec1ce5bf80f8" ;;
    spec-v0.1.288) printf '%s\n' "ba0ef1c0866097990b5ec3b5e0cd549d19e257f8e36142430b8fded29dc50907" ;;
    ui-v0.5.444) printf '%s\n' "582cd3ad910bb1b73f6d4bdcfa2a6a775d1dc91547e38de50c6189d57762fba5" ;;
    ui-v0.5.445) printf '%s\n' "f664a89bc331bf49edc2ac0be0d65e1f8489c1db59420499cd8c9f6c2521d700" ;;
    ui-v0.5.446) printf '%s\n' "ac0f28f01f4ea1f6333db342168b1978c07178b9764981dc133f958bdfb46d3f" ;;
    ui-v0.5.447) printf '%s\n' "a03d4f5b1c0af7d05184c52aca166420f0a3668acaa4d8a762acbf34d001faa3" ;;
    ui-v0.5.448) printf '%s\n' "048a4917bcc0a195bd147f9eac9f3e8cef4fd927b9234171fed6354b647fb072" ;;
    ui-v0.5.449) printf '%s\n' "bc138d7b58ce7fdc2a45193bb61205e8617b02022d686931f0193ffaa146fb09" ;;
    spec-v0.1.289) printf '%s\n' "46acfb6daaeb520c4b56381d3aa7d0320e8861ba133010397a1dca557199a6a8" ;;
    ui-v0.5.450) printf '%s\n' "498fa14c3a34f046004a3444f6d8ce0c14ca34c3883da3b5094d980e4d00e12c" ;;
    ui-v0.5.451) printf '%s\n' "2a0569f7adcd22f3be887a76484288262aa47795450cfc7c3944cca11100ba43" ;;
    spec-v0.1.290) printf '%s\n' "f78dbaf1696ecaf05d677659eab09a070306027ae4faddde32aa5d3466efcbaf" ;;
    spec-v0.1.291) printf '%s\n' "55b7a6517acea371e73ba0864378eb5c9b067142a09e9deb33f8512739de1e5f" ;;
    spec-v0.1.292) printf '%s\n' "cb5c0b18e54cfda2edca6ac551a64ae33f42afd7a13b94f4b0c57a35e8e812ae" ;;
    spec-v0.1.293) printf '%s\n' "22a51c0733a68f7a3e8c252096537ef9f6ce63ff2095b8cae438c5ed1e980068" ;;
    ui-v0.5.452) printf '%s\n' "18051e8bea9f1c75b1a3a7de9861dbc8e3ae5569b18d1cb4c5e959032fbdc40a" ;;
    spec-v0.1.294) printf '%s\n' "56ebd3627027b1d458d863b5bbce696479efdb7fadf3b2ab7e0449451553e25b" ;;
    ui-v0.5.454) printf '%s\n' "547456191b4ae712ead0ebec342bd8f2dd0d69e035b392988ed62aab3bdb6e16" ;;
    spec-v0.1.295) printf '%s\n' "7ced92f8eed70b0decf6f57ef973572b1d7d8377cf6f3ba69d046e08ee34d1ff" ;;
    ui-v0.5.455) printf '%s\n' "58ad48ab65f0db9274742132f847d7485d334dfa4646450aec7f207789decec7" ;;
    ui-v0.5.456) printf '%s\n' "83d0948f46699a3d89189b54c0a47b673207841300ee9bd5ee16ef1a6b7bdcdc" ;;
    ui-v0.5.457) printf '%s\n' "48c6d6bf02e91f03bbd1a5fe8b91db6e1ad061af21d4723f501a816c0b746b8a" ;;
    ui-v0.5.458) printf '%s\n' "fcba2fa00b1b052314421f396f26c4c3c39e3faefd0dddb04cea977f19473338" ;;
    spec-v0.1.296) printf '%s\n' "e60bf8faa16d356dbbad6d8e64248d234da752a7a672d6810ea71cc7658a423a" ;;
    spec-v0.1.297) printf '%s\n' "bf1d718136f0b813263bea51bbbb0ce2a416294d59598f66f719a7a0d145ce79" ;;
    ui-v0.5.459) printf '%s\n' "b01b3d04c001becd47b30f863cb580afcebdeb30ec6a916dcded199239f167a9" ;;
    spec-v0.1.298) printf '%s\n' "41877e26c4ca48fbdd19f004d5b425f32c38c01251a38c0a480d3a22708fc98a" ;;
    ui-v0.5.460) printf '%s\n' "5f97b8b9140e11bc8969b9482ce0f976dc52956bf888b80531ae931a98784217" ;;
    spec-v0.1.299) printf '%s\n' "4d55446ccf500764596e2cc234f25df27d0b0f87dab9aa14a23fc8388f7efe10" ;;
    ui-v0.5.461) printf '%s\n' "091fa4a0752c6388defbdbc187493e5ef63a2d659727a1de3d4c2c070b978235" ;;
    spec-v0.1.301) printf '%s\n' "6d94bb8c9ee50530bef39dc7f4f92a1322af207a76959187b62094aceea772f3" ;;
    ui-v0.5.463) printf '%s\n' "bf10cd7714fa0a2b797a5f961f6dd17832f6fc889de1727eec1a178b40504661" ;;
    spec-v0.1.302) printf '%s\n' "afd66042287ddfb0b032e0b63ed53c18eeb8bfb19a0ab2c7fc649986eb214516" ;;
    ui-v0.5.464) printf '%s\n' "3f34225c3c85f0ff6f6bf32948322aca0e983093e9d3e6ab208ea72494272d3c" ;;
    spec-v0.1.305) printf '%s\n' "5def854c331239ea14b0f4b78c6107cbc5c941e76e79053e532d92104aa0e61a" ;;
    ui-v0.5.468) printf '%s\n' "404b74ce7bb82107ac7f6f2459274233fece8785d37136c098bff69ec9adee97" ;;
    ui-v0.5.469) printf '%s\n' "41eadb6915f4b5476aae84244b8dcc66a2ad88425431feb83938abe148d3a5aa" ;;
    ui-v0.5.470) printf '%s\n' "c90f9248014f41c99b27c3c2717f997302c1a2fa5221d2482fbc729cfae3b871" ;;
    ui-v0.5.471) printf '%s\n' "63c2562482f3a24c7965a8138f5e852725026b1ff67b753d8def6816cdbbc5ed" ;;
    ui-v0.5.472) printf '%s\n' "ab649bc063b9838b932a20de6f7c88e9ce32db1e9ba72aaf421249ad435dbe02" ;;
    spec-v0.1.308) printf '%s\n' "ebe1fad6126a0f632d8e5c3cf2dc5dd482bb35fa723bfca32d5544487e9af0ab" ;;
    ui-v0.5.475) printf '%s\n' "1f18bbb479938a056ce5104f215346a9e1861f3124b94b3314ffe73febb7251b" ;;
    ui-v0.5.476) printf '%s\n' "3960bcc6b32d12a00ee23c35b8631e94a278223f73733dab598ec74fc485cb30" ;;
    spec-v0.1.312) printf '%s\n' "e1c59d723dfab22d344647be2ae682b58dc4f2e0a51d83b18825e57a0f9d0356" ;;
    ui-v0.5.481) printf '%s\n' "069469ec5c0afa279ba4e93e12fa3cbe8e75b4cd08a7f2ec3411c8de15c1f6e1" ;;
    ui-v0.5.482) printf '%s\n' "32cfe7ef4febc363e6c71c2e6675952031e7a12e764ae3bf730f4030e6307b28" ;;
    spec-v0.1.313) printf '%s\n' "3f2481945a6da2b14edbb92f3d2df8308a6283e00a631570907c47c074f942f6" ;;
    ui-v0.5.486) printf '%s\n' "6130192a48ea595d8eb28d9a3d034aebe5ca3f8530012b5ab566ea8c0cb8c81a" ;;
    spec-v0.1.315) printf '%s\n' "55f9b58b61d12907f7a39eddc7d211170ba3e0cf88534aa25c085f03e1d9d3a7" ;;
    ui-v0.5.487) printf '%s\n' "13fe6e59e0f65ab0037ea1dec67ffbd89f32d6f4883c9b554dd0799b74a2c66a" ;;
    spec-v0.1.316) printf '%s\n' "08a03c590b7cf4b2c274b35575bbe8dfd24761f92f7913bbdbd0abc7ebfab7a8" ;;
    spec-v0.1.317) printf '%s\n' "0bbf4ebb7dc14ad19506fe82d87f05bf046e5fd066582bab638ae3ede948cb0e" ;;
    ui-v0.5.492) printf '%s\n' "1d01439a1e55d0a00335cfda84381de38e812a7ca609eec5e4178fb5327290f3" ;;
    spec-v0.1.318) printf '%s\n' "fbfb725dbb4956a1d033e48c5831130265ee3c57c379d2c73a0bc8b433df72bd" ;;
    ui-v0.5.493) printf '%s\n' "c4bd7e1442ddeb09f4b945f54545c7f76b5d8d502e0044f0cd0c61694497a204" ;;
    spec-v0.1.319) printf '%s\n' "7152412f3531eb997bfc792a6fc160fd151332cf7348350927fb294615253276" ;;
    ui-v0.5.494) printf '%s\n' "9828b219a0d4449b05065600a8fbc74878724aef22d642dbe75c4730e8a5f698" ;;
    spec-v0.1.320) printf '%s\n' "51fb732405d534347c9bbaafded7247ec60540d8c60d81ee86c91f7e397d0648" ;;
    ui-v0.5.495) printf '%s\n' "062706270cd0e719a4095cc285184a2c6a25bf7fe2f6362ff0d2d8b74d4a7e21" ;;
    ui-v0.5.496) printf '%s\n' "c8c77e5fa4db6ca7307b9f9ce21747442ae7210dd0be8bf6595d82e2c7207085" ;;
    spec-v0.1.322) printf '%s\n' "6ef4d695878c77a4c6f4a01f6037c744584c33913f4a1d799d2cc2e4ec3fb562" ;;
    ui-v0.5.497) printf '%s\n' "baede309285ee37355324ba54fe429dde8a9d4e51a64941ad859abd37e571184" ;;
    ui-v0.5.498) printf '%s\n' "01cf31d0773d68113d8a3b1720c78f3184ee016e2a8d2c20a12a99f35910adec" ;;
    spec-v0.1.324) printf '%s\n' "32f9aec5a2282637610b1c76c473de1d3e22022e6a644a718f159db9ed230ab9" ;;
    spec-v0.1.325) printf '%s\n' "27ce3aab06e24e228b1be1dd593b499ae216405e0d78b0de55f0982dd040e510" ;;
    spec-v0.1.326) printf '%s\n' "08b39b7ac127ef691246e254c4be2f7a808b2e02ba1b58d03ea4fe6c8514e080" ;;
    spec-v0.1.327) printf '%s\n' "19456ffee6a643b5466ffd4b04d271f370be98e82f146aedd47e459eeff43631" ;;
    spec-v0.1.328) printf '%s\n' "844ec7c1fff46e825270255d38ff7103014663eb26d25eb8a0bc1f7f4aca75af" ;;
    ui-v0.5.501) printf '%s\n' "15cc86689e524811e7d148637901ca9fe1dfc3bce38bdc33b6672fcfaf546b4c" ;;
    spec-v0.1.329) printf '%s\n' "03a2ad60f43d410ff1621631da597069cfa0471b09eaa717fcadac13c5584151" ;;
    ui-v0.5.503) printf '%s\n' "ac4e29794a61fc332312eff49f687bb74557d6c3528f3db10990bb7fa116836c" ;;
    ui-v0.5.504) printf '%s\n' "6a8349d0ec010666d169ec470e24df481757e37c74e5c1379039f5a82641c21a" ;;
    spec-v0.1.330) printf '%s\n' "cab6aff538f6110474c5a9796312ea1a92bea7da83c51bfdbed47e0f40260c1c" ;;
    ui-v0.5.502) printf '%s\n' "1176f6583e8d0f5218c8dd3d23fde25e386b9dc2de21cd588cd8026ecd848e2b" ;;
    ui-v0.5.505) printf '%s\n' "b27d6aaa08890535dd9d86c2c60f869b2c56b03c26959faeb69c1ff5c66bcd96" ;;
    spec-v0.1.331) printf '%s\n' "a59b1ee09f8b78f63405d4cd5444eb2af99417bfe13b4949e1cdc34ab6e07c5e" ;;
    spec-v0.1.332) printf '%s\n' "3aee279ed65c3e7253fe16cc77781c08f3a10cbe22c2ad9affc913d3833e5f5f" ;;
    ui-v0.5.506) printf '%s\n' "47cd63c9b546e7fe22debd7b6666515a41833007d037d638f939d7469451f8d7" ;;
    spec-v0.1.333) printf '%s\n' "c7d16d09a9c88f9c05a7d3575578aa4ff6b64df4f7eba26163df8158cc74305d" ;;
    spec-v0.1.337) printf '%s\n' "8aa0d1a616a19c4d92836b3fc1ec490411b7caf1cd1e30f9053fb7dcc1f34451" ;;
    spec-v0.1.338) printf '%s\n' "7e0ff53013285464c8c032a2d958968d4e8e43c6265a0d50da24b296ac6b287f" ;;
    ui-v0.5.518) printf '%s\n' "34f3a3bb9e1110b03d4f48493aaad58be4e0cbe0853f6fbfc73333758eae4020" ;;
    spec-v0.1.339) printf '%s\n' "bb007254d868dd526cd98eaf149c6d09d16f8fee26d4a69ea09803ffb67d7560" ;;
    spec-v0.1.340) printf '%s\n' "c9e75f79b8603b9fe2046a15bb747332790d69b5b9cf2b845573689e342b29d9" ;;
    ui-v0.5.519) printf '%s\n' "9cb0e127811a7d368b4b1bb3cd710c7bdd46616236b203c6f223133b82ac677b" ;;
    ui-v0.5.521) printf '%s\n' "b6fbe72122dca601d5de15e6f014df01562b25b7438b27f6e5537a04a34d0566" ;;
    ui-v0.5.522) printf '%s\n' "265fba164bd89c4fafff3392628a3d39779b1c920c0d694903bf7ec3bfef1f3b" ;;
    ui-v0.5.523) printf '%s\n' "85189a2a690fa125663d622e4cc40b7b33c0333f8caed0b5d353df0010c0e37f" ;;
    ui-v0.5.528) printf '%s\n' "8845f51cb1bef6fa849b157543310c19b1ae29f6a6ed379f90f356824341585c" ;;
    spec-v0.1.341) printf '%s\n' "611199b6bef5dd4f34347d07fe10a9ec804e774060bb5d2ec5fb82cb4df029a5" ;;
    ui-v0.5.529) printf '%s\n' "bde5f8cc2300be950d827c934472f04e72925ec0da16e868f65dadacefed2c00" ;;
    ui-v0.5.547) printf '%s\n' "36524b6932726a7e8813e22b581075be02086f844ca7d706f84b9c42e215f45e" ;;
    ui-v0.5.550) printf '%s\n' "37e875a2cf8bc22113b0b34ca58382a9f0bbcb11286c648a0d9d59d9a8921198" ;;
    ui-v0.5.551) printf '%s\n' "0647a57e4b2dbd4787c91b58378a0357bfab44ef8bdfc6d17869e656722a484c" ;;
    ui-v0.5.552) printf '%s\n' "44b2900a2d0cc298a6579aa501a848c0498e87263cef74ce1be8a6639474ab96" ;;
    spec-v0.1.346) printf '%s\n' "65469b4bff58e2482842a89fc23a7785e825179e2a7c7607d4309d0f6f068d09" ;;
    ui-v0.5.553) printf '%s\n' "064689d5a7a2aacaa48bbc3fb6a25455a53d1fe64f3e3775139c4391c24c74c4" ;;
    spec-v0.1.347) printf '%s\n' "f657092a9417d266fda08899c209a41da2d97e6e75050fb1991363a09833d7ae" ;;
    ui-v0.5.554) printf '%s\n' "8842281aafc280faed4c679fd3148364e883bc6ccc229731146bd4ccd77d0629" ;;
    ui-v0.5.559) printf '%s\n' "30c2c2da4581a1549291b0b1165175ba688632b5b4be5c4bc146f190bae36989" ;;
    ui-v0.5.560) printf '%s\n' "6f933bdcdfc2c1833c633edbb18c63509f802e0ac4dd249a195f6ac437dc6923" ;;
    spec-v0.1.349) printf '%s\n' "2e4d79c84cea3df1ab650641760a1e458b8f0172416f1818da4ccb22be34bd2a" ;;
    ui-v0.5.562) printf '%s\n' "7704ace09d9af83d26ded7b2b8eb76f0fb72c54c5a5e4c28316e5ea0da69c130" ;;
    spec-v0.1.350) printf '%s\n' "8d135fad6c736ce85cf5036e8ce9601f722a9ad8b73fada95328112c90a429ce" ;;
    ui-v0.5.563) printf '%s\n' "392b114b648882d2f4b039639420512efebe017afe7ded7e61d021971c750f38" ;;
    spec-v0.1.351) printf '%s\n' "32e3f98e6a7cd0e75b65b01fc86fce537e5e635accb827b213f1c160f252cb9d" ;;
    ui-v0.5.564) printf '%s\n' "e1bd10420aee3c1bb6f96f0903f714ef075565396b675a592809978247e5c224" ;;
    ui-v0.5.565) printf '%s\n' "84ada98c38d7cce3769945fabcce51a1a4f40a57c3ac4c209d3cbe01e265e41b" ;;
    spec-v0.1.352) printf '%s\n' "8e39accd9cab78b6687de71e1ac9b964d8fc92ed4d762b38a10b6b11153407b0" ;;
    ui-v0.5.566) printf '%s\n' "4baeb2976ffd3d5b3dce2af34a0b04ba8b6c0f44684ae749751f46c1097dda98" ;;
    spec-v0.1.353) printf '%s\n' "2e358816f067b8ab7bf432632b025a1f48cc01b4ee96aed99f2bdc4c671fb974" ;;
    ui-v0.5.567) printf '%s\n' "09167a49262e842e659955fbab8802d56e9db17b4cfd53a2a9d59dddc489f1cc" ;;
    spec-v0.1.357) printf '%s\n' "e636ffce1ca8b551491d983234aef71e499c55121cecc7b906f3d3a8b778bddc" ;;
    ui-v0.5.569) printf '%s\n' "184cf41071620eefb04293ab9c4afcaddea2c372570af9d52b60e3d773e9f708" ;;
    ui-v0.5.570) printf '%s\n' "b54153c4eaf42c8a14042b5debfa1ea6340c1f1efe99cb5eef4fd287170138ce" ;;
    ui-v0.5.571) printf '%s\n' "121c93a9de49f1ee20209a68353c0f7639943c4aa1f64518f478758eae8eaef4" ;;
    spec-v0.1.358) printf '%s\n' "353578f94cd39c0de15e952063a865d4a29d68edde24004ef56df6b83126cc8e" ;;
    ui-v0.5.572) printf '%s\n' "6bee5624732ddbff6649e3242d08b6d8fe1fb4ffb1a000b1f1c6866a764e1a4f" ;;
    ui-v0.5.574) printf '%s\n' "d60bf9a01b385a38ab79b78bc627feefe3d8a67114e6383454619d8a45d28868" ;;
    spec-v0.1.359) printf '%s\n' "f83ef60a354247333fe40e359ffb63c0787d925b9749e423423ab137b69c0357" ;;
    ui-v0.5.577) printf '%s\n' "1a66e8a2811ee58c0d03892f4c7df8c7ddbf6ca29413f9d97017049081ff096b" ;;
    spec-v0.1.361) printf '%s\n' "f86efed6b604faa0869d0fb42e3314b92fcffcc8b962d9781bea4c3ab4598031" ;;
    ui-v0.5.578) printf '%s\n' "a88e3aaf6c820328b4cd42d969961e63ca4be1ec46aaf1d66f71eb2c364e9b82" ;;
    spec-v0.1.362) printf '%s\n' "29af8f0702acbc249b8ef0484aabe2bcc246105ecbbda89ba6cc982544d79fca" ;;
    ui-v0.5.580) printf '%s\n' "4da00c8b8de2ec254f86b8eb4a7892ca5279f2d29abca6e0125d507ad15bff9e" ;;
    spec-v0.1.363) printf '%s\n' "9fdee6b325c6b20d69c5938ae99b4dbb0dbbed97c46511847332731c99327177" ;;
    ui-v0.5.581) printf '%s\n' "03f477776259445d9750f36251179cc3147de832dfa2bd8550fcb97b68c485c7" ;;
    ui-v0.5.584) printf '%s\n' "8334a68e64b6766e1330228c49c42feb082b679034ccee75d6127c0028076f2c" ;;
    ui-v0.5.585) printf '%s\n' "e65ab94199c7657e52f796d7660dfc4e2fe73a02c5e334f915342339b66fa857" ;;
    ui-v0.5.586) printf '%s\n' "9f1918ef1d6168d3f87a961f66163a1138b00848f73360faa6b8110faf88a18d" ;;
    spec-v0.1.365) printf '%s\n' "239a13f2835e93430b3d75e2137a529cf5f4efc48464155d38fb9449a3c63f9a" ;;
    ui-v0.5.587) printf '%s\n' "40f75fe76af62c01d74917023dea368fcd32acf51b7040767c03990d5e45883a" ;;
    ui-v0.5.588) printf '%s\n' "32cad7825c543f7353b8e1cdb468e86b0fdbc50181e9ef6be953c5f0586e70a5" ;;
    ui-v0.5.589) printf '%s\n' "1d8b8ff4998a8a928acf5289400c2d6ad4100c8fedd4ad5775b2f989168fcc7c" ;;
    ui-v0.5.591) printf '%s\n' "5f5cd86a979b6401903c20d3ebc3eb7944456763417597f8dff49d2f292617d5" ;;
    ui-v0.5.592) printf '%s\n' "d038a78d943de1657154926d2f03e7fa8e40e69785b5154db1fd1bcba048f43e" ;;
    ui-v0.5.593) printf '%s\n' "0131c4b30737ac755cc123df1e8813c6ee4552b8a23f64fe5591af4d0929339d" ;;
    ui-v0.5.594) printf '%s\n' "eef841ec45f4b29fc55e742f0826adcd4c88b5b557d209bcccd56179f958b781" ;;
    ui-v0.5.599) printf '%s\n' "3c2aaf168a431b112fd6c92df0b5eaec88009aaae5584e08c9ac9b002fcffbd2" ;;
    ui-v0.5.600) printf '%s\n' "f4f63db1c93689dcff608dcf67b6ef26b812d009913b5082382a87d921abb3c2" ;;
    ui-v0.5.601) printf '%s\n' "9e3a3916c96c9eff177d149146f39b49ede62821aada3b4b3b163ed52066cc76" ;;
    ui-v0.5.602) printf '%s\n' "16a623e607efef52586aba652ad03b2ca5f91644aa0f6e9edc20b759f254e5f3" ;;
    ui-v0.5.603) printf '%s\n' "ad3ad71df6fc612b4999ccd00d1a89eb4f927167c963c7e736b21ece34c6c7c6" ;;
    ui-v0.5.604) printf '%s\n' "f95a162a2059dfcb89431ebc9631a2d41ecb244df9280d22a5f319892d5b0f00" ;;
    ui-v0.5.605) printf '%s\n' "abbfe8ecd583f4f1f8f7b2b98246c928ac9aad3e879b10429b9f964f9cea7c18" ;;
    ui-v0.5.606) printf '%s\n' "d675eb0efecef77c085d3d3537588f748b3047984a374045bb3451e99974d688" ;;
    ui-v0.5.607) printf '%s\n' "53195867ea20745137a6677a9a28efaede4e1f080943eb804ea8d28046d6022d" ;;
    ui-v0.5.608) printf '%s\n' "8eb8da56adec254bd0a01afe3038664caa8ac8e9d08f5807cefb248b928b7782" ;;
    ui-v0.5.609) printf '%s\n' "c9f14b308e712aa523e96174c9611195a12723352255cfea2b398f51be17a2a4" ;;
    ui-v0.5.610) printf '%s\n' "fd4c83b099501049476aff0950b850c7d0cdac8352a7819785596b2455ab3802" ;;
    ui-v0.5.611) printf '%s\n' "1d4fc8ee5891114f71bfa01ca5c0f3f86c9bef84a7e78fe8968c9a3c071d8ecf" ;;
    spec-v0.1.369) printf '%s\n' "0ca262c772f98d3d638b1f5a42422eb979d4366b278a29da38366c160fb5c9ae" ;;
    ui-v0.5.614) printf '%s\n' "e08fee632f5a55867bc87419761be2de18d70ea0ccd2742e351e39566a7cd2bb" ;;
    ui-v0.5.615) printf '%s\n' "fea95671860851593e488a6f443ced2041a49fa4da29085a3036446807179dce" ;;
    ui-v0.5.616) printf '%s\n' "df2988b2566b47db3790f55c7f71751f86a109eef199fdd49f476eb6d46629c8" ;;
    ui-v0.5.617) printf '%s\n' "009a459a4259694e7c5d35a6d0cb9ba21d3f5755bf7aa591fd84b32a945f2fbb" ;;
    ui-v0.5.618) printf '%s\n' "6538b6a2d7bf3a99c34dde4b0bc93052b1835c60e7c8caf20869f2c38aa76a4d" ;;
    ui-v0.5.619) printf '%s\n' "d6d950e8a36101007ad28d1f8f14cf6442f85f2439535e26ff21a6fbf049dea0" ;;
    ui-v0.5.620) printf '%s\n' "3bc49c70dd7efb19a180f5133b78dab1a58695f97819a944296db208d2327a6e" ;;
    ui-v0.5.621) printf '%s\n' "84fb4f03642ac2d13e286dc1c0b9035d9440897dbb8634dd8e95e4be65c9373e" ;;
    ui-v0.5.622) printf '%s\n' "b28255d880e731af8338ee9736ee400691d63d38ee60f7e1fc4b0a296dbff3ee" ;;
    ui-v0.5.623) printf '%s\n' "750ac7295d7858ba9978ec5c33c86778ed68e2c50eaeee5dc5c6421d3ba05907" ;;
    spec-v0.1.370) printf '%s\n' "d11bf26feedc708dc7d1eebae7420d49ebdd2edabd160f2291ece1cef056aaec" ;;
    spec-v0.1.371) printf '%s\n' "c76296a57ad3c442a801203b2209a757a461a895ed1c68d3fcc699884bf5341a" ;;
    ui-v0.5.624) printf '%s\n' "0f37d7910f3895bf68fad084e75eb3f4e11b6b11ade20502df2773af826ad89b" ;;
    spec-v0.1.372) printf '%s\n' "889de050c08a9f6caa2dbc0315b7d1d70fb61f8b36531dacd3cf429e74ef8583" ;;
    spec-v0.1.373) printf '%s\n' "57fc8d046659b8c71390121e746b86fedab7c073df5109a5a1530a6bc2c982ac" ;;
    ui-v0.5.625) printf '%s\n' "17a7f33f1671bc0cb354a02e0f694e46ff3c75d54a21db75c596e3232b7ab013" ;;
    spec-v0.1.374) printf '%s\n' "b8266d5781b3a52e659f8869bb486a015f263b9f7d26f0e34a81286c24d1d066" ;;
    ui-v0.5.626) printf '%s\n' "7ca967eca4aee7d3070cc5c38b5d3ca7dfcba5e85017349e36df65907e7ac275" ;;
    ui-v0.5.627) printf '%s\n' "c76920501f93598a7958b2da9b08605684121be3b289da162e74c1c1f48243c6" ;;
    spec-v0.1.375) printf '%s\n' "86305bd8b271e8194084317d8abe4e5aaa4d0b9e26f30e3fa0e8814a82dfdc15" ;;
    ui-v0.5.628) printf '%s\n' "90f78c9c1b845a6e5e8ae8ee6023f97d2b28057e1bc418aa2114319d39578c86" ;;
    spec-v0.1.376) printf '%s\n' "feb639e8420d8f41bb6f7386807e694e871451c812965b8d5d3489d83ea2dd77" ;;
    ui-v0.5.629) printf '%s\n' "01799101e0a74e8854fb689f71afb53941cd90a624f80b135bb82ba90d9019ad" ;;
    spec-v0.1.377) printf '%s\n' "7aa00c088fc1a00ba99cf6110be56cfcb20691bb05731742693aa14f5e78daae" ;;
    ui-v0.5.630) printf '%s\n' "182d625ed20769a891aab02688ce249b8e89a9f51c3b4aaeae31423bfd371958" ;;
    ui-v0.5.631) printf '%s\n' "c29231adad0f7f47d84330f24365b6204555053546110f6cba0dffce340b2fe7" ;;
    ui-v0.5.632) printf '%s\n' "363fc9523690a6ab090a322eb25e3462abe5aab7dc3838b54f28da3c07d6f6c7" ;;
    ui-v0.5.633) printf '%s\n' "f096a5ac33b4eead8e26b8baac8977c87f5625f6af36831107129187b5e62562" ;;
    ui-v0.5.634) printf '%s\n' "6ba09e3c3170f9bf365fae06ff4c2150c36d57ad3cb61b98095ea26d42e4f92c" ;;
    spec-v0.1.378) printf '%s\n' "8e8c77d5b9bfa06023543a485df036515df627292c18865c148c16ef1a9d83ea" ;;
    ui-v0.5.635) printf '%s\n' "c6e98706400a881700c86e5378928b54a401341edf4e816bac5b61f6617462c0" ;;
    ui-v0.5.636) printf '%s\n' "ad74bcbebb849d2566f8252c964783c083e39aec05b673fb1c656710327b5951" ;;
    ui-v0.5.637) printf '%s\n' "22c42ad95af28db1f411d0afbef938d9b36f597490eecf1d2b2e16e993c80d9c" ;;
    ui-v0.5.638) printf '%s\n' "3b052953402f7da58c5f45843197c49c2e63a206ab72c896c1b666cc382ca186" ;;
    ui-v0.5.639) printf '%s\n' "f8b1c2ff0c2be1af7b31ce212795cf83fc2af3b4615c1253e4704e04a27ea303" ;;
    ui-v0.5.640) printf '%s\n' "fb0f1bc069bc893647f6300ab77ca79fabf1fce09974841a773ef59edf7257c6" ;;
    ui-v0.5.642) printf '%s\n' "1c1f706d1f54b1ea4a7ba27254bf69b972911dff9ac42eb00b3efac1ccee7efd" ;;
    ui-v0.5.643) printf '%s\n' "6cbc16d82a668ee815791af4ebddb6096f0c47a939475951037c51e113ca19d2" ;;
    ui-v0.5.644) printf '%s\n' "b96eb109195fcdb1cb2c2d4939ba1e69b9a48887d1e2baa49ac98bdc29d3f1b0" ;;
    spec-v0.1.380) printf '%s\n' "30197dd682521859292aed9962b24cb27565bda5641e7d81d382e839885047a9" ;;
    ui-v0.5.646) printf '%s\n' "84708088edd97235ac3e1c611962900d9d6f72fa7be7af6ad028ae16a1d11508" ;;
    ui-v0.5.647) printf '%s\n' "c173fd25e732a75c4f911be6bdb748a80df27aeb050d0566bfcfc24e0fd389d6" ;;
    spec-v0.1.381) printf '%s\n' "a98e08ee224df41a9cc0d9f796eaff5b16aa3eba8a9c78552aa83b566acddd92" ;;
    spec-v0.1.382) printf '%s\n' "ef8ba8e1e02aed0b69caeca24cafcaecc36493ad88ea641a0d063c96e1769490" ;;
    ui-v0.5.649) printf '%s\n' "9a3ae888fde71114f755df9630f7209bc0468483e64c813bcbf03fa360da24e8" ;;
    ui-v0.5.650) printf '%s\n' "0a88e1d4e620a58ba0a9c7ab7763ad06477f036d44742097b7023555a5163300" ;;
    spec-v0.1.384) printf '%s\n' "60e3ba9dfd5f39907ad1ac70e0ed2678f5bfb58770d3b57a0babafba9bbee752" ;;
    ui-v0.5.651) printf '%s\n' "9405935a6a0ae63649d67cd0b65b8c3720712eb4a33b7748435ca0d200d68d91" ;;
    ui-v0.5.652) printf '%s\n' "86c09466bde57b17d8857c59fe29a4c67ac933d4944163231eb1b31f590e3b24" ;;
    ui-v0.5.654) printf '%s\n' "7f2a8e469980079f99070871d5c39b7f9bcdb777281baac529fe3726514d52ff" ;;
    ui-v0.5.655) printf '%s\n' "2667de530f6591dfb0bed80b1ad9beed5686b8823ffa70bf783963b745e9e19e" ;;
    ui-v0.5.656) printf '%s\n' "d3491a99bd1eb9a806fa137b8ec637e651562fb234d69801dff509abb0f82be3" ;;
    ui-v0.5.657) printf '%s\n' "c3b0377363eee7af4f4caf449d7b44ac05ff5f4fb4159cbb9fe9d0a09fbeb278" ;;
    ui-v0.5.658) printf '%s\n' "ed00beb8d11ee8061087f77aa6785f44fd5899f850957a2af7b3778516923474" ;;
    spec-v0.1.385) printf '%s\n' "b560c351441a148e30669a5336aed81aad4c7e1a04c0cb699c76e0390be4d939" ;;
    spec-v0.1.387) printf '%s\n' "e5ff61c541fb0bf86e2c532aab94c983542193c32d4a0bee09299a875c350108" ;;
    ui-v0.5.659) printf '%s\n' "9e875307c1127286f906a5e30976f7231b72daa0e400c41ad6651e2ad5be29f1" ;;
    spec-v0.1.388) printf '%s\n' "09f8dd03fdabb774a88943909a4e0dc092f615c49fc5ed934bd78e310a76dfb9" ;;
    ui-v0.5.660) printf '%s\n' "3ae526d6e2a3b70bd63089c9fd3a58e8ab1302a79aaf1760b7a313dba69ecdb3" ;;
    ui-v0.5.661) printf '%s\n' "9adfb4c0bb8bd434f72e32cf4d678c1ac935dc3457a80eb7fbb7f93e331cdf8b" ;;
    spec-v0.1.389) printf '%s\n' "5df46b509d183b441995ae55f4683dece5f630489bdee532d1c550ea7457acb9" ;;
    spec-v0.1.393) printf '%s\n' "2586434867ad5eb24eb6b98c86787172acdc4169ddc727bdb2c9e63c323e5f95" ;;
    spec-v0.1.394) printf '%s\n' "224d9dd91fa69c4e81d58f56f6f088059ec5be5e23c077f294fc576beb1683e1" ;;
    ui-v0.5.665) printf '%s\n' "a2b7f4a86a44b9af695e23290940892bd9370e3c2bc89a60e6e336d81e501415" ;;
    ui-v0.5.666) printf '%s\n' "b42283bc45adcdb6c481f077910214e2b9f28224eb916f5ab7498f32ae54032b" ;;
    spec-v0.1.395) printf '%s\n' "e07b72660ba466151a7e8c5dc153ff2a5ff631054e067df9542389de66779799" ;;
    spec-v0.1.396) printf '%s\n' "e2fadf6f5f6ead77ca08da60872bf0e0cbb569ddb2dd83cf0acbc8f9326734aa" ;;
    spec-v0.1.397) printf '%s\n' "acf1dd13604ae60a99c7985f8f2e8e6dbb6183da33854fbeac0952b93e507c55" ;;
    ui-v0.5.667) printf '%s\n' "7509020d3331be59bf707aecf75cf567a6f19c02f8769beaf2abca37393258ad" ;;
    spec-v0.1.398) printf '%s\n' "37d15dcb7ae78550620ecd0281fee4ecf9005b2d9542ebd72195b4268f2c08e5" ;;
    ui-v0.5.668) printf '%s\n' "c55f614de922d578bf7f3fda5ca217d12f5ad2a642e5d1a8ae178bbf0da64d09" ;;
    ui-v0.5.669) printf '%s\n' "040d2a32f2910177acf6cb9b0906603a4d23f091937e268de274d11d1bf6ac2b" ;;
    ui-v0.5.670) printf '%s\n' "acb490177aee255fc9c047e8418cc1dfaa283cfa19b0e033a226bd1d57a3ea23" ;;
    spec-v0.1.400) printf '%s\n' "926a0a660907d9a2b520fab70f79ea099e55e65ff60e089fd5d3246f7d2d8bb8" ;;
    spec-v0.1.401) printf '%s\n' "7da525a607e7f7dda58fef6d654026fad5544a1adf22d02fb836010d24af152e" ;;
    spec-v0.1.402) printf '%s\n' "c85d5504438dee74667b8f7b781d9a29b7b032d1d5e10218e9ff364961d50156" ;;
    spec-v0.1.403) printf '%s\n' "ad4be5cb9bb828c7bc9824af7183e7f2aa14a0d7ad591fe81ba8b17e9b0cef62" ;;
    ui-v0.5.671) printf '%s\n' "09b0a74dc2cd50058ccf9b755057c0c1dca963fb98fb5c3549636af367d95643" ;;
    spec-v0.1.404) printf '%s\n' "d5269e7c763cf6bd638462cd8312320c617aa16727a4a58841968f2110382f9f" ;;
    ui-v0.5.673) printf '%s\n' "3199a3e058043097fd87d05f6694912a1c51c537d6d49c787dcad270f79449b4" ;;
    ui-v0.5.674) printf '%s\n' "e527483d5bb202c9ff45d46278c9b9e2e40c17acb1f2273a164ab75b728ccadc" ;;
    spec-v0.1.405) printf '%s\n' "fb834cd733941e51bcd12bd3bcde6f2905956d687672b5943acb52e908efa6bf" ;;
    ui-v0.5.675) printf '%s\n' "8628a2d9dac9469a0c1f62721170c2157dd35793f28748261e38d5d171d05928" ;;
    spec-v0.1.406) printf '%s\n' "ad8652a8bf40a55f3fc9a5180084d27f2fcda1260e301ba0490e0820cfd06898" ;;
    spec-v0.1.407) printf '%s\n' "1bca08b90f933e454db0c12abbcb0e8ba35b10ad67b2f0de4b8ec6d60017c169" ;;
    spec-v0.1.412) printf '%s\n' "6dc46371f9056d434bfe6205233e8190b83057c96b11686d1468232c28284daf" ;;
    ui-v0.5.676) printf '%s\n' "ead2b03c7c6be5a1408d0ebdcef5ab19bca242c53fb1666683bcaa8381252ab6" ;;
    ui-v0.5.677) printf '%s\n' "7376ab6a83333d3010f4bc0fb086e316cc5fadf92054c962abd9a60a1ba95ceb" ;;
    ui-v0.5.678) printf '%s\n' "ba1aa9618753bce950ae1bf0eb16bbd84dc251393e660224741e3dba1969bef6" ;;
    ui-v0.5.679) printf '%s\n' "9e204182748f67833ceff9a79cc331e8577f229a16f6318cbe837f69afb45764" ;;
    spec-v0.1.408) printf '%s\n' "8091adaf8838e974ecedd66895132ea64d59505c7f5418e427e93985e1643a17" ;;
    ui-v0.5.680) printf '%s\n' "ad97cdfeae8c294fb9da9d80125ef2ffb62aeab5f1afeb2433f612ee499bc930" ;;
    ui-v0.5.681) printf '%s\n' "3a655e8e6f156438dd68e9c77189db5447a676352578091bfba06d2796d9cf35" ;;
    ui-v0.5.683) printf '%s\n' "9c3b49ccd076008f2ec7b308fbe443dcd8fa67e9ba3190c10b8796acb50cc07b" ;;
    spec-v0.1.409) printf '%s\n' "8f16b72f2390124407521c6b4b69b715af79899e557b4af471a7f69aa51bf701" ;;
    ui-v0.5.684) printf '%s\n' "ff64080d4f4d7079271bc7cb955c296665d5c55ecb3b393915751d03af705583" ;;
    spec-v0.1.414) printf '%s\n' "6e657b1f19caf92570dee572a9153cf19350632237a483acf8306b1fdbd119d4" ;;
    ui-v0.5.685) printf '%s\n' "1c783e4be6f7cb1ce9648e3e562c70368ae20899b3e5e6d1ec890dcc4c7d7da0" ;;
    ui-v0.5.686) printf '%s\n' "4a0d0a6658a9e1847d01857fbdde563dec95ae269ca7a93bbf73ba3da69bcf16" ;;
    ui-v0.5.687) printf '%s\n' "d73c505b474a8bb08b1a9d720342b3088aee989d9a5724cff652bf323aa803d0" ;;
    ui-v0.5.688) printf '%s\n' "3d711a487a4fcbb63c323f6ea477183e3ad9c4890f20adb5dc018e654ef9118c" ;;
    ui-v0.5.689) printf '%s\n' "aa48a00fd72a948a3b6082525bcea772a4b2306fff67afaf6eb3a6abe79fac86" ;;
    spec-v0.1.415) printf '%s\n' "a3700976e030d0b14d11f6d6c671e9937fb2160f9463ebb438c1ed98727f380b" ;;
    spec-v0.1.416) printf '%s\n' "c6d42a9a17c8596a0b6a3a61367622f01c9af01c9a9b667e74aa96a924bbe176" ;;
    spec-v0.1.417) printf '%s\n' "e10407c1456338f81a488570853b692325702e4c5390ad777d3491119f8da807" ;;
    spec-v0.1.418) printf '%s\n' "e153b4de8fdff401c6884a0719d6e72c296556eed1c791d3d34bde54ff5d2d8e" ;;
    spec-v0.1.419) printf '%s\n' "7e7284c482ddcf62e0fa8d8776b35b98bd08b380756fdf24caa6b63d12a4bbaa" ;;
    spec-v0.1.420) printf '%s\n' "459f253f40679c4fd184f9e8d67cd7a6c9494e3419e97e6161fd1ca8350be5bf" ;;
    spec-v0.1.421) printf '%s\n' "9f3951c51ac7a9672d78f1a52f8aae441d275366c11efd94f295d7b4304bff86" ;;
    spec-v0.1.422) printf '%s\n' "998a46248a66d11f1cd5dc7c6b950963a3f4df84c3a172f56eb821263d8e227f" ;;
    spec-v0.1.424) printf '%s\n' "128d87c82fc1705f6a93a8cb4a559ec02307f450ce1b805c96d63a0b09de5394" ;;
    ui-v0.5.690) printf '%s\n' "c693975469b0e278cddfe1e1ceaef1261da162080cbeed1674b7ad37a53353d0" ;;
    spec-v0.1.425) printf '%s\n' "4571fdae31096f2846a7106f69144c06c9146584924e1e7475cab1019e721855" ;;
    spec-v0.1.426) printf '%s\n' "4f94612ecf8b34cc1d1cde3e33ed8501fe1613da12884bf5f3719b76e6a88d71" ;;
    spec-v0.1.428) printf '%s\n' "4a69d85a2c45c1c450de02c81bb59efb7e8e758acec488c9320ec9914c252069" ;;
    spec-v0.1.431) printf '%s\n' "e0cb8abdc555b4f4d6c11540e0e051fff3548112ed829432d9cb052706405bee" ;;
    spec-v0.1.429) printf '%s\n' "744b2636bdafc852d8dfd846c3523d0ed3c1c49e384afbb0386d5ca7cf4c954f" ;;
    spec-v0.1.430) printf '%s\n' "b368a30d1767cc04d2f024a70a91a2f348c4afe8bc4cc3a777ccde4163637657" ;;
    spec-v0.1.432) printf '%s\n' "0dbba8772df9694e28bd934fed6f99e4fab5ed6aef00547b443efee283be1348" ;;
    spec-v0.1.433) printf '%s\n' "a175a9e8e3fd52c3eb520c3cd47a805612cdf9b23efab00cc2f49ac2390b1e78" ;;
    spec-v0.1.434) printf '%s\n' "1ed9c46d4dd6b8e39c500c93d2e2fb7bc8f5a41b8a6cb191cf47f4611bde4c2b" ;;
    spec-v0.1.435) printf '%s\n' "c76ed2c7c94c034cc75f8b40522582ca16d128693f2cba5b29aab7524c36f7c6" ;;
    spec-v0.1.436) printf '%s\n' "1fe7d9ccf02fde7ac475b8068d7c1f63b8c8507ff36ef89beb8897e3f02aad44" ;;
    spec-v0.1.437) printf '%s\n' "99cc952ffb4135c3a62c5177e562842ec200ef2cdd29e754b45e03dcbcc25d46" ;;
    spec-v0.1.438) printf '%s\n' "cf530576890cdb3512baa8bd5fac1e9ea8964229a2db8ae174997b139d14ec77" ;;
    ui-v0.5.695) printf '%s\n' "ee299be648465b61c3789b518b5ff81d5f3daa2b5c13442efbed8edcc5fa586e" ;;
    spec-v0.1.439) printf '%s\n' "6a5c2affbbd8e0b665e26a0b21162c2f5d12c4c734a870ee09b24ef163c1e3b1" ;;
    spec-v0.1.440) printf '%s\n' "b123eba5b50976b78b279374b71459be0c82b5e7353e23ef74febab8a21cd39b" ;;
    ui-v0.5.697) printf '%s\n' "1f9dd7e05cfbcebc34df91013bcaec313f253bb127c22956e80495f9f222b8e4" ;;
    spec-v0.1.441) printf '%s\n' "cc8374e66940fc8ac97c199644f02ef83f69bd9b4612a4db812f9367f042cd05" ;;
    ui-v0.5.698) printf '%s\n' "b6ae9b832c10729c1c1a1d2fe87ffe3cb8ffa7bf48cd46593898e43074131316" ;;
    spec-v0.1.442) printf '%s\n' "35ded064385f54e12f7c73f6c2aa64848a75450dcd7ebb4a54ab9e01eb0bb4be" ;;
    ui-v0.5.699) printf '%s\n' "1414d01f9df637157a8618c59720b1ccfe342281ab92fc26cb9d4388e95ec800" ;;
    spec-v0.1.443) printf '%s\n' "da8f622c1b00a81c118aebba2c0570e1d68f50695358b5ebc79022c17fd1f756" ;;
    spec-v0.1.444) printf '%s\n' "b111f07d8d6bb862d9b4ea5e7cc92bdd66dbda86ea55e9f1407355c1bdf4c49d" ;;
    spec-v0.1.446) printf '%s\n' "52a0027ba63c4bc85ff28e0ae6f85df25b8de42389faabfd00fc90124af772a9" ;;
    ui-v0.5.700) printf '%s\n' "f9d7722a9f1b5c6f37a5974cfdad85b212883d938dd0140decd03aa863602aa7" ;;
    ui-v0.5.701) printf '%s\n' "ef504a3434639d8aee26b397b79bd152cc44fc490e83c0cd96e8fb57f341e787" ;;
    spec-v0.1.447) printf '%s\n' "0a0bae96da2957cd201d6d0b3ebf6d93fa7cc9533ab1560e54d10de31e3dffb9" ;;
    spec-v0.1.448) printf '%s\n' "c1a9e2bc6ab6d36dfc55972082b192a0bd80b5a563fb552c4508e4d641ed8c04" ;;
    ui-v0.5.702) printf '%s\n' "fa1828b5074f162644b1f6e9a037047427621aeb9687ee7e517406d96f460cf5" ;;
    spec-v0.1.450) printf '%s\n' "54cfc5588f6f8243ea5e38df5a639391d6912a757d2234ccb089ee78b0c1f835" ;;
    ui-v0.5.703) printf '%s\n' "8ac2c6d955b37117cd44226593f1eaa45a1971360122ecb0a4e674f703fe8b49" ;;
    spec-v0.1.451) printf '%s\n' "796072c5791ec23b214eea19809eeeb156b132eb0f7b7ef0e52876b4feb0d39f" ;;
    ui-v0.5.704) printf '%s\n' "4ef56311b4e09d1a01cd0bca1a701bbc88cd3f5e709bea68577b10041cee76cf" ;;
    ui-v0.5.705) printf '%s\n' "897473f86193604cb529a139b4e49b055366addd91ae2d019cdab08e142aed26" ;;
    spec-v0.1.452) printf '%s\n' "e7db86c03a89ea479015092bfc87c2c195ef95bad13a5fd0ba56da3e50f17c97" ;;
    spec-v0.1.453) printf '%s\n' "e2d935c6dc5ab91fe9d81d8ba5cd1cc0be4135b9cbcf9d0ae50b842de6ff067c" ;;
    ui-v0.5.706) printf '%s\n' "a88d5d401c9cdfbf3d60afaa6e90c2474b8896c422a692f374843ef9b4e623e8" ;;
    ui-v0.5.707) printf '%s\n' "fa79aaaa2b0a79f6b5e7d23c7e69db88036047a52f2c603b9c2fdbf661601ef7" ;;
    ui-v0.5.708) printf '%s\n' "0a818a7f79c1123343ce04b9e6c71dd9d2cbaa9e484d9f7926a9eb457afd17b4" ;;
    spec-v0.1.454) printf '%s\n' "bb7c2039a93a801b9879748d61208416212bcd61e19db19a92988fb2d59f7398" ;;
    ui-v0.5.709) printf '%s\n' "822780f138e3c49597fdc952425d540213183f64d428967ded8d156a085ff725" ;;
    spec-v0.1.455) printf '%s\n' "76d5bcf86930e04244143e833c7fe2420df7e3fbebb0b7a931dd5533e015f713" ;;
    spec-v0.1.456) printf '%s\n' "7cc0f72790eaf075a5a6d62729e2d9d679d6360d77a12084ba197a387c4338d7" ;;
    ui-v0.5.710) printf '%s\n' "e109ead3a4cc27c9624cbb0a799f8f738f770ba8841632d00465d444eb891bc0" ;;
    ui-v0.5.711) printf '%s\n' "093df30da51cbf3d29609ecb053da651d3ad7868017be1af79a5310777424e1b" ;;
    ui-v0.5.712) printf '%s\n' "ca13b39a9bd3ff9591eebf7ea0f5192ea98b8ed260748d2247a429b7ef3edb34" ;;
    spec-v0.1.458) printf '%s\n' "46b0c909233be04b04efef3ab65f05fa80da8e2812f2665456af5e959f7702b5" ;;
    spec-v0.1.461) printf '%s\n' "f41d450b347aee99d913b3e7763ed72aaddc2f705c26b05f8622d5e9d732204a" ;;
    ui-v0.5.714) printf '%s\n' "bbfeb11bda63f6630311da86583784df075bc2bd93813b5ed97c5783bd4d61af" ;;
    spec-v0.1.459) printf '%s\n' "1bebee6e1e88c61449a8b1712d79891e1a5c3b1f58a68acc957fc07575ad6711" ;;
    spec-v0.1.462) printf '%s\n' "69b0f0fe72b3bcbc83a7b175954e6a2db11549e1dc2003dd179b3fbf75dd3798" ;;
    spec-v0.1.463) printf '%s\n' "c0469da1a9ff30c1461a5bf978cb355d76fc2d4da94170fdc0958976c56c03b0" ;;
    ui-v0.5.715) printf '%s\n' "675701dc6f92f4e0823c9048566968c78f8285291d8516f586cd1776302deef4" ;;
    spec-v0.1.464) printf '%s\n' "48442eac3f97714f583b19eecadce18a7d7bc0132711d89a1fa8c4527be7915d" ;;
    ui-v0.5.716) printf '%s\n' "be07938349e3e237df4af6f7b8041cb1cdcfbe5a19b53bcb68f36beccee205f6" ;;
    ui-v0.5.717) printf '%s\n' "03c9e77efa8041d7a8a1c06f6fa8edd14136406acbe90dd2b4ff1bbff568971a" ;;
    ui-v0.5.718) printf '%s\n' "fd88df2750be1b126846fb41615f20d7d513203a51c8c4906ad20e02c6ddca08" ;;
    ui-v0.5.719) printf '%s\n' "a8ee689cc0ef920943ae600d1d15593a238e29c655a9589c1ca33b21a2c97620" ;;
    ui-v0.5.720) printf '%s\n' "281c47fab68841f1e9d13fe63bde8f948d11fa0421f2f5997fc4ab3ed746da8a" ;;
    spec-v0.1.467) printf '%s\n' "42ee9f65f84a36110f7a617103d2c8a9fd4fac0ec1ec8437bed7fad4f9c58d27" ;;
    ui-v0.5.721) printf '%s\n' "2a2da9ece4607bbc0f7ab2e50a7d017965539ccf5d0974bb09296aa7930a070b" ;;
    spec-v0.1.469) printf '%s\n' "9984aa45f0a77bdaa3099874bc9a9cd9bf79d6e21a2b371fc1e6e67632e41308" ;;
    ui-v0.5.722) printf '%s\n' "cc9191487861fe8799f2049b854c2ef1c5ae5689068c27df60c560cdde824bce" ;;
    spec-v0.1.470) printf '%s\n' "b41c8f6466a9cc0cd922b7e57827941e8863064c15a55f99cc525a06baacfde8" ;;
    ui-v0.5.723) printf '%s\n' "7bd78216b4313585d76f704e7e94a1f8b66839a1a7b9adc72852c14fc6693756" ;;
    ui-v0.5.724) printf '%s\n' "73bfa4d6fd2577c36e82ede54ab659975c6b829c1079ce1b1dba3de2d91ab6c2" ;;
    ui-v0.5.725) printf '%s\n' "fddd40532c8a7c5df0b769480367ac7166eb452da2f147a69383e5d6223375bd" ;;
    spec-v0.1.471) printf '%s\n' "2e8cc1c4d41fe39a86fa1a25532de1bde4d6462232b0b11054151e891134fdc2" ;;
    ui-v0.5.726) printf '%s\n' "03cf5807c62a71b67b5fcc5f4d29ec54b5dc3e6970caa9ea73738f749e482e26" ;;
    spec-v0.1.472) printf '%s\n' "7c5cef76990ed88ea7e62e8feecf8b25821bacf47d82b6b1fe84a99d0de8a590" ;;
    spec-v0.1.473) printf '%s\n' "2ee809f144aa706efde526a658df300b06963599bd5f0d2d16c56652a67d839c" ;;
    spec-v0.1.474) printf '%s\n' "9acd2586d20b3f9e9e23c47e3eccbfed14dcd8c729c3d2c2328424c2fdafd6f0" ;;
    spec-v0.1.475) printf '%s\n' "64a1e44609d159b9b1911d85e37c9dc38d18c07e9452e60004dba89a956a26df" ;;
    spec-v0.1.476) printf '%s\n' "88293e4bcc79608b2adcec1fe6b9dc2f887edc614648f9c0f35311ed46c2a6b1" ;;
    ui-v0.5.727) printf '%s\n' "71fa616d108af8991df38c5f4b3ed613e9ab7dec684f697861f5edd41ed4aa0d" ;;
    spec-v0.1.477) printf '%s\n' "aac4f516745751a054151537d469223b4639e90ab432a30e5370c3fe3d943094" ;;
    ui-v0.5.728) printf '%s\n' "98335e20b75749491b39e7ebe09a7f365d4865b0f1788f00064c27dadb754d7c" ;;
    spec-v0.1.478) printf '%s\n' "851109117779a3b7ac1c60bcf230172d9c227e4248ec89492e38a45d37335c5f" ;;
    ui-v0.5.729) printf '%s\n' "5d512698617584ffb13dbf6ce8243c1a3a046541f5f794eb0df3e8cc3f02318a" ;;
    ui-v0.5.730) printf '%s\n' "65fd929de3aef398da2630ba498507d9f4e5763cb6d2aa6273ca3ca2cf94045e" ;;
    ui-v0.5.731) printf '%s\n' "807362d2a279160052a7e2299258a5a9b977fcbb5595b9946f9e12a18eda6c3c" ;;
    ui-v0.5.732) printf '%s\n' "57bcfb8a27e9dbec5eadb60fa678b3520a2f7f1ba8b9e9cecbc53b1b31881fc2" ;;
    ui-v0.5.733) printf '%s\n' "5c39fa06fda8ac1f64288ad0dd5b431901c617a1c9abe0fcf5b20c53788b5677" ;;
    ui-v0.5.734) printf '%s\n' "409d00b46dfb54a08c9470320d850b4b910c22543a2c23e1d26b9a80acf3f2be" ;;
    ui-v0.5.735) printf '%s\n' "2a33e1aa54fc1bfa19944f010fc47d7b18c1334af5b8ccd0d30cfb5cbf54e514" ;;
    ui-v0.5.736) printf '%s\n' "5e2daec66b3db2602206c1ab4c440c8cbe4961b88e71bbcc9fdaae32872924d8" ;;
    ui-v0.5.737) printf '%s\n' "c20fd43d61a8a0602f02c1eddf87e5c8055f688bfdd5754bacddd126ca6f240d" ;;
    ui-v0.5.738) printf '%s\n' "aa5d26cf56f09227b12c736846429d8804809a4112bb225eecf009e2e527fc21" ;;
    ui-v0.5.739) printf '%s\n' "fd7b5ae58060e4673568d3120b6d1ab6412c4c367a55d3e5f48e200033e54b6f" ;;
    ui-v0.5.740) printf '%s\n' "502884caf5804c68243215ab8778320bb113507abded679074cc5f8de9b80627" ;;
    ui-v0.5.741) printf '%s\n' "3285e7590e0666f2d70f8f7bcb91e6de83e5b120473794698bc061da414e5df4" ;;
    ui-v0.5.742) printf '%s\n' "6d3a6ed52bb5833f438ba8678c4feb6b17826effee4475d336b967e456af1d26" ;;
    ui-v0.5.743) printf '%s\n' "e8c47a56e53fc52cf1179c7d0a5be115995870358676c184dec540881d200e5f" ;;
    ui-v0.5.744) printf '%s\n' "fe6cd035db2c85238f9778524994049c8f4d1dada74a3c04d09af002d000479c" ;;
    ui-v0.5.745) printf '%s\n' "3a2f31d2c82c0590ff4a673b0676f47cb6035789bda58d1261854f5b8495c810" ;;
    ui-v0.5.746) printf '%s\n' "edfe5bbc3e7407237756dc29a1fd60a23a23ad9176a5e0fa80368045c62ba14e" ;;
    ui-v0.5.747) printf '%s\n' "887aedf6ed0adcf17ffdcca16e103074592d679a2c5a5aaf6cfb441b45ffa00a" ;;
    spec-v0.1.480) printf '%s\n' "2b835085693088c3f52f7358abac2849e6a24195a9b9b8cf684a752232e01e94" ;;
    spec-v0.1.481) printf '%s\n' "b56a919e31529cb8d94e170f82f0be957b5dd5822d128a0d2166a860ceb00654" ;;
    spec-v0.1.482) printf '%s\n' "446f95cf52083d3b931625431c327809af9159d4b49da7810d7d6d09e6b49958" ;;
    spec-v0.1.483) printf '%s\n' "910a0f020011683a3d870c8c8db8e399ae5fcac7e3559bc1f23654eb0babd973" ;;
    ui-v0.5.748) printf '%s\n' "be483a9ee94f5188a407b441955a37384a36da2de1a797a73fa3b928ccc0dd63" ;;
    ui-v0.5.749) printf '%s\n' "98914b740b800407df2810f3119936fee729e7a0ec2debae299c4c419d6e6cfa" ;;
    ui-v0.5.750) printf '%s\n' "958364a845ffc9c8245fd23c33d45e4c90cab71faca9d276cbc6ab8c5e921c56" ;;
    ui-v0.5.751) printf '%s\n' "202065a695fbd2fd1357f304e01ad10df1508ed681f337c1f9d939df7604599e" ;;
    ui-v0.5.752) printf '%s\n' "57e587f3b219146e60508263cd5e2466f0ad62f62e64626b1e913e78ca8d5969" ;;
    ui-v0.5.753) printf '%s\n' "dd716720e922819d8309095bc625114e96abcd476db2bb820ddbefa12c7b2c99" ;;
    spec-v0.1.484) printf '%s\n' "61ad55931a2402322b40f13e276330c6eb538216a42f816657f6532a9955c4fd" ;;
    ui-v0.5.754) printf '%s\n' "1221372a57dc54c03fc2978d2b801bf21db2dcc2340e218c8f949c8a98de080e" ;;
    spec-v0.1.486) printf '%s\n' "3aa9164fd108f31ceb92a44b2846739e47a46954f09436be2485b12246353bd7" ;;
    ui-v0.5.755) printf '%s\n' "6fc90d0f7b4f7661b22ad6e5eb3d51241bbdb612da5781ee0c8751d6430c6460" ;;
    spec-v0.1.487) printf '%s\n' "9b6af4f482cb0dae99ad31de39fcb5db64b6a2484322d3a86af38701fa793b0e" ;;
    ui-v0.5.756) printf '%s\n' "e5c9a05d1b0dfaef86b341a73f5f2b7ff64afe46c12e3424e60f3cb162217007" ;;
    spec-v0.1.491) printf '%s\n' "3a799ca1c6f9ddd9a7bccc51215e91177a0aff429aa133b06bde149f1b7d373b" ;;
    ui-v0.5.763) printf '%s\n' "a85664fc4ca82b4fe646d800e38bd8ec56bff4ff6c88f2b2bc072f5734bd3ccc" ;;
    spec-v0.1.489) printf '%s\n' "092df6129ae6966295c5764d7a8a75b0281a69d091ea63d057f32132e1279863" ;;
    spec-v0.1.492) printf '%s\n' "6e48bafbf46f81dda61350b4edc10c2159b830f5a9c726ef189277dbb4937b3a" ;;
    ui-v0.5.764) printf '%s\n' "5d6cb6a9c3283c9f7c6758c7e022c96a88379ee3840ca5de662e2848f1a29bdc" ;;
    ui-v0.5.765) printf '%s\n' "3cb01f635b31e9eb305a2ca8db98f64d32cfcaf819a52169c853f16ad717160e" ;;
    ui-v0.5.766) printf '%s\n' "824694bc8975a93930806142bb5cb7183591f3e1bdd39b8e5e9a69a5709cf4b3" ;;
    spec-v0.1.493) printf '%s\n' "3ff820bd21b2ce57b4289b5637ff6b96cf8d9cfd4a6aa5d72c59c3fdd37ee1f1" ;;
    ui-v0.5.767) printf '%s\n' "a7849071d664b4be3374c77d6c8113b3de8df8202b7ab8f14399bccb6ba8fef4" ;;
    spec-v0.1.494) printf '%s\n' "c068c7fb3ab93eb520b81becd8efb08e78c849b9edb79d51342b95e856cbddd3" ;;
    spec-v0.1.495) printf '%s\n' "53de0fb867e75f8332083132678a093a99b74f65979176fcc8f9cca9c4a3d866" ;;
    spec-v0.1.496) printf '%s\n' "834741ddd581e8889ffad4620b47577a0ee2b0cbc039173457101181567c363c" ;;
    ui-v0.5.768) printf '%s\n' "92e252e21d7a13fe089b39636def3f9c3cb128faea8ac11a0eab77f5db3d03ec" ;;
    ui-v0.5.769) printf '%s\n' "e93cab780dba16453a9fd7254c40f2327033c5e74efb6b2575ae47791d26b065" ;;
    ui-v0.5.770) printf '%s\n' "58ed675f6b59fb39578c04581b5b1d43146bb6864b7f050f4eeef01019844cf4" ;;
    ui-v0.5.771) printf '%s\n' "bb668564d9b520639908b1e3fff5120ffa7f7e9c23ee07967d709f4b57b513d0" ;;
    ui-v0.5.772) printf '%s\n' "6d22649135320cf53657a32829f79b2b0865d475ac39e6f8120a6fd26e459933" ;;
    ui-v0.5.773) printf '%s\n' "e568cf93d65884a92a9ad629b2a3ca1312c52fa51e708daefc3355e5175e6429" ;;
    spec-v0.1.497) printf '%s\n' "b826e8a93059c89482d54b74452f96d119950cb0e88eba7d9b43cc7f8207dbf4" ;;
    ui-v0.5.774) printf '%s\n' "4d667798b3157d905be9d0f6c4dee2e1e9a85c8c8d776d3a6d00f35cf23c093b" ;;
    ui-v0.5.775) printf '%s\n' "52847d92dfc46453a5bccfaef245c5fa3c549dbd04fe48a64aef97ba0c3162aa" ;;
    spec-v0.1.498) printf '%s\n' "5f4398f6d240915ae1b598a390726370420b57d0b717aa52bc7e1706adef5a4b" ;;
    ui-v0.5.776) printf '%s\n' "43fa6a71c2e7468ebbb718b6aa38bd36947191401faef5a07be235b1c7491afe" ;;
    ui-v0.5.777) printf '%s\n' "14b718d8f86fb89cf68ac9bcd366fc39fc13e8f65f1d3d37d0f237c7c7142794" ;;
    ui-v0.5.778) printf '%s\n' "192f024630fafbd98eec60525720ca43409bbe455b22d11e6eb601a36175b985" ;;
    ui-v0.5.779) printf '%s\n' "fa0184c35adb40b229426454f9aa90d97126d3b782bb5766de66469660fa2e8a" ;;
    spec-v0.1.499) printf '%s\n' "b4e1ab92a12fffab2d5b3e879012818f4d40d8e04ffcd6bf4584df8e8a674946" ;;
    ui-v0.5.780) printf '%s\n' "761f09ab0d03fd252ef4fab80f50049cff64bed57e96b4bf342410fbd885909c" ;;
    ui-v0.5.781) printf '%s\n' "592c5c515bb69f89129aeed0fa2244ae6dcf3213e2c79ce59d7459c98956c99c" ;;
    spec-v0.1.500) printf '%s\n' "778265e526273445b776691eb069bcd5b080c151baafba744d276262eb613eb1" ;;
    ui-v0.5.782) printf '%s\n' "3785d1455994c14283126d4d21510c24b24be6f8d3c858946a5e4c7a039336cb" ;;
    ui-v0.5.783) printf '%s\n' "94ffaa335ba4bd631d3f3cdaa2ca2fdca4ec0de683e7cd46ab092fc60dc09267" ;;
    ui-v0.5.784) printf '%s\n' "b99782221a3cc544b9f79815911c191fdb73d79ce88fba51bb56b3919137ec60" ;;
    spec-v0.1.501) printf '%s\n' "fcb94245820a57fef9343653eba297054503c0ac540bef17c1034c6867943bb1" ;;
    ui-v0.5.785) printf '%s\n' "01548594f0c75efc38014a5be05a6e92762e786895d78644fe1c477d2a8ee3e8" ;;
    ui-v0.5.786) printf '%s\n' "84c06f7f9ef60868fcddac9a7f621ebb75fccb1551b8c0894e9538734cfb8332" ;;
    ui-v0.5.787) printf '%s\n' "e6bf1ce631079e07f954ad27890c824686dd32ded95529ed0b0a5c30ce3d9ba0" ;;
    spec-v0.1.502) printf '%s\n' "4dda7d6ab085c0d14638cc28179c11e1c546205b86b35fbedb09388b78fa6dfd" ;;
    ui-v0.5.789) printf '%s\n' "6a6775505b0478fe6c7ba20425bc6eaff0f15fad18595f83e1edaab64bc63125" ;;
    ui-v0.5.791) printf '%s\n' "f652dfe47b2127fa53acaaeb54c66226e5db18eb673124612ab0de1f3d041b35" ;;
    ui-v0.5.792) printf '%s\n' "30db3ee17fe111f1e7baeb7b020a46ef7794489c6a8882271be7490ae3a45fc2" ;;
    ui-v0.5.793) printf '%s\n' "f14599afa40a44053e93dc2c7f92e15304e8fe44f8196270acba08f1de920ae4" ;;
    ui-v0.5.794) printf '%s\n' "18ed41c6f97f601b0eb4162fa36202e1c9c3148178183a06efe33ec650c5c840" ;;
    spec-v0.1.503) printf '%s\n' "31391257c3bd4f20740ff5281ad0d4f0bc89db5e88f5d25a26852a0a1e199286" ;;
    ui-v0.5.795) printf '%s\n' "3f7a46991c116d62e27beba8f9cc74aa955243e812894bff45e3093f0a24daab" ;;
    ui-v0.5.790) printf '%s\n' "f083496eeba61cfdc0777019a5a3d7632f0e31968721e86b1074c75e2c48cd29" ;;
    ui-v0.5.796) printf '%s\n' "e895b012cd38e3bed81289704e59eef73ceb86eef34d4b1ee4d551c21a4a1f4a" ;;
    ui-v0.5.797) printf '%s\n' "d0fa8136cbb24420633ac66b409c61015a2398ab6d6daad9d6ed1519cc99a07f" ;;
    ui-v0.5.798) printf '%s\n' "4d0fcbebbdb69e8497f7fe1f9bc1af3718aa7f29010c7d576b66d01cea99d595" ;;
    ui-v0.5.799) printf '%s\n' "b5533a537cab1dc9328fe5b82219214c0a052fb12405159d418710fc674e9c78" ;;
    ui-v0.5.800) printf '%s\n' "db7605fbe2d5d1a6b315916e30507b79dc4f0eb9af47611a5a57fa4322de74c3" ;;
    ui-v0.5.801) printf '%s\n' "b4251bffeb962b9d8759db8494de03fcc6171aaa3f93a634f1529dc68f2bf8b3" ;;
    ui-v0.5.802) printf '%s\n' "a4e75196c59831ba247b0ab0c232354fe56826b6e1d6fc881b1862883d3d8cfa" ;;
    ui-v0.5.804) printf '%s\n' "5a5a62069e6f939a698f26bbda1f5f9e6a38cda5c07021814269dfcc366f6b5f" ;;
    ui-v0.5.806) printf '%s\n' "b5b56ecb4c6e920983834ba20efd384a097817156673550a95ac8f664c7188be" ;;
    ui-v0.5.807) printf '%s\n' "74b1ba63b901f24b6bf8746ac0765226cbd81a83f1bb870aac8fea00501eddda" ;;
    ui-v0.5.809) printf '%s\n' "97acbb184e060c3e66d15d4a40824a67de7736c4fbd85b81f28e83d23b47f314" ;;
    ui-v0.5.811) printf '%s\n' "8afd7926261162e291f0204f26825f130a346ea4976ae5b235c5d908d7d75fc3" ;;
    spec-v0.1.504) printf '%s\n' "3949f598756b8de4d45c7a70d203e6fdbb491df303debe6c63aa9db15953fffe" ;;
    ui-v0.5.813) printf '%s\n' "288c80dc5497cbb3657c1575dcc8ec5190d6455f10c968db8e47cbd8e66c5678" ;;
    ui-v0.5.814) printf '%s\n' "3dd7ea80ee40bd9697f1277cd3f9f23ac062c6d2b6c632e16000888dc74403c5" ;;
    ui-v0.5.815) printf '%s\n' "9f7512f1bee512d0aa01fa94b16c66a6b5bb977fb9e4b0dd163c16efaa8bc130" ;;
    ui-v0.5.817) printf '%s\n' "bf3d8b3f2d739ad587d39bdcd12c044cba4fdd0b5274950a3ead3f2666710339" ;;
    ui-v0.5.818) printf '%s\n' "de36f5ff9464a5408580d6825ae1855365a8c7b2e1434896ab280c79217f24cc" ;;
    ui-v0.5.819) printf '%s\n' "2e67c8bd38044fcb9a67e65ffdbf1e7fd05d3dd388f66d6649d8a90f28a7b0ef" ;;
    ui-v0.5.820) printf '%s\n' "2c423867c21e17d8be3a1cf0cf332e3faf25408d6e55f0c2544a78af6fdde744" ;;
    ui-v0.5.816) printf '%s\n' "8fdc92afc5192932eaa6a927f44f6c5eb9850030a325f079cd7a4817b3015fc1" ;;
    spec-v0.1.505) printf '%s\n' "04e5901c74102a31261357d0ebdabaaca8a2d5f0fe1490a6de58400791cc9bf4" ;;
    ui-v0.5.821) printf '%s\n' "ad028c3101c38f0f32b4edacef2675e15a385ff29781bda3b388da4896cf8c18" ;;
    ui-v0.5.822) printf '%s\n' "de8d93f0a5c54b1e49e5f068d80f94b8273bb1631b5f8747b6b63e8b2f1438e0" ;;
    ui-v0.5.823) printf '%s\n' "2d361549d8e63ffc137bb7a3488ac374ca96673c1332873364b168c86559c8d2" ;;
    ui-v0.5.826) printf '%s\n' "d7f19f3315af39bcc60d8d844d1ebcd1d44049c43c86a8dfbbc9f5282f1fef53" ;;
    spec-v0.1.507) printf '%s\n' "0a8e81ce846f1adadace7cffe68ff62c43c2e066e1fc6ce9b7063a342e208222" ;;
    spec-v0.1.508) printf '%s\n' "b5278e5c65706a1a6ae86fed97b680e0e9822b233d7384175ab9efe3df847cd7" ;;
    ui-v0.5.827) printf '%s\n' "c3f32cdb69d5ff23244cf86586b2244553f922aa2b86470dc9cd9e76811c2e64" ;;
    ui-v0.5.828) printf '%s\n' "47e8258336a4202d467f947d2ad64a719ca80bb8900930463cc165c8cc64ec03" ;;
    ui-v0.5.829) printf '%s\n' "aedd88f99dfd3ab1f1ec7a2c1d48a5b554ba9d11c4f0d4f35a68e0815af401a1" ;;
    ui-v0.5.831) printf '%s\n' "bf357753cd40c21d1c8ee0d0f3efb555986b094fc523607a59bb421f5f10a573" ;;
    ui-v0.5.835) printf '%s\n' "c77d748a3405c94a3075d4c85be18e893c9e0d1790e7ad4fa1b6503916116821" ;;
    spec-v0.1.511) printf '%s\n' "04aae51083fa0ad6b087ff26632c1ea8a6ac1142c4c439f82fe95bbc29d29783" ;;
    ui-v0.5.836) printf '%s\n' "99e73a81c00d3a90baf3d55122180bcb44ca11c8f60ee308d4be64846d58781d" ;;
    spec-v0.1.510) printf '%s\n' "8774c8ab1c48b0ba51a6eb1b9c3d1b3945fae47a651d04463c8e0f3560b03f2e" ;;
    ui-v0.5.834) printf '%s\n' "1a0f0e1fc91b18fa2d64bc764e0c5351ca3d406cd756e941c2ce298085d06733" ;;
    ui-v0.5.837) printf '%s\n' "a108eb0c5d3b607f128bbbd46f31634e4d5e97f8764374e3c03ce943d9d8ee0e" ;;
    ui-v0.5.838) printf '%s\n' "bac3ca91a4ef5bff42850ae03b0d9884d2459ecb6b5ab4be0d860bb59e264be8" ;;
    ui-v0.5.839) printf '%s\n' "a1da00dc892c249858207776c9ba50d11a9e82054bc1b1132a8cdcd0d18d50ab" ;;
    spec-v0.1.513) printf '%s\n' "61f1b032f46ea803b710669bd00f244ebaba8497e840953e570925d16af2f19d" ;;
    spec-v0.1.515) printf '%s\n' "a2c95944f41032ce229f435f33c951f6d676ed30397c93a85e0a4fc5a676da89" ;;
    spec-v0.1.516) printf '%s\n' "6cd534dbef515ec7371c2ef8c2ea64db75ecb810a46370bf9781daf32eeb573d" ;;
    ui-v0.5.845) printf '%s\n' "fac804317d65475b6134b7da5e2486cacf9ed6e7ae6c7e24cbabca62fc31237e" ;;
    spec-v0.1.514) printf '%s\n' "33da8a6634ba1f841f5462d32f0a06548cf64c7ac47e20ee0c1b53d996180089" ;;
    ui-v0.5.846) printf '%s\n' "159033c5b11f392b9925d88ed395e082976bb9f8b3a7e9ba4217ff06e2603b4d" ;;
    ui-v0.5.847) printf '%s\n' "640d728e4a0e6b3b590865eecc0addef7e9cdefc7836d9e890e91cf685a2bf9b" ;;
    spec-v0.1.517) printf '%s\n' "b103a3b9570a166a9168bc8e35021048e5b92c02e0e187c63943d6d2a234de9a" ;;
    ui-v0.5.848) printf '%s\n' "8d9d0e4e1ed61e5686cbec634f313731f595f49c5a0aff13cc192182c0d584fd" ;;
    spec-v0.1.518) printf '%s\n' "8a4c60d7945c7d5fd0b89af7000942650ff43ebfecae85a9c1c4b6fcbd6e313b" ;;
    ui-v0.5.849) printf '%s\n' "0cec3ed1c188eb5767bea37c425711ce302b8de192b30caa2bfbbe6b897f853c" ;;
    ui-v0.5.850) printf '%s\n' "7b116319ba8775c1a2e1714636205e439b24ca66474c22cc3abf774735776294" ;;
    ui-v0.5.851) printf '%s\n' "cfbf04139736aa3f12f892df069aa8865d011c0ad5b19cbb92a10161cf038123" ;;
    ui-v0.5.852) printf '%s\n' "c60e4e22752675eb1bdf3a8520154043ff15ce2ba235af39b277166557a67ff3" ;;
    spec-v0.1.519) printf '%s\n' "8ae8691156a48d5de7d8a334cb0395bb0d3ea57167533dcaeffa5658f86c5e12" ;;
    ui-v0.5.853) printf '%s\n' "5ec7d29ec5a6d9c8df21a2c884eb033d9959842ebce4316ba3eff2d9b6f666bf" ;;
    ui-v0.5.854) printf '%s\n' "8c33a79a8f63b31ae4cd4c08d4d9e4e385354dac1ecd7dd37182a12a299a60db" ;;
    ui-v0.5.855) printf '%s\n' "f100036bc98412302af4cd9b5f270332088b6e6b43c18aacd7669a957e2bd136" ;;
    ui-v0.5.857) printf '%s\n' "dc0395997edb3144e3fbdd9e37746755f9b3aed5aab6dee467a6955bd7464a06" ;;
    spec-v0.1.521) printf '%s\n' "e5a07aa6cfec7e44e4b656b23eb24c02077ce554159066cc5f66af6fc02bf11b" ;;
    ui-v0.5.859) printf '%s\n' "b0b953d9d0908381482c5614f43ba0ae4b9e8b8e896ecce9adb7e1b6cec485d9" ;;
    ui-v0.5.864) printf '%s\n' "b4e5bebf49f60b5675e49eeb5f584227b0779d34165ff575c207c56f3e6b2819" ;;
    spec-v0.1.523) printf '%s\n' "72cd79e0670ab480ec7ce2ad1a69a5794ad414672ef63798b3b24b54ca618f4c" ;;
    ui-v0.5.865) printf '%s\n' "2e04885262c1db0340c1d3c65962452d2a4941efc640d2f0b13164a1156ddb9a" ;;
    ui-v0.5.866) printf '%s\n' "0f0014385ff273815ece49377157270ca4f447e5b41d3c0f2fb297eece32ffc1" ;;
    ui-v0.5.867) printf '%s\n' "4dea627dc8c732a52657f199e1895aa25404c1156bab4f9ee1079c1d708015e2" ;;
    ui-v0.5.869) printf '%s\n' "93c1ab1e5fa82a02bc3c8c5176fafbf357494d0e526c8de5ebf3de760d64a10d" ;;
    ui-v0.5.868) printf '%s\n' "91abf669126eeb348321f22a1f28be2cd88986bc2251c250ac6e03ef31138de6" ;;
    ui-v0.5.870) printf '%s\n' "c21901070b7a5c78bd9058fc60ff629d7c8ddcbc04c94e0d4b156d07278c5f36" ;;
    ui-v0.5.871) printf '%s\n' "7fb4b91018d21aea55984093a4039e77d31a7bcf1a3af6c4078efe1708526b9e" ;;
    spec-v0.1.524) printf '%s\n' "7a39d6d2074269e5ecef736c9c77d6cffca5d6611493f1d39f73a0c4eb253613" ;;
    ui-v0.5.872) printf '%s\n' "f47a9eaf33925563bb61e708c90c37e31647fca17ace247604948e86e56553b1" ;;
    ui-v0.5.873) printf '%s\n' "fe044256ac58d96c76ce12490d6976fa95382b36fcacf5964005a5c09f555f4d" ;;
    ui-v0.5.874) printf '%s\n' "ad35a3f0598df6cc6bed233840547447365880883e7ea1e928568369bb8de964" ;;
    spec-v0.1.525) printf '%s\n' "0e2c0a83155444ea05b8122881edff515ecacba5e11aad8abf9734560cc02ab3" ;;
    ui-v0.5.875) printf '%s\n' "af499f5b431989cc8dba86b6fd3d3cc5f6fb0c660cddd5129470aae85974b612" ;;
    ui-v0.5.877) printf '%s\n' "d507ab27c7dd11abdee7de8f60bf7e535b5ac501b0ec7d93e911f5dcc746e6fd" ;;
    ui-v0.5.878) printf '%s\n' "d1b4ae45ed18c5697032404d249b94f6e95dac8fad859f69ef5fac724d554634" ;;
    spec-v0.1.527) printf '%s\n' "cbafd4dc490928de9898000f2d96d5f1b6c9ec481f9e91551ab1d9e83d954536" ;;
    ui-v0.5.879) printf '%s\n' "8278e34f5fb692279f31ded2780267c8e6c373bf32633e15e6ba896b0e8e9f50" ;;
    spec-v0.1.528) printf '%s\n' "8e696d13504ce16f836b9e62ca34e0bbab8387eb4d3d5ed82671fa759b72fedf" ;;
    ui-v0.5.880) printf '%s\n' "4adefc474e45f7f4e22ad34d2fa08591cb444b3f7f2b9361d8e8fafa15a88152" ;;
    spec-v0.1.529) printf '%s\n' "6ae88b8c2d3629f365d2648e47c8dd46257311ca20c58b74983b1e52fb856324" ;;
    ui-v0.5.880) printf '%s\n' "4adefc474e45f7f4e22ad34d2fa08591cb444b3f7f2b9361d8e8fafa15a88152" ;;
    spec-v0.1.530) printf '%s\n' "8179bfa6e012d474ed8e0a67a35b09ac1cb7663c7cda2f607cb4ef15b1aeac00" ;;
    ui-v0.5.881) printf '%s\n' "a1be8539992ad8f87384050ca3f1a714923bbc1fc45f9652e349aaa445b380f8" ;;
    spec-v0.1.531) printf '%s\n' "4cc545768dab65c3241c48144f47375c9947ede92caa424e297f4a93b8a70aa5" ;;
    ui-v0.5.882) printf '%s\n' "587e5b8762a414f7f549ab3383bbedac43e43d96ae56bc329ae2412b45aacabc" ;;
    ui-v0.5.883) printf '%s\n' "4961fead4f8ac8d2c716070c4826065fb1ee988345dcad187f434945a2d20390" ;;
    spec-v0.1.532) printf '%s\n' "3e3b46c61b885f640a8242b849b4f5d269230bbfe7f8842fe25bcf4855a99f07" ;;
    spec-v0.1.533) printf '%s\n' "f8428a87f6dd4f4ba10f988084f50940e9fe729237a76ca2c03fbbeb10243d5b" ;;
    ui-v0.5.884) printf '%s\n' "8028c37f47210b0d50dd4012f43e4cd60824cd3e6e35b03c1c94d9265c2a77d3" ;;
    ui-v0.5.885) printf '%s\n' "0db6f2ab00f5a2b4ec63a705cf95b6df6728d07f1d7bd63aad284e36cf6b86c6" ;;
    ui-v0.5.887) printf '%s\n' "30404a0ff5e28d335e9bda0467e2e836bf7160546f632b849b647535d4877256" ;;
    ui-v0.5.888) printf '%s\n' "0163ed7964dd2200b42a2d8a7d87c4a25900a14e6ae139641d5b7756c4a11e74" ;;
    ui-v0.5.891) printf '%s\n' "ec810d8e56d270eeeb9c6ed48f489009c2367e399d279d6471d34d26edf170dc" ;;
    ui-v0.5.892) printf '%s\n' "549f0836477fd0953ff7ad60afa28541e187288fa963618cae428329f7b9cfdd" ;;
    spec-v0.1.534) printf '%s\n' "911b919a762d9c99192900ae583f236784c81e23b7a959c52f1feee7822268e9" ;;
    ui-v0.5.897) printf '%s\n' "a20cfd96e82fbbf9dff78c64e95cedc3d1616d8c4d5ac70f36736d6fc265910a" ;;
    ui-v0.5.898) printf '%s\n' "676242b3c46c8ce7af55db605c1fd45bf3e2b30e7b9c4c840e95e0829f62055a" ;;
    spec-v0.1.536) printf '%s\n' "42fd9e6d812ef33e78a37a0c5e3f79a3ea55be51a1049c0c279fcff9db7db08d" ;;
    ui-v0.5.900) printf '%s\n' "3db75d92c75100d5cef6ed4df78a66490e62beec2233c925732985d7a67c1e8d" ;;
    spec-v0.1.537) printf '%s\n' "c90aa6a4bdf2f18588e312585e5692fd509d5f02fd0646f6ed367137b13235ea" ;;
    ui-v0.5.901) printf '%s\n' "6f42b700f061124998d621cd7d999faf0fcd2ec6aa73c03ade19b2488b58a513" ;;
    ui-v0.5.902) printf '%s\n' "0f27aa8a67d800073fcfb4f2d1d87eaa8c4b4806ee74e4dfc179b91f76edf99f" ;;
    ui-v0.5.903) printf '%s\n' "a294fc44007b7592b1afee4ba1ddff8403052c8bf66f67c0b1cddb36eb0d179d" ;;
    ui-v0.5.906) printf '%s\n' "1f9715249f3bbbc8588ff6c0aea0c90db91713fbeef02fa8c99da6f1e7e13a86" ;;
    spec-v0.1.539) printf '%s\n' "59deba2eb49dffae5b0a9c0acedebda1b1cb432d2d30510c3dcfaed0abe7fd58" ;;
    ui-v0.5.907) printf '%s\n' "5052ede0f3fd3c4cad6a4838adc6131657a11689ff81e38f9af7608214006d37" ;;
    spec-v0.1.540) printf '%s\n' "fdb9c978a0ba1f45b157ebd18a488aa70c4a7fe74a73f6c00693c752021a8e26" ;;
    ui-v0.5.909) printf '%s\n' "22f613e0600d4dfb9ff2af33d18431ce7160cf329afb85e97b9ae8296bd26342" ;;
    ui-v0.5.910) printf '%s\n' "d533ca1bd2f99059620c48755c5fc8ed64dd6ba92ccee717e20dc2ead53288fc" ;;
    spec-v0.1.541) printf '%s\n' "e5727c9330f6659d73366727e5bd12a1cc9f845475865dec3c82b4e02d5214a4" ;;
    ui-v0.5.911) printf '%s\n' "92e5e2e47282521dc99d00ed4cb22b508c9de4ceca9a23959ec28540e9d1c169" ;;
    spec-v0.1.542) printf '%s\n' "5676277caf6283da10955b071b8fd469b642d2bcbc160e42ff1323416c7ade05" ;;
    ui-v0.5.912) printf '%s\n' "bdacfd7b536d4587fc86642dc093f3898aa34e2e04d5d91a52abcd848d755910" ;;
    ui-v0.5.913) printf '%s\n' "c5a9088b0a26f96f6d017fbd318cfe6026ad31900fd18f30de5f7450fc45d8fa" ;;
    ui-v0.5.914) printf '%s\n' "5c53f4a1505a317553f950f262cbbb7955e2c40e208405db1847c27adc63b294" ;;
    ui-v0.5.915) printf '%s\n' "a220fa495ece164f8596195eeaaabf2088e2b7573be3d4b78a8d9c6b9047c013" ;;
    spec-v0.1.543) printf '%s\n' "2f1efd8a30b0c7056b30c02eda6fa7453d7167386d2e8cdb233319d9a54fd9b9" ;;
    ui-v0.5.916) printf '%s\n' "bedfdc127f53dec3d5b1a5c97f0f0499271701f54fdcf553035966d319784b55" ;;
    spec-v0.1.545) printf '%s\n' "9d554c54264fae2aed8a5a538ff1c81549ffa5a5b2cdc554b7afea5594df3296" ;;
    ui-v0.5.918) printf '%s\n' "1ee95e0b39553c473ddd8d5578411547b4cbc63706b96e9483ec1d03c603a7d0" ;;
    ui-v0.5.917) printf '%s\n' "c7dc4373b0a8bf739d51c2202a62c4b12a7dcb12203bd0618cda1181d1dcb430" ;;
    spec-v0.1.544) printf '%s\n' "5fb58e4f5b347da57bf93b13164559891139d87f8f11a4b699f66ba39b1279b9" ;;
    ui-v0.5.919) printf '%s\n' "baf135e460d556bbe24e94cdc1c2915029322455fe6f931fb0886ef36c593650" ;;
    spec-v0.1.546) printf '%s\n' "bc7e444056d5b3071a1e5a067587a112526264d457cd914a5220555b163a7a6a" ;;
    ui-v0.5.920) printf '%s\n' "672c8ee5390d00743ec5b44d6620cf6fdbde37a35cabc480bd84e9ab9fe4e251" ;;
    ui-v0.5.921) printf '%s\n' "e0952f6c7fc292eb6fb59b998e7a3b85133c44cfcd99e89a1a41d8a1faa62ff9" ;;
    ui-v0.5.922) printf '%s\n' "57d5e963a175b94df5430f94b646a11c1c48d5425c5f31099cf31d131819bbca" ;;
    ui-v0.5.923) printf '%s\n' "74faa97c989570bef79156b47a6b3faed410113318d606562d2f7d04fc48ab90" ;;
    ui-v0.5.924) printf '%s\n' "b963b3d08f3a3f1185833e75a50ce4282c8ba5c14d81b85af0677ee914ca0831" ;;
    ui-v0.5.925) printf '%s\n' "0d0f982d8a0007d5afa9c50cabfb2be56518a85a67db9761182d267bfaaaea5a" ;;
    ui-v0.5.926) printf '%s\n' "ee64b1d355cafd184d88f1f20b167291c4b4c39216514c9dc5623e528fb9e6a2" ;;
    ui-v0.5.927) printf '%s\n' "77b7c453a6dba9cd9e4b16f1cfcfad7a04f86d875d2d5535af2d33115ee74505" ;;
    ui-v0.5.928) printf '%s\n' "f01a248992bd948141231892b73a2505499df6a105925e11b3acc771eafe9795" ;;
    ui-v0.5.929) printf '%s\n' "23879a6aefb0381c4e17fd48a7df05f315b00e00c72d9075cbc08b12eaafdbaa" ;;
    ui-v0.5.930) printf '%s\n' "a572341bf914563ae1daedd0def43f7ee7fb555a1f146bcf02e917ce57ed4b4b" ;;
    ui-v0.5.932) printf '%s\n' "4e832f601a3f6d2b5665e2312e5e3e700e7f353d8c7a5199f20641eabd12848a" ;;
    ui-v0.5.934) printf '%s\n' "47fccf77dda307a04d858805f57786ee1811f37aba50b2b35c1b0d56701e595b" ;;
    ui-v0.5.935) printf '%s\n' "51cca6c578bac7c92a21a8b375aff1db81f975f4d2799f80d6380bcdd1e3ccc1" ;;
    spec-v0.1.547) printf '%s\n' "0a9e8d5bad6c66e078bc797078e38d50a39d256d82a7f222ebcc5e645e6fe3d7" ;;
    spec-v0.1.548) printf '%s\n' "d1ffb3899fc3dc8ee1388d9eda1edfc93e1de1d26c16aaeddff522c56f5d84d0" ;;
    ui-v0.5.936) printf '%s\n' "4828acd0fe9fe6f573bba2ecf77c9cf64204d3b326cd05e8bf84aecb5891d66b" ;;
    ui-v0.5.937) printf '%s\n' "6f0872dc79c9fee96cf2c9c807d6cbd508c839ad7e6c71b048df92035a19a062" ;;
    ui-v0.5.938) printf '%s\n' "26fc6ef3229ea5393d1317790f114b3e92ff24c251ec1a3868bcaf6275d8e035" ;;
    ui-v0.5.940) printf '%s\n' "0f080da907d239753893a5e627b962784d332f49f454bd0543f18ee469585967" ;;
    ui-v0.5.942) printf '%s\n' "05b568cdbcf57aeff531b9d75c55e909975c7a6835b0ed633b6f9a8dfdda6330" ;;
    ui-v0.5.943) printf '%s\n' "5a249f5a147c79d0790250a74e5ff0176fc51fb15f31bc00bf4cfc94ca413b70" ;;
    ui-v0.5.944) printf '%s\n' "de630a870061ead8e7a8077003061c3c42cdee1062e4c2a23054ad2440c59dea" ;;
    ui-v0.5.945) printf '%s\n' "8a771d4fcd8808a50a893db99a74a37f8e37a81dd60b6593317cbf230d071644" ;;
    spec-v0.1.549) printf '%s\n' "2ea576e7542ed5016486e9bfd28150628a1e0614c978f867b7026ddada1e8943" ;;
    ui-v0.5.946) printf '%s\n' "ae7388efe9fba01f14bf470bdaf12a7fb911f4f3aaa442d1b36199891221a113" ;;
    spec-v0.1.550) printf '%s\n' "2eba5b71de901da183a8b242ed350a167681940a848d607eeef93425974e44ec" ;;
    ui-v0.5.947) printf '%s\n' "169d63d53d3af625a7b899c19eefe068fe1592de9f244fee1622e9e53b9c38ed" ;;
    ui-v0.5.948) printf '%s\n' "c22c2587f20ede218ca10e6c9609ab8e6894ca65f5e576fc8796e82e6fa5f719" ;;
    ui-v0.5.949) printf '%s\n' "2a465f16aad6f92901bc4e29666d9223877be78335edb9cafd49f3c76c2f6606" ;;
    spec-v0.1.551) printf '%s\n' "7532cfeb0e89d9dcdcabe35f0db6e3358d7264f35e6d8809a5e1ef5e26390844" ;;
    spec-v0.1.552) printf '%s\n' "c89492a434eecfc81ce2edd12bb1d3ace8eecd1fe94ca5def738f2d867fb37bc" ;;
    spec-v0.1.553) printf '%s\n' "b0b46c80545194b1abbe06f0ff25f0235a885f68c005f37770af44a1b85fbec3" ;;
    spec-v0.1.554) printf '%s\n' "e7f635b9e80cacaf2ecb4f2fbb999d78284fff9b23dc1d665d304269ea56e0d1" ;;
    spec-v0.1.555) printf '%s\n' "565ab6ca5fe2bbf53156e9817ad5bd93f22280ba3493fd0fc9143828b8a00eac" ;;
    spec-v0.1.556) printf '%s\n' "1b8b828dbd0ffaad65f7215acd2de098a099ae06aefe9a129c710733b1656c15" ;;
    ui-v0.5.950) printf '%s\n' "9e9517bb1f6532122a11b19e673fabcb38bb77a7097116c957e6ff9b0f0b3344" ;;
    ui-v0.5.951) printf '%s\n' "48c40888e7a78a29956cfe82697982cbf72db5c71b25fae437b63ee08c3baa88" ;;
    ui-v0.5.952) printf '%s\n' "87696a5b7a195f2b9c6b2e1cca2c05a3971cf120a6b3520eb1ad927937beec64" ;;
    ui-v0.5.953) printf '%s\n' "4a91fa3a7f58d3c40629e3b28398348242386817495a052470706a8b204eefde" ;;
    spec-v0.1.557) printf '%s\n' "b059886e85b9e31fbd54a6a3547920ecbb97ce7cf8e6764e21edab75bea9f97c" ;;
    spec-v0.1.558) printf '%s\n' "59bfad1e049305fb5aa6c64c59734ac89612301c96466ac9e9c26fdfcb32fbec" ;;
    ui-v0.5.954) printf '%s\n' "0b050d395b4fbac42df22b61d8ccb4a551fc4682e7ea7a6d951cc7698d54634e" ;;
    spec-v0.1.559) printf '%s\n' "530ae9f18fd2be90e306f17336c9386d8b11896b469fed0d02ec177cef46dadf" ;;
    ui-v0.5.955) printf '%s\n' "af75bc159ba0ded4fec1299283a8b1e1f2cad5553028d6ec44edf2a0e9ffedfe" ;;
    ui-v0.5.956) printf '%s\n' "7dc52eb7ae210b16d9952424ef9646a4fa9216788e2da546be6241049deba0f0" ;;
    ui-v0.5.957) printf '%s\n' "4dfc89c00773c428fdec6ff8ac0ff7325924ba762c20965dec422c08e54f0e8d" ;;
    ui-v0.5.958) printf '%s\n' "ead68807398634cf3ffe80091aa8d3bbc1565faaab3951cdd46ec7d58961e974" ;;
    ui-v0.5.959) printf '%s\n' "317a8d99a51a9f0f7db5f51b9dff3b1297e8965da2e097c6ebd00e8b19f38704" ;;
    ui-v0.5.961) printf '%s\n' "1abd51331074cf94662b4070c9245aa8b953ea09fe8713a0a9d403e635c81690" ;;
    ui-v0.5.963) printf '%s\n' "2c57b39639c12bb48ff0e5c8efe064e52fb22ffa3c64810b1c3be523455a26b6" ;;
    ui-v0.5.964) printf '%s\n' "4d46e5f9da6657dad683b972ce927a9805d3f77c4a88a1cbb5c111e3fa1b7235" ;;
    ui-v0.5.965) printf '%s\n' "8f9d2c9f085c4e4a648f7b3b6e0a84b385e6287ae64fb64151393984314bffa4" ;;
    ui-v0.5.966) printf '%s\n' "05aa58b24af1d58ea1165fb587e5cba402402d253dd8d26f758ee187319dc83f" ;;
    spec-v0.1.560) printf '%s\n' "2e976f2b975f1bd88135c30acf6b0c734f3f128e9b5d3483a9317f7e1fab8388" ;;
    spec-v0.1.562) printf '%s\n' "af02f7e3d808bebb0f07cffb8b622baf7441e6bb60a4aa75030285747ae4b137" ;;
    spec-v0.1.563) printf '%s\n' "0e9bd4a5c1706c4dc7d22d6c89a5f57f020a79a2eba54e6faa59dabc114a603f" ;;
    spec-v0.1.564) printf '%s\n' "97544f622633a2a53a55290ae5d15682c8116d7636b20a3ced3eaf648dc70ea0" ;;
    spec-v0.1.565) printf '%s\n' "3e47fe7118f633d2b97ed543b3e2988e79b7575e1a44fb28bdfd9df1ba7b0c3c" ;;
    spec-v0.1.566) printf '%s\n' "65424cdb230d3658af902b0310c940a45d2805ce6904e9979803a713954435fd" ;;
    core-v0.1.8) printf '%s\n' "76fbda1a229f0034b4f9c66fd6bc20e84ca3cc0e34015eccf77f8e8ac68a49ef" ;;
    spec-v0.1.567) printf '%s\n' "02b6cb5b0fed4ce9d914aa7d5f30208d686f033ca2a4ad9dd977a05262d075e5" ;;
    spec-v0.1.569) printf '%s\n' "9682b11c9bb310b728302d49ee1edd021d2914136e2c56085b7935839549d4d1" ;;
    spec-v0.1.570) printf '%s\n' "80523d49b43eb790ac23c6c17f04b7797ba34d9da4e33af67fde7f91dc3b8ffe" ;;
    spec-v0.1.572) printf '%s\n' "a46ee746ccfd922e643df22beebe3c9e111842c3aa87bf43901e6312cdd9fb7c" ;;
    spec-v0.1.573) printf '%s\n' "548764c6514577acefde3015ac4156bbb9a1b4670f961f312c81e3998141c5e2" ;;
    ui-v0.5.967) printf '%s\n' "1526bab0f10a33f9ede573727b1f600dca237cb78611e638f7ab93e42ec342ca" ;;
    ui-v0.5.968) printf '%s\n' "a80560968111307856ad8c12f4298d484bc435a269cf52357fb949fcce5a71e7" ;;
    code-agent-v0.1.0) printf '%s\n' "d4b21e324e7e8ac20f4827ec936ee7d5cd8ce58c35a81edc85b852a5b1bad8d0" ;;
    code-agent-v0.2.0) printf '%s\n' "e477abd54291bc5ab2bb6f1c2c8cce1614fd228b8bb8f26190bbf1557b1707af" ;;
    code-agent-v0.2.1) printf '%s\n' "1ea4a2dbfca87ed5f3c5f2dd84bddb76ca969595878810db007dddac41525526" ;;
    ui-v0.5.969) printf '%s\n' "e6c6197e0c1bb4df36b7753ef5c0161671bfa81517d8ea0c94699cc0ad1ab7f5" ;;
    spec-v0.1.574) printf '%s\n' "6f5739a02c2f42cd11fcdac1f650b2b20c0c6ef041967bbadaf86df9a44540d8" ;;
    ui-v0.5.970) printf '%s\n' "4f6e33cd42615b2b5aad255dca578535490bf6cccc15853bdbb301c88043264c" ;;
    spec-v0.1.575) printf '%s\n' "aa9db32c804d2357bb9b046966ecc1978e8e92681a30d8d64ad767b48b4b9010" ;;
    ui-v0.5.971) printf '%s\n' "2455a5079062770894ebbe8a86164dd09f02999b62a948cc4776f16d5e91a0d1" ;;
    ui-v0.5.972) printf '%s\n' "362666f4d6c8362d3c42f5249f6bc2ab25bd0d5afd294bc00234c8139c9438b0" ;;
    spec-v0.1.576) printf '%s\n' "851cfabfdafdec20132ea5ccce8729bc00d82613f71cdbc287a9b55a2ac32cb7" ;;
    core-v0.1.9) printf '%s\n' "581e16253825700f3de3586567e467fadb5eb59ed5ece6971cee17423d34b21d" ;;
    ui-v0.5.973) printf '%s\n' "b9ca4dbc78bae10568bf013fbd882d57a903623b6d9adf975f2a427a3ca87639" ;;
    spec-v0.1.580) printf '%s\n' "3abc732533fce76ca086b561203f5d9f598f51289ec4db65ca16c7a402819c4c" ;;
    spec-v0.1.582) printf '%s\n' "6cabe2be9d2e5168aea9f57ab3e97547a52e8042d02a0b3b4f35587d3d200295" ;;
    ui-v0.5.974) printf '%s\n' "cc677e76a235c14a11739b5e5b2253ac0e2e96869638d8ecc2397a64bd7e831b" ;;
    ui-v0.5.976) printf '%s\n' "b2c4c456fecbdfa763faeb94a14447317de25becdb410b717d9ace9af1443aea" ;;
    ui-v0.5.977) printf '%s\n' "8927fa0bdfca7b88fcd36616a0c8ede76f0ab439c5c193ddab1a26a1b69508ad" ;;
    ui-v0.5.978) printf '%s\n' "7000b69d17906eed7147f4f3fc7605d63d31d9cb8e7c4a18a25a08b1866b012a" ;;
    ui-v0.5.979) printf '%s\n' "e348fdf077d03a7b570c13a3544364130ebd7ec835693d80e26646c36424dba1" ;;
    ui-v0.5.980) printf '%s\n' "99dc5005205c28d9c6c6fb75c8c2920b10e8557bcbefd8d48c1e9699b6f866d2" ;;
    spec-v0.1.583) printf '%s\n' "9d496cae1a97638747cd286d09a8855fd2327c47e10378c4fb9d78715df23e5b" ;;
    spec-v0.1.584) printf '%s\n' "b5dc835f2587143359d5004e380fd1107ce8026f5f139380200d1ed1cc55412c" ;;
    spec-v0.1.585) printf '%s\n' "a3f8eb32aae2ed452b21579c87ab75097256fa47db0621d8aefa37dcd32879fb" ;;
    ui-v0.5.981) printf '%s\n' "280c78fbd6d1666c97cb615cd969d50d44bbbbca201b27f005a20d7801116834" ;;
    ui-v0.5.982) printf '%s\n' "d2f5b78f945c119f576a4d14a90cdcfef1176c9d7e98fb49b58057f2389ea2ab" ;;
    ui-v0.5.983) printf '%s\n' "39f6de164fe9f77e8da9f113afb79fe9d69a15d58a5969a35ceadec2217a039c" ;;
    ui-v0.5.984) printf '%s\n' "dd3007f7521707acbb8028b7cb069ffb3c3de8a213e3b261a13b67bd86f042e1" ;;
    spec-v0.1.586) printf '%s\n' "e89cf804ccaa5c2e75997c8bbfbfb6eda0a5628ef519d2522a051998cca38cec" ;;
    ui-v0.5.985) printf '%s\n' "91e157e567f2094627fab37d11933a5a2ddde5c80293423511f2615ea5bd1926" ;;
    ui-v0.5.986) printf '%s\n' "db81f7133cda66161326dc53b97e258adeb65df11c21d3466fbddfcce817817f" ;;
    ui-v0.5.987) printf '%s\n' "75d4af96759ac45bd763af1c330240ac04159f6bd7dcf38d832222462f592360" ;;
    ui-v0.5.988) printf '%s\n' "64f9cc3c23d7b5ebc6da382707c3e575fb627a46de9afec2e2cf91425d2b98cf" ;;
    ui-v0.5.989) printf '%s\n' "c92d76812010e5ef001359261b4eff92bdf799627ea93a3007515a5df4dedc99" ;;
    spec-v0.1.587) printf '%s\n' "c245b0c5eb801bffffa71dcb70485fe459bf0797711f67103d48ffdcd9555056" ;;
    ui-v0.5.990) printf '%s\n' "13fb464f989a670804295416e2501c4cd7472849e6e162dd4975884fa02dcffd" ;;
    spec-v0.1.588) printf '%s\n' "fbf14f65eab1ead6a09c5fdce1593a6c835ddd3695ae4a9ee18ca3ea0a284b3a" ;;
    ui-v0.5.991) printf '%s\n' "b4a39a2e21661d42fa28227a7e7cfc05d7a55ee1f6374c4d99aed33d56e379ec" ;;
    ui-v0.5.992) printf '%s\n' "46efab411e1a29208476d89d62bd9a57c3653e643a34fee38b44fbe39b2062d6" ;;
    spec-v0.1.592) printf '%s\n' "ae807a98c78e42e7537fd30b69a0c552cbe04778549e9406f0c40b49c9b6c533" ;;
    ui-v0.5.993) printf '%s\n' "a2a38622d180e6701427f6b36130214e2dac46b495cbec5f6462898657c3486c" ;;
    ui-v0.5.994) printf '%s\n' "f01fe559c0c858270e2874dbdd1acd9dde4b43e2c322b7c477c5ca2db7a8646a" ;;
    spec-v0.1.593) printf '%s\n' "af29ed8b179dec9ce666b125af105e5d783075c41b14bc76925315f957f252fe" ;;
    spec-v0.1.594) printf '%s\n' "fae9e97cc657d9cb3e3a136288723f9e1f797de1982a201e6305dd43eeef3a49" ;;
    spec-v0.1.595) printf '%s\n' "5d7d7543dbc47694c261a2a87b94a7f299e86e821ebd1d8b11b647292ee28f6e" ;;
    ui-v0.5.995) printf '%s\n' "8412534e80090c0538e519d902a8be32250a337f408b6cb7f10394c736955578" ;;
    ui-v0.5.996) printf '%s\n' "004058c823e14e8c9bc5c61c8ad30845ba35408e222c0698290a8422bf63a84f" ;;
    spec-v0.1.596) printf '%s\n' "73ff27247a35ce7a5b794079cef03fa2fc1045352bdbef49bb5a29bcb6c4d41b" ;;
    spec-v0.1.597) printf '%s\n' "1b8eaceddbea2f5741c3ecc524ea4446756dd9ab3189937595bc4850fbef00f6" ;;
    ui-v0.5.997) printf '%s\n' "8d243d91d4e80f762966c757a64279480433cc3b7cfc8e4ee6772e5e773a0e90" ;;
    ui-v0.5.998) printf '%s\n' "436dca9cb9795c4f92cedb214ed15ecca9787454562549cae6a39c8814af28bb" ;;
    ui-v0.5.999) printf '%s\n' "8d3b2b1a4ac520711b5774de14793a0a77f3ee83cf3d9b33268510a6c07d4539" ;;
    ui-v0.5.1001) printf '%s\n' "ddba03730b4294cb9435edfdf54bef8ac51266cbe82bfb9fcdb72734f9bde7e2" ;;
    ui-v0.5.1002) printf '%s\n' "95b1989ede03206ed22ca59577374c571b573bb29a20ef2499fa4d9ed4c406f3" ;;
    ui-v0.5.1003) printf '%s\n' "8649a1e65367a9b3d927909a6199d216c10e009abc89cf6cc2a996ba9b049ac5" ;;
    spec-v0.1.599) printf '%s\n' "151e16061ee606cb8ae7a7d142260b012cc43a374be460a4f564b9a4b1e15269" ;;
    spec-v0.1.600) printf '%s\n' "61b9e8a7aba584c3a578a906c27855c470b7a06a3d04ae2d1684653456934be4" ;;
    spec-v0.1.601) printf '%s\n' "352093a47bf3199cf25438bc7f855dbb21c8e700e7a09d4493f0faabd35b74ac" ;;
    spec-v0.1.602) printf '%s\n' "a54f1174708d8c2adb8c9110132b268df7e2fb39d55c15c1c95e8470b5b80b43" ;;
    spec-v0.1.603) printf '%s\n' "bce6ba7eb46b50dc381ddc63abe69de7cb507d76c617eef179306bad614ac88c" ;;
    spec-v0.1.604) printf '%s\n' "a2b2ef7152777718c898065ff87475f16a969d572660adc0b722bb3627cc36e0" ;;
    spec-v0.1.606) printf '%s\n' "578a524d6852fab60cc368ec866e72c39435d977d27289fa9bab96d67d0d866c" ;;
    spec-v0.1.607) printf '%s\n' "43caf5be8639706f94ddff171348c8efcf0b72d2fcd68bf158ecda701ac30fc1" ;;
    spec-v0.1.608) printf '%s\n' "c9d946951b78e27f5e007d0f3693e3193b6c9ccd8628b6140eebf17c6e61d7c4" ;;
    spec-v0.1.611) printf '%s\n' "47a4c1eeb9718b1aea34b0b58dad98f4a1812eba7771dc31eee3a2db03110a36" ;;
    spec-v0.1.612) printf '%s\n' "3c81c99c57a2b4eeebe7d392455b2909cfee7859ae092e7d1c5f95b152219281" ;;
    spec-v0.1.613) printf '%s\n' "29e77cb504a13d627c74673441841c4265f882da384d38b0e79d5381b5bd2a6a" ;;
    ui-v0.5.1004) printf '%s\n' "8b3be174a00e02a7d2d97a7ad66ca92a4765c65a30536e3e8ad9443f794679a2" ;;
    ui-v0.5.1005) printf '%s\n' "0a82a17a1e7c2c34ead2620f963b1a303293bbac8148d9f08a23572546fe39cb" ;;
    ui-v0.5.1007) printf '%s\n' "e719e06ad0f22c0118f15d07caedb0192649d289b47620211e51fd37bc84d771" ;;
    ui-v0.5.1008) printf '%s\n' "1deb46d54dcdc54494a55ead5b812b5a846e64260cbacea08fa667d72200556e" ;;
    ui-v0.5.1009) printf '%s\n' "cfb87e326cf57a6d72668a3fcf91e24d4f66f334eefdfa27e26980b5c4f9d5ce" ;;
    ui-v0.5.1010) printf '%s\n' "85e3793eb8f22f1e3141676e2b15cc5dd8084120a0f06ec21bd3a1fd73745170" ;;
    ui-v0.5.1011) printf '%s\n' "19887a8fcc08154e05526bc8576234df5e61d73e1749764242f36b478bc3b276" ;;
    ui-v0.5.1012) printf '%s\n' "f3e5059619ccb2de256a057c0bbb8f241183b6aab2687cf6a4e8437e038921f4" ;;
    spec-v0.1.614) printf '%s\n' "978c7136e554f8063618a542cf2a562037169e0352f7c8f31b891ac3cdf90384" ;;
    ui-v0.5.1013) printf '%s\n' "329532250c44d876b47d420ce65e70fcf5fc75d9e58fcb154e3e0fe1b38ed998" ;;
    ui-v0.5.1014) printf '%s\n' "6f2159b8c8fe55ffa45b38caa63cf1618c43a5ac34a6363746a428c4a1c94e88" ;;
    ui-v0.5.1015) printf '%s\n' "2a717aaf24c46485924e45741833f3601180019cbbc0812815d6b80314cdc204" ;;
    spec-v0.1.616) printf '%s\n' "734b99c0e24b9e24c0d6027f3ba1ca6f1c4c4bb86d0f3912c0a90216fe9eae09" ;;
    ui-v0.5.1017) printf '%s\n' "7dc5133dd579230b4fc0d089d73b195ed33be645f410b2e503bb2235bce29be1" ;;
    ui-v0.5.1018) printf '%s\n' "b3e3fe9300c9cab8ad99bade68a4515b7ac1b064cfb22af058c103eb3256113f" ;;
    ui-v0.5.1019) printf '%s\n' "b93ce271a67b29f66cab17976eedeaba82c7789806ce501902ad5ca4fa7d111e" ;;
    ui-v0.5.1020) printf '%s\n' "9db1b75dedbd5483a7c6e17847c8a847db47f9493d1bc0509392431d39d8d06e" ;;
    ui-v0.5.1022) printf '%s\n' "e047dcf6d91b952570eed87567d607eb8c286e4d68dcfe8833dd491d2a213286" ;;
    ui-v0.5.1023) printf '%s\n' "23959397ce7065d718ac543c974479fa2696b4a8ed18c548d4557a20f6f369b3" ;;
    ui-v0.5.1024) printf '%s\n' "42b71690e5a581de77c563fd3ed7ca270175d7f901833376b610c71ace6db4f3" ;;
    ui-v0.5.1025) printf '%s\n' "02032ed8b0385a068f00805435dcd6a5238e7f3d07678960eacae23932c8da52" ;;
    ui-v0.5.1026) printf '%s\n' "24f94a3d8e12102a5a67efc9b2e3854584074dbb3e3359b985b6d2d79dcaf566" ;;
    ui-v0.5.1027) printf '%s\n' "23413cba57816fe504d68f9e50f11373acd9e6c9c886da12969c55492ffa5453" ;;
    spec-v0.1.618) printf '%s\n' "5fb3485642a2ba1b8d2674f404fec99deb7a5895d0a75352fec92f30dc477136" ;;
    ui-v0.5.1028) printf '%s\n' "237a94b5d458e6300124595a8f77cc3c5770c59307010d8930b1c12f211ab671" ;;
    spec-v0.1.620) printf '%s\n' "58432f6dc5be87f17bec2c66ad34e216999441934e0430926f80bb08778e683f" ;;
    spec-v0.1.619) printf '%s\n' "e112629c9d04a51a7b7b503fe0e831f3ac6558169da71eb952ff68b9ee84a5e1" ;;
    spec-v0.1.625) printf '%s\n' "0801c08c17bfe0327bb161cb7d44ee0e84235750765c2eed1f034898f292f41c" ;;
    ui-v0.5.1029) printf '%s\n' "7e6c4f3bdf154356d076537f858a70de133526f768d665bce89f1cd19db0c46d" ;;
    ui-v0.5.1033) printf '%s\n' "9e4cd817530d69e0b177238a0d519615d69625d17b36919c96a5fe8e900aa417" ;;
    ui-v0.5.1034) printf '%s\n' "20a505f33e035a8fe85b85a9e2068070bf25f2cd9a59aaee20dcbd4bce40eee6" ;;
    spec-v0.1.627) printf '%s\n' "1dcef4b7447e25c765e77ae02d2ff83581d71f910cf512ffebca8ae1b12d89a9" ;;
    ui-v0.5.1035) printf '%s\n' "b6128b56395728d6f6dde0238e5b9e9f6c74d959e39c75dab83e733f1afc562e" ;;
    spec-v0.1.628) printf '%s\n' "f1a0588cbf385aaa2381d81fe35c0c4d3b7da39e7dd12b3b0d676068da3ed5bb" ;;
    spec-v0.1.629) printf '%s\n' "f01007c3ed0bac8e00cddbb3e1895bca7eb3bc436b0dce6e73f58f3aa7fb71c2" ;;
    spec-v0.1.630) printf '%s\n' "ab4c0bbaaad445485775b65d0081cf4dc23d46989a636210eb4572e59af30c97" ;;
    ui-v0.5.1036) printf '%s\n' "40f3695f16faa07e7597099a01b49acb1fe362f620fee3b7366ae2d8c8f85313" ;;
    code-agent-v0.2.3) printf '%s\n' "e02927c23cb423e49593b7f337f764cb9e49eac00ab450315b9f1343b5dd5a51" ;;
    spec-v0.1.631) printf '%s\n' "daef40657452a8559369f730d1b9a7328bf97a88207a1c8cbb2008a3a3d8ff35" ;;
    spec-v0.1.632) printf '%s\n' "7650f01af1c3478bffa300be3d29fcec44cf0cc31b182680e750069f53a76747" ;;
    ui-v0.5.1037) printf '%s\n' "1c0785d886a5b3d84f240505d91e849c511e67fb10c52f008505aeabc6fde628" ;;
    ui-v0.5.1038) printf '%s\n' "3ce03d782a0271d665ecc1c8f005159d49f03b8520fc639fc74700d6d2706752" ;;
    ui-v0.5.1039) printf '%s\n' "ee12672e01900a7de69f365b0a90c086facd085f3bda7b1d93aa2e6859790fe8" ;;
    spec-v0.1.633) printf '%s\n' "aa972394f666957a7872a84669f5eedca2add4cf77ea458fca41ab76061c74fd" ;;
    ui-v0.5.1044) printf '%s\n' "250c6c1a55dca5cbd071f78057c4b40d8cb04c9bc8fead92981dedd47e9fc8bc" ;;
    code-agent-v0.2.5) printf '%s\n' "440288fa20ebae56827c9e9e48129bb39b934e9db4eb55e5cd56a14e3d577a43" ;;
    ui-v0.5.1045) printf '%s\n' "ea01c7e2c2ddd1db5c76cc1ff25bd49d9eab612d5409a9e9476d2d953bd7fbd1" ;;
    ui-v0.5.1046) printf '%s\n' "082d0ca5e5bb4f2c44de5c515f9120351045d98d01865035b8cb3306f8772dc9" ;;
    ui-v0.5.1047) printf '%s\n' "7b0343e8a0e9a9a15f243015d2c9aeb2a34c7197d1ae0fe67ca671426afcee5a" ;;
    ui-v0.5.1048) printf '%s\n' "fc8cccc48a33da80a2286046ec33a78d6fa87f5e10c847fc0b254c5625e78cc4" ;;
    spec-v0.1.635) printf '%s\n' "10210f375fe7b485866b746843b9ce76328eb446b43b8f68c8bf11414c4040b9" ;;
    code-agent-v0.2.6) printf '%s\n' "83bdc39e55c0cd44abac656f7d2d3cd0d18226278486b21876649d6ebd1c9382" ;;
    ui-v0.5.1049) printf '%s\n' "1374974cf5f1e1135e73daa873b032e62f678a5be2de7b97b961278388830c7a" ;;
    ui-v0.5.1050) printf '%s\n' "87c3789f13fc7ccde434c02bcbb0bb53b1a81c5c91898d5af6b2ac29bc602da8" ;;
    spec-v0.1.636) printf '%s\n' "cf4089fe6ca2184f2a737a7d943cffcb4215de935390745fcb91751f7a0a87a4" ;;
    spec-v0.1.637) printf '%s\n' "d9d377dbfb5b35ca2595d0e8cda35eecf473565f1bda9dafd8a0f69c18400fd0" ;;
    spec-v0.1.638) printf '%s\n' "0c1748b260bb9080a3a0b4ea8ab16400f0cd92b57e6b0a3505133201c805df82" ;;
    spec-v0.1.640) printf '%s\n' "31a2af56ed523c69b32dccf12e5532faa3bf98fd6ebfc75f8667e8e3ba4a5760" ;;
    ui-v0.5.1051) printf '%s\n' "b107bf71a2ac823193567550d49bbd21783d5ef8e85c3e8a93fe4f48b19e3bb5" ;;
    spec-v0.1.641) printf '%s\n' "1fe497b5298568381921559d2531c4faf092d084b3e2b58697f6a6aa19ddc435" ;;
    ui-v0.5.1053) printf '%s\n' "b8b350cc857db256a52f1adfd5026f5bf7b802f4257c3edd77bca3983688e8a3" ;;
    spec-v0.1.642) printf '%s\n' "0066bb86bb82a9bf729a584aea854de56a36e00ec4983b10e0cd41a41a51c463" ;;
    ui-v0.5.1054) printf '%s\n' "3a02c7346cd52bfa309471ee9bad5ea8c73a32bcb0e11a59cff6458dbd9ad865" ;;
    spec-v0.1.643) printf '%s\n' "3870890e2241cc2b1ee8b1b3263934f50ed08e41f7f038b9dfb89bd143d03b9c" ;;
    ui-v0.5.1055) printf '%s\n' "b67cc831a00b16038f7212e82e3ac8a19eebed4dc6a9f770fc5c49fb0934eacb" ;;
    ui-v0.5.1056) printf '%s\n' "8baf175b593147f151017de40984fb16b0767e7872ac06bd18a5e5c0e228c120" ;;
    spec-v0.1.644) printf '%s\n' "857535f4d4627ffb5703e67e614bf919529a1a8f7fb6ec9308c0085c655f0275" ;;
    ui-v0.5.1057) printf '%s\n' "815a63c5f6896bccc421bf5a6e300db3fef10fb33fb63816ed80db7a7ef07154" ;;
    ui-v0.5.1058) printf '%s\n' "7cad4e0f4f2160de800420811e4ce9aba83ff443f100879c596c423f515a5404" ;;
    ui-v0.5.1059) printf '%s\n' "002e4fcb265e9a20d80c6e5c426f603308087aa8684283a63ad2274eea36728c" ;;
    ui-v0.5.1060) printf '%s\n' "645714990d1d1de3d09d6f6993edb69de84d5aabd8d21fe01a5f592c9372275a" ;;
    spec-v0.1.645) printf '%s\n' "f0050a9301decba1072ade37bdbb46e8a45d835f1b221c91a97c7f9f20b8f655" ;;
    spec-v0.1.646) printf '%s\n' "e1235772a765662ae5efe979afb4c8fc70a0ae24c7429b6c6b8f2703750a0f3a" ;;
    ui-v0.5.1061) printf '%s\n' "2a9bda27368059a3e1318c2f69f04244a95dd771fba9a490c67105f56fc39ea9" ;;
    spec-v0.1.647) printf '%s\n' "786bb2ff0b508dfb372278a2f1a6150f8cbb2ce565846b5d74493819b08e0c8a" ;;
    ui-v0.5.1063) printf '%s\n' "8f52bd0de7d93ee24650f63ae13976af92b34d56bbc716d9f8871913790c74d3" ;;
    ui-v0.5.1064) printf '%s\n' "9d2c96d65d0c90beb2ee28d087e8f43332f8db65434c3a414fbec168ac2b86af" ;;
    spec-v0.1.648) printf '%s\n' "7a4ce8d20dc6c1f91c2584e676e7582038266400b762e5c7e88335e24c185d97" ;;
    ui-v0.5.1066) printf '%s\n' "91bfc31eedf607146aaf464d0fb57b3516fa22a8145d4798df046f8b25dda7c4" ;;
    code-agent-v0.2.7) printf '%s\n' "cdfb20baab73edc2ef622d2eb85f2dad1926cc3498f9e5a752b159c53d3ef7d2" ;;
    ui-v0.5.1067) printf '%s\n' "d3110eaa10c4ad96016b206953e4876ec2671a3dbc672871e9617927d1ca8074" ;;
    ui-v0.5.1068) printf '%s\n' "5ff4e8ccc0ebf15e769961c1d2744b3a7830bbc4a92879e4d7380b50c2f5f2a3" ;;
    ui-v0.5.1069) printf '%s\n' "790ae3a91928f5a62767e109b326d42e4624d358c7281c367d597f5cc48dcf3c" ;;
    ui-v0.5.1070) printf '%s\n' "eb80c2098a9ea9947fb50fc03d7d6d81ae7593ff93c7dfb4be20c60d85abcbb6" ;;
    ui-v0.5.1071) printf '%s\n' "aafae7bcdfc2cd41a594ff7c44580142d4ae646fd537d3985e0bdba1366fa0ae" ;;
    ui-v0.5.1072) printf '%s\n' "2280a8915b0ed5e8d67d56ea92d5ccd1d5a442326453da97e02a7d25adf9ddc5" ;;
    ui-v0.5.1073) printf '%s\n' "7daead4d55cee9e88e446a6a1f9e31a1f53caa9a9e98dc674c3a5cfa1f806dab" ;;
    ui-v0.5.1074) printf '%s\n' "4a0aa9abe77ca9fd6d4d95f45b5eff1bdcbdcebfa1f79122ddc7236d92f67ded" ;;
    ui-v0.5.1075) printf '%s\n' "600605ebb45c2492ccde42b6b5290eb9e9a040b049410782d7f8bb0267b6dd2d" ;;
    spec-v0.1.649) printf '%s\n' "1cdd1200dddae62edfe5dbaf35f22a6fb9dda3eaea66b3321d56ed8335dcf635" ;;
    spec-v0.1.651) printf '%s\n' "33bdb5f11ec83b291b477b25e5a3a40ed1070c4a831af951d8692505e151c484" ;;
    ui-v0.5.1076) printf '%s\n' "1c877ebeec8407b0174a905d382ed60c8e1a90c619d7234f4359a8a82ceb1549" ;;
    ui-v0.5.1077) printf '%s\n' "c045e6c6d2b9ecf725496015a4e82bf4908546eee4ad14e420ebe18baf5359d5" ;;
    spec-v0.1.652) printf '%s\n' "4bb3890c8446f5d6b16552e18e592ce0428ae58b24ab281d768e87aaf5822527" ;;
    spec-v0.1.654) printf '%s\n' "dfb4abaa1a0ddc295ead317f26f27c8db57c60705b6f786dadefdaddf742a32a" ;;
    spec-v0.1.655) printf '%s\n' "96ee9099d6d805bdc8965181b427fe22ef58eb3d17d35a902b5970bd96c4074a" ;;
    spec-v0.1.656) printf '%s\n' "973a65d0c6b2315383dff23f9b521ca8608717931e424ad1338cf315a096403c" ;;
    ui-v0.5.1079) printf '%s\n' "f934d147627e73403e401635a47d35027b7454ddcc5b5442dae46732bc94d893" ;;
    ui-v0.5.1081) printf '%s\n' "31cbbffa590e8a85c9cfa70a7126e8681a7ea7c908593790d8efe3bcd3b7ba74" ;;
    ui-v0.5.1082) printf '%s\n' "8c92d97918e686f0fd8df0d2256962e951f9b82d117349f6d3a126b0c7ae7910" ;;
    spec-v0.1.657) printf '%s\n' "be890a76f2f34a9c83b940da0b586679336c9557081ccc4360f3de9ed289a19f" ;;
    ui-v0.5.1083) printf '%s\n' "72a76e21e0e0d586b641aefad20b755451cdb87134d59222ac2466f64cf878c5" ;;
    spec-v0.1.658) printf '%s\n' "272dd25f7763aa3ac434a2545fafccd35874125979f7f5ec79c401dc28d5a383" ;;
    spec-v0.1.662) printf '%s\n' "36e6ec31eb49c04fa7db83587021e6cebb4916a09daf14670830bb159b0741eb" ;;
    ui-v0.5.1084) printf '%s\n' "07f30a88e87a67754b68617f7dd6734c526cabbc3f9b784b15cee965ea595bc6" ;;
    spec-v0.1.664) printf '%s\n' "db339428cc99ffc88b7c1e31f978ed41352c15eb3fb1f7db285a09f13387d780" ;;
    ui-v0.5.1086) printf '%s\n' "f1eda32fdc4debcb255987fc9e42091659fb31562818a589ed78b7f049ef2690" ;;
    spec-v0.1.661) printf '%s\n' "68a964885c426cf7e1f1e7b8d3382c36ac9fc738116038cf7f82dd52fadab8ed" ;;
    spec-v0.1.665) printf '%s\n' "b87fc1a89b2f2414076f940ebe0e30fba66412a5b339389b65c567649ed16e5c" ;;
    ui-v0.5.1088) printf '%s\n' "c53471a21c2575ba18cfa7927d857db5561aa917afd2bdc468fd0dfaafa3917e" ;;
    spec-v0.1.666) printf '%s\n' "5dfa142eb60743a0efc717f556ed8c81f8c4cadb26400c3f942d1c91c2b6dda3" ;;
    ui-v0.5.1089) printf '%s\n' "23bb01f158c22353b6769d2180b984457e20a75be0c1ea4d194c97d62ff31758" ;;
    ui-v0.5.1092) printf '%s\n' "8bbc7e95bb020733ca04a022adb5fe2ca7b0b23339b1fc80f3af8e75f8353160" ;;
    spec-v0.1.667) printf '%s\n' "fdc9ef6a4efaf30e6cd35a9bfb2b38285c830e2f23e251566d988c0c5787be9f" ;;
    ui-v0.5.1093) printf '%s\n' "c5c46381936ce8c7bf0e4cfa7545225b95af62ef4d23cf7257c8ca6f5fa6fdcb" ;;
    ui-v0.5.1095) printf '%s\n' "0a4935c46c36bf191ef0e42139e40486db4740c21b3038bb67dfdf7e8ff9def9" ;;
    ui-v0.5.1096) printf '%s\n' "c7215b5dc61be1cd4dc0ffac24ea5be9b4e4dfed64a31de83bcee373d22ec994" ;;
    spec-v0.1.669) printf '%s\n' "d00eb01aa04a22767dfdbf39f81f1e8ce7e57eef63a87399e31d1199b54ba575" ;;
    spec-v0.1.670) printf '%s\n' "94007f491dfcc63e59c1bf2d8abee352e8f1da7f5d3e4246627e2a22ce854028" ;;
    ui-v0.5.1098) printf '%s\n' "6aaa0658aff44f8874d81c8fab07da022393b21801efb325187474766753ce1e" ;;
    ui-v0.5.1099) printf '%s\n' "e5ffab4d02687d2c8882ea842ea1288d2fa5781028c419fdd1651ae0f770d7ef" ;;
    ui-v0.5.1100) printf '%s\n' "81fcf98e02e59d60f5b74c2f86cd1a1331620fade34cdb0ca531f306457b4dac" ;;
    ui-v0.5.1102) printf '%s\n' "5dafe5ee84e84faa551f074ddc26016f8729bbf53d1f646eba059a0d25b703c8" ;;
    spec-v0.1.671) printf '%s\n' "76b6a57150154e1d2e289e82836d9b3031e4b953014c4eeca34bb6bb67b032fe" ;;
    ui-v0.5.1103) printf '%s\n' "d687a1cb1add0a5cf34d55328269355f9fadf7b9764cdb1d5147d1184932bbc8" ;;
    ui-v0.5.1104) printf '%s\n' "bfe8d810ab6281eb3ca173b0142bc039ca1a672eb2693810fffe5b2ac5518914" ;;
    spec-v0.1.672) printf '%s\n' "1e11a268ad9cb2982492aeae16db75a3787115cbe841652abd0cc35592b9b280" ;;
    ui-v0.5.1105) printf '%s\n' "cb800623d5ff5b5627333a204e6cb5487f7472e0ea9f11a64499538380c2578c" ;;
    ui-v0.5.1106) printf '%s\n' "11f6c9f9694374e414c8617e77d134d755d7943dc360d478762a3da97045880d" ;;
    ui-v0.5.1109) printf '%s\n' "add503f712acac3c5e9ca1bb2b968f20be690f045af2a4fe08480267b30c7991" ;;
    spec-v0.1.675) printf '%s\n' "30563bacb91bdfeeb1e77e7f5c14f9378ea6b57e4adc1d84c17ad74cecefa41e" ;;
    ui-v0.5.1111) printf '%s\n' "4cce3403ac09c41ea5c8dfe4bb08f0f7e43cd096feaaacb801cb8ce66344e2f4" ;;
    spec-v0.1.676) printf '%s\n' "3a0ebef20f857a3a055cab2346445de3359cea575499aac359b711774907b02f" ;;
    ui-v0.5.1112) printf '%s\n' "f2c78ec55daaaa0a0afe46bc2bc30b3894935d9e3fe442cb0d6548d242de0c79" ;;
    spec-v0.1.677) printf '%s\n' "3fd04358d52ec5c3883f4841f3d27eaedb42bdb26ac44478ddb22b1055e5152e" ;;
    ui-v0.5.1113) printf '%s\n' "9ec6f8c2b690777d196c305dcb3e002834aa70711b04fbcec31a0e4683ed7dce" ;;
    ui-v0.5.1114) printf '%s\n' "fa07af782a120519b41d94878d1f6ed35604c1b51681f7b9976f59676ecaecfb" ;;
    ui-v0.5.1116) printf '%s\n' "99cfc03000e5d4245148edcb4eccd46ec62cb7118cdd288d55159ac39c7cb919" ;;
    ui-v0.5.1117) printf '%s\n' "fb150be0c98e972f7dd9ccc1dfd485e747d4156d5de9770947dba402fcbbe94e" ;;
    ui-v0.5.1118) printf '%s\n' "989c34fc46b0b57d28343db6f3b972def328ccca0711484b5347b6f6d5e85fea" ;;
    spec-v0.1.678) printf '%s\n' "128a357690b2389922ec239928fd1bf3532905b98c7c82cae19e3994680843d6" ;;
    ui-v0.5.1119) printf '%s\n' "e6a04cfbde09a6a4d475034c94436db3d97c876bf947811c230d2c2d836876bd" ;;
    spec-v0.1.679) printf '%s\n' "3262769a29ee10f54631acd525019ab854e4fb79f5b2d232f36a33f96ef78bc0" ;;
    ui-v0.5.1120) printf '%s\n' "552b78700d73577c179298d1e247f8d5a37f7fccc0ce3ecff38fa721ffd108b1" ;;
    ui-v0.5.1121) printf '%s\n' "f8666fd56af4b1120d7daf828f0e1d9980d4275fb952bcc99d6ec25253b82156" ;;
    spec-v0.1.680) printf '%s\n' "52d8f2ebf99986051d2dfcacb8219aa34c536b288d67b79e7e9e05fe9b677152" ;;
    ui-v0.5.1126) printf '%s\n' "1c412e75c3e50c1c35d003e3699a724f47cccbed0fac4a8f838db18a04e9d08d" ;;
    spec-v0.1.684) printf '%s\n' "4d11c928b92870e43dcdf658239e9aa6687a7305737dd0d3c25bfcb20a69f7f6" ;;
    ui-v0.5.1127) printf '%s\n' "a45dd921162cd802e3769731f4cf74f97a984e6da294cc737722d879d76893f7" ;;
    spec-v0.1.685) printf '%s\n' "6bdc5313729c796235e2766145d9b8949f371a0959cd03fcb003ffc16e191304" ;;
    *) return 1 ;;
  esac
}

# The Commons packages a Stack's backend/package.json names, one per line as "<package> <dir> <tag>":
# file:../../commons-tags/<dir>/<package> with <dir> = <package>-<tag>. This is the one place the pins
# come from, so they cannot drift from the Stack at STACK_TAG.
stack_commons_deps() {
  local manifest="$1" label="${2:-}" line pkg dir leaf tag found=0
  [ -n "$label" ] || label="The Stack's backend/package.json"
  while IFS= read -r line; do
    pkg=$(printf '%s\n' "$line" | sed -n 's#.*"@maipai/\([a-z][a-z0-9-]*\)"[[:space:]]*:[[:space:]]*"file:\.\./\.\./commons-tags/\([^/"]*\)/\([^/"]*\)".*#\1#p')
    dir=$(printf '%s\n' "$line" | sed -n 's#.*"@maipai/\([a-z][a-z0-9-]*\)"[[:space:]]*:[[:space:]]*"file:\.\./\.\./commons-tags/\([^/"]*\)/\([^/"]*\)".*#\2#p')
    leaf=$(printf '%s\n' "$line" | sed -n 's#.*"@maipai/\([a-z][a-z0-9-]*\)"[[:space:]]*:[[:space:]]*"file:\.\./\.\./commons-tags/\([^/"]*\)/\([^/"]*\)".*#\3#p')
    [ -n "$pkg" ] || continue
    if [ "$leaf" != "$pkg" ] || [ "${dir#"${pkg}-"}" = "$dir" ]; then
      log "${label} names @maipai/${pkg} as ${dir}/${leaf}, which is not <package>-<tag>/<package>. The Stack was bumped to a layout this script does not know; update stack_commons_deps in scripts/install.sh and scripts/engine-computer/maipai-engine."
      return 1
    fi
    tag="${dir#"${pkg}-"}"
    printf '%s %s %s\n' "$pkg" "$dir" "$tag"
    found=1
  done < "$manifest"
  [ "$found" = 1 ] || { log "${label} names no Commons package under ../../commons-tags/. Check that this installer matches the source it fetched."; return 1; }
}

sha256_file() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  else
    shasum -a 256 "$file" | awk '{print $1}'
  fi
}

# One Commons package into <workspace>/commons-tags/<dir>/<package>, the place the Stack's
# file:../../commons-tags/<dir>/<package> resolves to from <workspace>/stack/backend.
# With a fifth argument "with-siblings", every package the placed one names as file:../<name> (the
# ui tag names spec that way) is also taken from the same archive, into <dir>/<name>, so that
# package builds against the sibling of its own commit and never against a spec tag another
# package of the Stack pinned. That sibling is covered by the one verified digest.
fetch_one_stack_commons() {
  local work="$1" pkg="$2" dir="$3" tag="$4" siblings="${5:-}" expected actual tmp dest="$1/commons-tags/$3" name
  if ! expected=$(commons_archive_sha256 "$tag"); then
    log "Commons ${tag} is pinned by a package.json, and this script has no pinned SHA-256 for it. Add the SHA-256 of https://github.com/getmaipai/commons/archive/refs/tags/${tag}.tar.gz to commons_archive_sha256 in scripts/install.sh and scripts/engine-computer/maipai-engine, then run this again."
    return 1
  fi
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' RETURN
  log "Fetching getmaipai/commons@${tag}..."
  if ! curl -fsSL "https://github.com/getmaipai/commons/archive/refs/tags/${tag}.tar.gz" -o "${tmp}/commons.tar.gz"; then
    log "Could not download Commons ${tag} from https://github.com/getmaipai/commons/archive/refs/tags/${tag}.tar.gz. Check that this computer can reach github.com, then run this again."
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  if ! actual=$(sha256_file "${tmp}/commons.tar.gz"); then
    log "Could not compute the SHA-256 of the Commons ${tag} download. Install sha256sum (or shasum), then run this again."
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  if [ "$actual" != "$expected" ]; then
    log "Commons ${tag} archive SHA-256 mismatch: expected ${expected}, got ${actual}. The download may be damaged: run this again, and if it fails the same way, do not continue and report both digests."
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  if ! mkdir -p "$dest"; then
    log "Could not create ${dest}. Check that the folder is writable, then run this again."
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  if ! tar -xzf "${tmp}/commons.tar.gz" -C "$dest" --strip-components=1 "commons-${tag}/${pkg}"; then
    log "Could not unpack ${pkg} from the Commons ${tag} archive. Run this again; if it repeats, the archive no longer has a ${pkg} folder and the Stack pin needs a new tag."
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  if [ ! -f "${dest}/${pkg}/package.json" ]; then
    log "Commons ${tag} archive is missing ${pkg}/package.json. The Stack pin needs a Commons tag that has it."
    trap - RETURN
    rm -rf "$tmp"
    return 1
  fi
  if [ "$siblings" = "with-siblings" ]; then
    for name in $(grep -oE '"file:\.\./[a-z0-9-]+"' "${dest}/${pkg}/package.json" | sed -E 's/^"file:\.\.\/(.*)"$/\1/'); do
      if ! tar -xzf "${tmp}/commons.tar.gz" -C "$dest" --strip-components=1 "commons-${tag}/${name}" || [ ! -f "${dest}/${name}/package.json" ]; then
        log "Could not unpack ${name}, which ${pkg} in the Commons ${tag} archive names as file:../${name}. The Stack pin needs a Commons tag whose archive has it."
        trap - RETURN
        rm -rf "$tmp"
        return 1
      fi
    done
  fi
  trap - RETURN
  rm -rf "$tmp"
}

# Every Commons package the fetched Stack names, laid beside it: <workspace>/stack is the Stack,
# <workspace>/commons-tags/<package>-<tag>/<package> is each package, so ../../commons-tags/... from
# <workspace>/stack/backend resolves (core and spec at STACK_TAG). Reads the names from the Stack's
# own backend/package.json, so call it after the Stack is unpacked. The Stack's admin page
# (admin-ui/package.json, its @maipai/ui) is placed last by fetch_stack_admin_ui, which never fails.
fetch_stack_commons() {
  local work="$1" dry_run="$2"
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] would fetch each getmaipai/commons tag named in ${work}/stack/backend/package.json (known: core-v0.1.0 sha256 $(commons_archive_sha256 core-v0.1.0), spec-v0.1.136 sha256 $(commons_archive_sha256 spec-v0.1.136)) into ${work}/commons-tags/<package>-<tag>/<package>, then the ui tag named in ${work}/stack/admin-ui/package.json the same way (skipped, with a note, if it cannot be placed)"
    return 0
  fi
  local manifest="${work}/stack/backend/package.json" deps pkg dir tag
  if [ ! -f "$manifest" ]; then
    log "The Stack's backend/package.json is not at ${manifest}, so its Commons packages cannot be read. Fetch the Stack source into ${work}/stack first, then run this again."
    return 1
  fi
  deps=$(stack_commons_deps "$manifest") || return 1
  while read -r pkg dir tag; do
    fetch_one_stack_commons "$work" "$pkg" "$dir" "$tag" || return 1
  done <<< "$deps"
  # A package the Stack names can itself name a sibling as file:../<name> (core-v0.1.8 names spec): link it to the spec tag the Stack
  # names, or bun cannot link it and no Stack built after that tag was ever placed.
  link_commons_siblings "$work" "$deps"
  fetch_stack_admin_ui "$work" "$deps"
}

# The Stack's admin page builds from admin-ui/, whose package.json names @maipai/ui as
# file:../../commons-tags/ui-<tag>/ui, the same layout as backend/. Place that tag (digest-checked
# like every other) so the Stack's build-binary.sh finds it and builds the page into the binary
# folder. Never fatal: the page is optional (build-binary.sh ships the binary without it and /admin
# answers 503), so any failure here removes what it half-placed, says so in one sentence and returns 0.
fetch_stack_admin_ui() {
  local work="$1" backend_deps="$2" manifest="${work}/stack/admin-ui/package.json" ui_deps="" row pkg dir tag placed="" why
  [ -f "$manifest" ] || return 0
  grep -q 'file:\.\./\.\./commons-tags/' "$manifest" || return 0
  if ! ui_deps=$(stack_commons_deps "$manifest" "The Stack's admin-ui/package.json"); then
    log "${ui_deps}"
    log "The Stack's admin page was skipped because its package list could not be read; the Stack itself is installed without it."
    return 0
  fi
  while read -r pkg dir tag; do
    [ -n "$pkg" ] || continue
    # A ui folder left by an earlier run is kept only when its own siblings are real folders (an older layout linked spec to
    # the backend's spec tag, which does not match the ui's own source); otherwise it is placed again.
    if [ -f "${work}/commons-tags/${dir}/${pkg}/package.json" ] && ! ui_has_stale_sibling "${work}/commons-tags/${dir}" "$pkg"; then continue; fi
    rm -rf "${work}/commons-tags/${dir}"
    if ! fetch_one_stack_commons "$work" "$pkg" "$dir" "$tag" with-siblings; then
      rm -rf "${work}/commons-tags/${dir}"
      for row in $placed; do rm -rf "${work}/commons-tags/${row}"; done
      log "The Stack's admin page was skipped because Commons ${tag} could not be placed (see the line above); the Stack itself is installed without it, and running this installer again tries the page again."
      return 0
    fi
    placed="${placed} ${dir}"
  done <<< "$ui_deps"
  # No linking: each ui package arrived with its own file:../ siblings from its own archive (fetch_one_stack_commons).
  # The backend's spec tag is never used for the page: it can be older than the spec the page's ui was written against.
  return 0
}

# True when a placed package's file:../<name> sibling is missing or is a link (not the folder from its own archive).
ui_has_stale_sibling() {
  local pdir="$1" pkg="$2" name
  for name in $(grep -oE '"file:\.\./[a-z0-9-]+"' "${pdir}/${pkg}/package.json" | sed -E 's/^"file:\.\.\/(.*)"$/\1/'); do
    if [ -L "${pdir}/${name}" ] || [ ! -f "${pdir}/${name}/package.json" ]; then return 0; fi
  done
  return 1
}

# When the Stack build fails with the admin page's @maipai/ui in place, move that package aside so
# build-binary.sh builds without the page, and say so in one sentence. Fails (builds nothing aside)
# when there is no such package, so a real build failure is still a failure.
skip_stack_admin_ui() {
  local source_dir="$1" ui_dep ui_path
  [ -f "${source_dir}/admin-ui/package.json" ] || return 1
  ui_dep=$(sed -n 's#.*"@maipai/ui"[[:space:]]*:[[:space:]]*"file:\([^"]*\)".*#\1#p' "${source_dir}/admin-ui/package.json")
  [ -n "$ui_dep" ] || return 1
  ui_path="${source_dir}/admin-ui/${ui_dep}"
  [ -f "${ui_path}/package.json" ] || return 1
  rm -rf "${ui_path}.skipped"
  mv "$ui_path" "${ui_path}.skipped" || return 1
  log "The Stack's admin page was skipped because it did not build here; the Stack itself is built without it."
}

# Builds via the Stack's own scripts/build-binary.sh (one definition:
# this installer never re-implements what that script already does -
# compile, the migrations/ and ort-wasm/ siblings, and backend-src/, the vendored
# source the stt worker runs from until getmaipai/stack#8 is fixed
# upstream). OUT_DIR points straight at the runtime location; the fetched
# source above is scratch, removed once this returns. SKIP_VERIFY=1: the
# script's own live check (a real network download and transcription) is
# what this item's own report proves once, by hand - repeating it on
# every household's install would mean a real download and a minute-plus
# delay on every single install, for a proof this installer's own later
# /healthz poll already re-covers for the daemon half.
build_stack_binary() {
  local source_dir="$1" out_dir="$2" bun_bin="$3" dry_run="$4"
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] would run ${source_dir}/scripts/build-binary.sh (OUT_DIR=${out_dir}, SKIP_VERIFY=1) with $(dirname "$bun_bin") first on PATH"
    return
  fi
  PATH="$(dirname "$bun_bin"):$PATH" OUT_DIR="$out_dir" SKIP_VERIFY=1 bash "${source_dir}/scripts/build-binary.sh" && return 0
  # A page that will not build must not take the Stack with it: move its package aside and build once more without the page.
  skip_stack_admin_ui "$source_dir" || return 1
  PATH="$(dirname "$bun_bin"):$PATH" OUT_DIR="$out_dir" SKIP_VERIFY=1 bash "${source_dir}/scripts/build-binary.sh" || return 1
}

# Stack's build-binary.sh clears OUT_DIR before compiling. Keep its
# scratch output outside the engine install root, where the Bun runtime
# lives, then copy only the compiled payload into place.
publish_engine_stack_binary() {
  local built_dir="$1" out_dir="$2" binary_name="$3" artifact
  mkdir -p "$out_dir" || return 1
  for artifact in "$binary_name" migrations backend-src ort-wasm; do
    [ -e "${built_dir}/${artifact}" ] || return 1
    rm -rf "${out_dir:?}/${artifact}" || return 1
    cp -a "${built_dir}/${artifact}" "$out_dir/" || return 1
  done
  # The admin page is optional (a build without it is a working Stack); a page left from an older build must not outlive this one.
  rm -rf "${out_dir:?}/admin-ui" || return 1
  if [ -d "${built_dir}/admin-ui" ]; then cp -a "${built_dir}/admin-ui" "$out_dir/" || return 1; fi
}

# install-service's own argv, one token per line - the single source
# both the --dry-run log line (stack_install_service_command, below,
# built from this) and the real sudo -u/env call below actually run
# from, so the two can never quietly drift apart. A code review found
# an earlier version had them hand-duplicated instead: the comment
# claimed they were "the same command" but only the display half
# actually came from the shared helper - a future env var added to only
# one would have passed every test while being silently wrong in the
# other.
stack_install_service_argv() {
  local binary="$1" data_dir="$2" port="$3" bun_bin="$4"
  printf '%s\n' "STACK_DATA_DIR=${data_dir}" "PORT=${port}" "STACK_BUN_BIN=${bun_bin}" "$binary" "install-service"
}

# The same argv as one readable line, for --dry-run's own log output
# and for a test to assert on without shelling out to the real thing.
# `while read` into an array, not `mapfile`/`readarray` (bash 4+ only) -
# this script's own `#!/usr/bin/env bash` resolves to macOS's system
# bash on an unmodified Mac, which is 3.2.57 (Apple has not shipped a
# newer one in years, for licensing reasons) and does not have it at
# all; found live, running this exact line on this dev Mac.
stack_install_service_command() {
  local args=() line
  while IFS= read -r line; do args+=("$line"); done < <(stack_install_service_argv "$@")
  echo "${args[*]}"
}

# STACK-SIGN-01 (2026-11-29): macOS remembers a "may this program access files on a removable (or network) volume" answer per program
# identity. The Stack is compiled here on every Stack bump, and an ad-hoc signature's identity is the hash of the file, so every rebuild was
# a new program to macOS: the prompt came back, and until someone clicked Allow at the Mac the Stack's first read of a model on the external
# drive blocked and the whole Stack stopped answering. Signing every build with one local identity (a self-signed code-signing certificate
# made once on this computer, kept in its own keychain, never leaving it) and one identifier gives every build the same designated
# requirement, so the answer given once stays valid across rebuilds. Not trusted by anyone else and not an Apple Developer ID: it only names
# the program to this Mac's own privacy settings. Needs root (the installer's normal case); MAIPAI_SIGNING_DIR moves it for tests.
STACK_SIGNING_NAME="MaiPai Stack Local Signing"
STACK_SIGNING_IDENTIFIER="ai.maipai.stack"
stack_signing_dir() { echo "${MAIPAI_SIGNING_DIR:-/var/db/maipai-signing}"; }
# Prints the SHA-1 of the local signing certificate, making the keychain and certificate the first time. Returns 1 when it cannot.
ensure_stack_signing_identity() {
  local dir kc pass_file pass work p12pass hash
  dir=$(stack_signing_dir); kc="${dir}/maipai-stack.keychain-db"; pass_file="${dir}/keychain-pass"
  command -v security >/dev/null 2>&1 && command -v openssl >/dev/null 2>&1 || return 1
  mkdir -p "$dir" && chmod 0700 "$dir" || return 1
  if [ ! -s "$pass_file" ]; then (umask 077; openssl rand -hex 24 > "$pass_file") || return 1; fi
  pass=$(cat "$pass_file") || return 1
  if [ ! -f "$kc" ]; then security create-keychain -p "$pass" "$kc" >/dev/null 2>&1 || return 1; fi
  security unlock-keychain -p "$pass" "$kc" >/dev/null 2>&1 || return 1
  # No auto-lock: an install that runs for an hour must still find the key unlocked.
  security set-keychain-settings "$kc" >/dev/null 2>&1 || true
  hash=$(security find-certificate -c "$STACK_SIGNING_NAME" -Z "$kc" 2>/dev/null | awk '/SHA-1 hash/ {print $3; exit}')
  if [ -z "$hash" ]; then
    work=$(mktemp -d) || return 1
    p12pass=$(openssl rand -hex 16)
    if ! { openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -subj "/CN=${STACK_SIGNING_NAME}" \
          -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" -addext "basicConstraints=critical,CA:false" \
          -keyout "${work}/key.pem" -out "${work}/cert.pem" >/dev/null 2>&1 \
        && openssl pkcs12 -export -inkey "${work}/key.pem" -in "${work}/cert.pem" -out "${work}/id.p12" -passout "pass:${p12pass}" >/dev/null 2>&1 \
        && security import "${work}/id.p12" -k "$kc" -P "$p12pass" -f pkcs12 -T /usr/bin/codesign >/dev/null 2>&1; }; then
      rm -rf "$work"; return 1
    fi
    rm -rf "$work"
    # Lets codesign use the key without a dialog.
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$kc" >/dev/null 2>&1 || true
    hash=$(security find-certificate -c "$STACK_SIGNING_NAME" -Z "$kc" 2>/dev/null | awk '/SHA-1 hash/ {print $3; exit}')
  fi
  [ -n "$hash" ] || return 1
  echo "$hash"
}
# Signs the Stack binary with the local identity. Any failure leaves the ad-hoc signature clear_quarantine_and_sign gave it (the Stack
# still runs; macOS just asks again after the next rebuild) and says so.
sign_stack_binary() {
  local os="$1" binary="$2" hash kc
  [ "$os" = "darwin" ] || return 0
  command -v codesign >/dev/null 2>&1 || return 0
  if [ "$(id -u)" != 0 ] && [ -z "${MAIPAI_SIGNING_DIR:-}" ]; then return 0; fi
  kc="$(stack_signing_dir)/maipai-stack.keychain-db"
  if hash=$(ensure_stack_signing_identity) \
    && codesign --force --sign "$hash" --keychain "$kc" --identifier "$STACK_SIGNING_IDENTIFIER" "$binary" >/dev/null 2>&1 \
    && codesign --verify "$binary" >/dev/null 2>&1; then
    log "Signed the Stack with this computer's own MaiPai signing identity, so a macOS file-access permission given once stays valid after updates."
    return 0
  fi
  log "Could not sign the Stack with this computer's MaiPai signing identity; it keeps a basic signature. macOS may ask again whether it may read files on an external drive after each update: click Allow on the Mac's screen."
  codesign --verify "$binary" >/dev/null 2>&1 || codesign --force --sign - "$binary" >/dev/null 2>&1 || true
  return 0
}

# STORAGE-DECLARED-03: the backup folders are root-only, so the Stack (which runs as the console user) could not size them for its Overview.
# Give that one user read-only access (list, search, read; no write, no delete) to each backup folder that exists, inherited by what
# lands in them later. Idempotent: macOS skips a folder that already has the user's entry; Linux setfacl replaces the same entry.
# Nobody else gains access, and the folders keep mode 0700.
grant_stack_read_backups() {
  local root="$1" os="$2" user="$3" dir
  [ -n "$user" ] || return 0
  for dir in "${MAIPAI_BACKUP_DIR:-${root}/backups}" "${root}/received-backups" "${root}/upgrade-backups"; do
    [ -d "$dir" ] || continue
    if [ "$os" = "linux" ]; then
      setfacl -R -m "u:${user}:rX" "$dir" 2>/dev/null || log "Could not let the Stack read ${dir}; its Overview will show that folder as size unknown."
      setfacl -R -d -m "u:${user}:rX" "$dir" 2>/dev/null || true
    else
      if ls -led "$dir" 2>/dev/null | grep -q "user:${user} allow .*directory_inherit"; then continue; fi
      chmod -R +a "${user} allow list,search,readattr,readextattr,readsecurity,read,file_inherit,directory_inherit" "$dir" 2>/dev/null || log "Could not let the Stack read ${dir}; its Overview will show that folder as size unknown."
    fi
  done
}

# SHIP-FAST-02 (2026-12-31): launchd tears a service down asynchronously, so a fixed two seconds was often too short and the first
# install-service failed with "Bootstrap failed: 5". Wait until launchd no longer knows the Stack, then go on (bounded).
wait_stack_unloaded() {
  local os="$1" stack_user="$2" uid waited=0
  uid="$(id -u "$stack_user" 2>/dev/null || true)"
  while [ "$waited" -lt "${MAIPAI_STACK_UNLOAD_WAIT:-20}" ]; do
    run_as_console_user "$os" "$stack_user" launchctl print "gui/${uid}/com.maipai.stack" >/dev/null 2>&1 || return 0
    sleep 1
    waited=$((waited + 1))
  done
  log "The old Stack service is still loaded after ${waited} seconds; installing anyway."
}

install_stack_service() {
  local install_root="$1" bun_bin="$2" os="$3" arch="$4" dry_run="$5"
  local stack_dir="${install_root}/stack"
  local stack_data_dir="${stack_dir}/data"
  local binary="${stack_dir}/$(render_stack_binary_name "$os" "$arch")"
  local stack_user
  stack_user=$(find_console_user "$os")

  if [ "$dry_run" = "yes" ]; then
    # find_free_port() below opens a real loopback socket per candidate
    # port (port_in_use()'s own /dev/tcp probe) - a code review found
    # this ran unconditionally, breaking --dry-run's own documented "no
    # network call" guarantee (real, not theoretical, in a network-
    # sandboxed CI container). The base port is shown instead; a real
    # run may pick a higher one if it's already taken.
    log "[dry-run] would create ${stack_data_dir} (0700, owned by ${stack_user:-<no console user found>})"
    log "[dry-run] would write ${stack_user:-<no console user found>} to ${stack_dir}/.user"
    log "[dry-run] would run as ${stack_user:-<no console user found>}: $(stack_install_service_command "$binary" "$stack_data_dir" "$STACK_PORT_BASE" "$bun_bin") (or a higher port near ${STACK_PORT_BASE} if that one is taken)"
    [ "$os" = "linux" ] && log "[dry-run] would run: loginctl enable-linger ${stack_user:-<no console user found>}"
    log "[dry-run] would poll http://127.0.0.1:${STACK_PORT_BASE}/healthz (or that higher port)"
    log "[dry-run] would run: bun run backend/scripts/set-setting.ts engines.stack.url http://127.0.0.1:${STACK_PORT_BASE} --only-if-empty-or-prefix http://127.0.0.1: (port as above)"
    return 0
  fi

  # An upgrade keeps the port the Stack already uses. Without this the old
  # Stack still held its own port while this ran, find_free_port moved to
  # the next one (8771), and Home kept pointing at 8770: chat was down
  # until the setting was fixed by hand (2026-10-28).
  local stack_port previous_stack_port
  previous_stack_port=$(read_marker "${stack_dir}/.port")
  stack_port=$(choose_stack_port "$previous_stack_port")

  # `set -e` is suppressed for this whole function (called under `if !`
  # in main()/setup_stack()), which also suppresses bash's normal
  # early-exit on a failing command WITHIN the function body, not just
  # the function's own final exit status - proven live, since it is
  # exactly the kind of thing that looks right and silently is not.
  # Every step below is therefore checked and returned from explicitly;
  # none are left to `-e` to stop at.
  [ -n "$stack_user" ] || { log "Could not determine the logged-in console user. The MaiPai Stack is required; installation cannot continue."; return 1; }
  [ -x "$binary" ] || { log "The compiled Stack binary is missing at ${binary}. The MaiPai Stack is required; installation cannot continue."; return 1; }

  mkdir -p "$stack_data_dir" || { log "Could not create ${stack_data_dir}. The MaiPai Stack is required; installation cannot continue."; return 1; }
  chmod 0700 "$stack_data_dir" || { log "Could not set ${stack_data_dir} owner-only. The MaiPai Stack is required; installation cannot continue."; return 1; }
  chown -R "$stack_user" "$stack_dir" || { log "Could not chown ${stack_dir} to ${stack_user}. The MaiPai Stack is required; installation cannot continue."; return 1; }
  grant_stack_read_backups "$install_root" "$os" "$stack_user"
  echo "$stack_user" > "${stack_dir}/.user" || { log "Could not write ${stack_dir}/.user. The MaiPai Stack is required; installation cannot continue."; return 1; }

  local install_service_argv=() argv_line
  while IFS= read -r argv_line; do install_service_argv+=("$argv_line"); done < <(stack_install_service_argv "$binary" "$stack_data_dir" "$stack_port" "$bun_bin")
  clear_quarantine_and_sign "$os" "$stack_dir" "$binary"
  sign_stack_binary "$os" "$binary"
  # 2026-10-30: install-service failed with "Bootstrap failed: 5: Input/output error" when the old Stack service was still loaded or
  # still shutting down (launchd tears a service down asynchronously). Unload it first, give launchd a moment, and try the
  # install up to three times before giving up.
  if [ "$os" = "darwin" ]; then
    run_as_console_user "$os" "$stack_user" launchctl bootout "gui/$(id -u "$stack_user" 2>/dev/null)/com.maipai.stack" >/dev/null 2>&1 || true
    wait_stack_unloaded "$os" "$stack_user"
  fi
  local install_attempt=1 install_ok=no
  while [ "$install_attempt" -le 3 ]; do
    if run_as_console_user "$os" "$stack_user" "${install_service_argv[@]}"; then install_ok=yes; break; fi
    log "The Stack's install-service command did not succeed (try ${install_attempt} of 3)."
    install_attempt=$((install_attempt + 1))
    sleep 3
  done
  [ "$install_ok" = yes ] \
    || { log "The Stack's install-service command failed. The MaiPai Stack is required; installation cannot continue. On a Mac this usually means no one is logged in at the Mac's own screen: log in there, open Terminal, and run the installer again."; return 1; }
  echo "$stack_port" > "${stack_dir}/.port" || { log "Could not write ${stack_dir}/.port. The MaiPai Stack is required; installation cannot continue."; return 1; }
  if [ "$os" = "linux" ]; then
    loginctl enable-linger "$stack_user" 2>/dev/null || true
  fi

  log "Waiting for the Stack to answer at http://127.0.0.1:${stack_port}/healthz..."
  # STACK-WAIT-01 (2026-11-29): a Stack start can take minutes (engines checked, models opened), and before VOLUME-STALL-01 a Stack held by a
  # macOS permission prompt or a sleeping external drive accepted connections and answered nothing for 2 to 20+ minutes. So each try has its
  # own time limit (-m 5), the wait is by the clock, not by a count of tries (40 tries of up to 3.5 s gave up after about 2 minutes and sent
  # the install into a rollback that then failed too), and the default is 15 minutes. STACK_HEALTH_WAIT_SECONDS changes it; STACK_HEALTH_TRIES
  # (tests) counts tries instead.
  local tries=0 max_tries="${STACK_HEALTH_TRIES:-}" wait_seconds="${STACK_HEALTH_WAIT_SECONDS:-900}" started=$SECONDS kicked=no next_note=30 waited
  while ! curl -sf -m 5 "http://127.0.0.1:${stack_port}/healthz" >/dev/null 2>&1; do
    tries=$((tries + 1)); waited=$((SECONDS - started))
    # install-service can leave the new service file written but not loaded
    # (2026-10-28: the Stack stayed down until `launchctl bootout`/`bootstrap` was run
    # by hand). After a minute (or halfway through a counted wait), ask the Stack to start itself once.
    if [ "$kicked" = no ] && { { [ -n "$max_tries" ] && [ "$tries" -ge $((max_tries / 2)) ]; } || { [ -z "$max_tries" ] && [ "$waited" -ge 60 ]; }; }; then
      kicked=yes
      log "The Stack has not answered yet. Asking its service to start."
      run_as_console_user "$os" "$stack_user" "STACK_DATA_DIR=${stack_data_dir}" "PORT=${stack_port}" "STACK_BUN_BIN=${bun_bin}" "$binary" start >/dev/null 2>&1 || log "The Stack's start command did not succeed; still waiting."
    fi
    if [ -z "$max_tries" ] && [ "$waited" -ge "$next_note" ]; then
      next_note=$((next_note + 60))
      log "Still waiting for the Stack (${waited} s of up to ${wait_seconds} s). If the Mac's screen shows a prompt asking whether maipai-stack may access files on a removable or network volume, click Allow. An external drive that is asleep or unplugged can also slow its start."
    fi
    if { [ -n "$max_tries" ] && [ "$tries" -ge "$max_tries" ]; } || { [ -z "$max_tries" ] && [ "$waited" -ge "$wait_seconds" ]; }; then
      log "The Stack did not answer /healthz in time (waited $((SECONDS - started)) s). The MaiPai Stack is required; installation cannot continue. Likely causes: a macOS prompt on the Mac's screen asking whether maipai-stack may access files on a removable or network volume (click Allow, then run the installer again), an external model drive that is asleep or unplugged, or nobody logged in at the Mac. Its log is ${stack_data_dir}/logs/stack.error.log."
      return 1
    fi
    sleep 1
  done
  log "MaiPai Stack is running at http://127.0.0.1:${stack_port}"

  # Read the previous address after health succeeds. The local address
  # replaces an empty setting or this installer's previous local address.
  # --only-if-empty-or-prefix (a code review's own finding): a household
  # that has since pointed this setting at a remote or hand-run Stack
  # through the settings UI keeps that choice on the next upgrade,
  # rather than this installer silently overwriting it back to its own
  # local port every time.
  (cd "${install_root}/backend" && "$bun_bin" run scripts/set-setting.ts engines.stack.url "http://127.0.0.1:${stack_port}" --only-if-empty-or-prefix "http://127.0.0.1:") \
    || { log "Could not write engines.stack.url. The MaiPai Stack is required; installation cannot continue."; return 1; }
  stack_service_fp "$stack_user" "$binary" "$stack_data_dir" "$stack_port" "$bun_bin" > "${stack_dir}/.service-fp" 2>/dev/null || true
}

# True when ${stack_dir}/.stack-tag names STACK_TAG and the compiled binary is there. MAIPAI_REBUILD_STACK=1 forces a rebuild.
stack_build_current() {
  local stack_dir="$1" os="$2" arch="$3"
  [ "${MAIPAI_REBUILD_STACK:-}" != "1" ] || return 1
  [ -n "$STACK_TAG" ] && [ "$(read_marker "${stack_dir}/.stack-tag")" = "$STACK_TAG" ] && [ -x "${stack_dir}/$(render_stack_binary_name "$os" "$arch")" ]
}

# DIRECT-FAST-06: the Stack service is left running when nothing about it changed. Its definition is the argv that registers it (data folder,
# port, Bun path, binary) plus the user it runs as; ${stack_dir}/.service-fp holds the hash of the definition that is registered now
# (written after a service install that answered /healthz). The Stack's files live outside the tree the upgrade replaces (/stack is excluded
# from the rsync), so stopping it was only ever needed for a rebuild or a changed service.
stack_service_fp() {
  local user="$1" binary="$2" data_dir="$3" port="$4" bun_bin="$5"
  # KeepAlive policy is part of the registered service definition. Include
  # it so a Stack update that changes the launchd plist cannot be skipped.
  { printf '%s\n' "$user" 'launchd KeepAlive=true'; stack_install_service_argv "$binary" "$data_dir" "$port" "$bun_bin"; } | sha256_stdin
}
# True when the running Stack can stay as it is: same STACK_TAG built here, binary present, service definition unchanged, and it answers.
stack_keepable() {
  local install_root="$1" os="$2" arch="$3" bun_bin="$4" d="$1/stack" user port
  stack_build_current "$d" "$os" "$arch" || return 1
  user=$(read_marker "${d}/.user"); port=$(read_marker "${d}/.port")
  [ -n "$user" ] && valid_port "$port" || return 1
  [ -n "$(read_marker "${d}/.service-fp")" ] \
    && [ "$(read_marker "${d}/.service-fp")" = "$(stack_service_fp "$user" "${d}/$(render_stack_binary_name "$os" "$arch")" "${d}/data" "$port" "$bun_bin")" ] \
    && stack_answers_on "$port"
}

setup_stack() {
  local install_root="$1" bun_bin="$2" os="$3" arch="$4" dry_run="$5"
  local stack_dir="${install_root}/stack" reuse_ok="${6:-}"
  local source_root source_dir
  # DIRECT-FAST-03: the fetch, Commons download and build (about 48 s) are skipped when the Stack already built here came from this
  # same STACK_TAG (the marker is written only after a published build) and its binary is there. The service step still runs.
  if [ "$dry_run" != "yes" ] && [ "$reuse_ok" = "reuse" ] && stack_build_current "$stack_dir" "$os" "$arch" && [ ! -f "${install_root}/.coding.failed" ]; then
    log "The Stack at ${STACK_TAG:0:7} is already built here; skipping the rebuild."
    if [ "${STACK_KEEP:-no}" = "yes" ] && stack_answers_on "$(read_marker "${stack_dir}/.port")"; then
      log "The Stack service is unchanged and answering; leaving it running."
      return 0
    fi
    STACK_PROBLEM="The AI engine was built but would not start. On a Mac this usually means nobody is logged in at the screen: log in there, then press Try again. Its log is ${stack_dir}/data/logs/stack.error.log."
    stack_status running starting
    install_stack_service "$install_root" "$bun_bin" "$os" "$arch" "$dry_run"
    return
  fi
  if [ "$dry_run" = "yes" ]; then
    source_root="/tmp/maipai-stack-install-dry-run"
  else
    source_root=$(mktemp -d)
  fi
  source_dir="${source_root}/stack"
  STACK_PROBLEM="Home could not download the AI engine's source. Check that this computer can reach github.com, then press Try again."
  stack_status running fetching
  fetch_stack_source "$source_dir" "$dry_run" || { log "Could not fetch the Stack's source. The MaiPai Stack is required; installation cannot continue."; [ "$dry_run" = "yes" ] || rm -rf "$source_root"; return 1; }
  fetch_stack_commons "$source_root" "$dry_run" || { log "Could not fetch the Commons packages the Stack needs. The MaiPai Stack is required; installation cannot continue. Read the message above, fix what it names, then run this installer again."; [ "$dry_run" = "yes" ] || rm -rf "$source_root"; return 1; }
  # build-binary.sh deletes its OUT_DIR first, and stack/data (models,
  # settings) lives inside stack/. Build into scratch, then copy only the
  # compiled files across so a rebuild never touches the Stack's data.
  local build_dir="${source_root}/output"
  STACK_PROBLEM="The AI engine could not be built. The install log (${STACK_LOG_HINT:-the Home logs folder}) shows why. Press Try again."
  stack_status running building
  build_stack_binary "$source_dir" "$build_dir" "$bun_bin" "$dry_run" || { log "Could not build the Stack binary. The MaiPai Stack is required; installation cannot continue."; [ "$dry_run" = "yes" ] || rm -rf "$source_root"; return 1; }
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] would copy the built files into ${stack_dir} (the Stack's data/ is not touched)"
    install_stack_coding "$install_root" "$source_dir" "$bun_bin" yes
  else
    rm -f "${stack_dir}/.stack-tag" # a failed or partial publish must not leave a marker that vouches for the old build
    install_stack_coding "$install_root" "$source_dir" "$bun_bin"
    publish_engine_stack_binary "$build_dir" "$stack_dir" "$(render_stack_binary_name "$os" "$arch")" \
      || { log "Could not copy the built Stack files into ${stack_dir}. The MaiPai Stack is required; installation cannot continue."; rm -rf "$source_root"; return 1; }
    rm -rf "$source_root"
    if [ -d "$stack_dir" ]; then printf '%s\n' "$STACK_TAG" > "${stack_dir}/.stack-tag" || true; fi
  fi
  STACK_PROBLEM="The AI engine was built but would not start. On a Mac this usually means nobody is logged in at the screen: log in there, then press Try again. Its log is ${stack_dir}/data/logs/stack.error.log."
  stack_status running starting
  install_stack_service "$install_root" "$bun_bin" "$os" "$arch" "$dry_run"
}

# Dedicated Linux engine computer. Privileged setup is deliberately
# rendered (never executed) by --dry-run; install-service itself runs
# under maipai-stack's systemd --user manager.
setup_engine_computer() {
  local dry_run="$1" os="$2" arch="$3"
  if [ "$dry_run" != "yes" ]; then
    [ "$os" = "linux" ] || die "--engine-computer requires Ubuntu Linux"
    [ "$(. /etc/os-release && echo "$ID")" = ubuntu ] \
      || die "--engine-computer is supported on Ubuntu only"
  fi
  local bun_bin source_dir
  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] Engine computer Stack setup for ${os}/${arch}"
    log "[dry-run] STACK_TAG=${STACK_TAG}"
    log "[dry-run] sudo useradd -r -U -s /usr/sbin/nologin maipai-stack"
    log "[dry-run] If absent, run:"
    log "[dry-run] sudo groupadd --system maipai-stack"
    log "[dry-run] sudo usermod -d /home/maipai-stack maipai-stack"
    log "[dry-run] sudo usermod -g maipai-stack maipai-stack"
    log "[dry-run] sudo passwd --lock maipai-stack"
    log "[dry-run] sudo mkdir -p /data/stack"
    log "[dry-run] sudo chown maipai-stack /data/stack"
    log "[dry-run] sudo chmod 0700 /data/stack"
    log "[dry-run] sudo loginctl enable-linger maipai-stack"
    log "[dry-run] sudo apt-get install openssh-server"
    log "[dry-run] sudo systemctl enable --now ssh"
    log "[dry-run] install Stack at ${ENGINE_STACK_ROOT}"
    log "[dry-run] Stack data directory: ${ENGINE_STACK_DATA}"
    log "[dry-run] Bun installed under ${ENGINE_STACK_ROOT}/.bun"
    log "[dry-run] maipai-engine helper installed"
    log "Ready to pair. On MaiPai Home, open Settings, then Engines."
    return 0
  fi
  if ! id "$ENGINE_STACK_USER" >/dev/null 2>&1; then
    useradd --system --user-group --shell /usr/sbin/nologin \
      "$ENGINE_STACK_USER"
  fi
  getent group "$ENGINE_STACK_USER" >/dev/null 2>&1 \
    || groupadd --system "$ENGINE_STACK_USER"
  usermod --home /home/maipai-stack "$ENGINE_STACK_USER"
  usermod --shell /usr/sbin/nologin "$ENGINE_STACK_USER"
  usermod --gid "$ENGINE_STACK_USER" "$ENGINE_STACK_USER"
  passwd --lock "$ENGINE_STACK_USER" >/dev/null
  install -d -o "$ENGINE_STACK_USER" -g "$ENGINE_STACK_USER" \
    -m 0700 /home/maipai-stack "$ENGINE_STACK_DATA" \
    "$ENGINE_STACK_ROOT"
  if ! command -v sshd >/dev/null 2>&1; then
    read -r -p "Install openssh-server? [y/N] " answer
    case "$answer" in y|Y|yes|YES) apt-get update && apt-get install -y openssh-server ;; *) die "openssh-server is required for pairing" ;; esac
  fi
  systemctl enable --now ssh
  loginctl enable-linger "$ENGINE_STACK_USER"
  local engine_uid
  engine_uid=$(id -u "$ENGINE_STACK_USER")
  local bun_home="${ENGINE_STACK_ROOT}/.bun"
  ensure_bun_system_wide "$bun_home"
  bun_bin="${bun_home}/bin/bun"
  local source_root
  source_root=$(mktemp -d)
  source_dir="${source_root}/stack"
  fetch_stack_source "$source_dir" no || die "Could not fetch Stack source"
  fetch_stack_commons "$source_root" no || die "Could not fetch the Commons packages the Stack needs. Read the message above, fix what it names, then run this installer again"
  local build_dir="${source_root}/output"
  build_stack_binary "$source_dir" "$build_dir" "$bun_bin" no \
    || die "Could not build Stack binary"
  publish_engine_stack_binary "$build_dir" "$ENGINE_STACK_ROOT" \
    "$(render_stack_binary_name "$os" "$arch")" \
    || die "Could not install the compiled Stack files into ${ENGINE_STACK_ROOT}"
  rm -rf "$source_root"
  chown -R "$ENGINE_STACK_USER:$ENGINE_STACK_USER" "$ENGINE_STACK_ROOT"
  local binary="$ENGINE_STACK_ROOT/$(render_stack_binary_name "$os" "$arch")"
  sudo -u "$ENGINE_STACK_USER" env \
    "XDG_RUNTIME_DIR=/run/user/${engine_uid}" \
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${engine_uid}/bus" \
    STACK_DATA_DIR="$ENGINE_STACK_DATA" PORT="$STACK_PORT_BASE" STACK_BUN_BIN="$bun_bin" \
    "$binary" install-service
  local helper_dir="$PWD" helper_tmp=""
  if [ ! -f "${helper_dir}/scripts/engine-computer/maipai-engine" ]; then
    helper_tmp=$(mktemp -d)
    local home_tag
    home_tag=$(latest_tag)
    fetch_release_source "$home_tag" "$helper_tmp"
    helper_dir="$helper_tmp"
  fi
  install -D -m 0755 "${helper_dir}/scripts/engine-computer/maipai-engine" \
    /usr/local/bin/maipai-engine
  install -D -m 0644 "${helper_dir}/scripts/engine-computer/pair-response.py" \
    /usr/local/lib/maipai-engine/pair-response.py
  [ -z "$helper_tmp" ] || rm -rf "$helper_tmp"
  log "Ready to pair. On MaiPai Home, open Settings, then Engines."
}

# ---------------------------------------------------------------------
# The Stack step the setup wizard asks for (install.sh --stack-only).
# Home's installer no longer builds the Stack: it brings Home up, and when
# the person says this computer also runs the AI, Home starts this step
# (backend/src/lib/stackInstall.ts) and shows the progress this writes. It
# reuses setup_stack and every function above it; nothing is copied.
# ---------------------------------------------------------------------

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr '\n\t' '  '
}

# One small JSON file, replaced whole each time, that the Home backend reads.
# state: running | failed | ready. stage: preflight | fetching | building |
# starting (or null). problem: plain words with the next step (or null).
stack_status() {
  local state="$1" stage="${2:-}" problem="${3:-}" file="${STACK_STATUS_FILE:-}" stage_json="null" problem_json="null"
  [ -n "$file" ] || return 0
  [ -z "$stage" ] || stage_json="\"$(json_escape "$stage")\""
  [ -z "$problem" ] || problem_json="\"$(json_escape "$problem")\""
  mkdir -p "$(dirname "$file")" 2>/dev/null || return 0
  printf '{"state":"%s","stage":%s,"problem":%s,"pid":%s,"updatedAt":"%s"}\n' \
    "$state" "$stage_json" "$problem_json" "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${file}.tmp" \
    && mv "${file}.tmp" "$file"
}

STACK_STAGE=""
STACK_PROBLEM=""
STACK_DONE="no"

on_stack_exit() {
  local code=$?
  trap - EXIT
  [ "$STACK_DONE" = "yes" ] && return 0
  [ "$code" -ne 0 ] || code=1
  stack_status failed "" "${STACK_PROBLEM:-The AI engine install stopped part way. Its log is ${STACK_LOG_HINT:-in the Home logs folder}. Press Try again; it picks up where it stopped.}"
  return "$code"
}

stack_main() {
  local dry_run="$1" os arch install_root bun_bin
  os=$(detect_os)
  arch=$(detect_arch)
  [ "$os" = "linux" ] && install_root="$INSTALL_ROOT_LINUX" || install_root="$INSTALL_ROOT_DARWIN"
  bun_bin="${install_root}/.bun/bin/bun"
  # The wizard's Linux sudo rule gives a clean environment, so the port Home
  # was installed with comes from its own record.
  local recorded_port
  recorded_port=$(read_marker "${install_root}/.stack-port-base")
  if [ -z "${MAIPAI_STACK_PORT:-}" ] && valid_port "$recorded_port"; then STACK_PORT_BASE="$recorded_port"; fi

  if [ "$dry_run" = "yes" ]; then
    log "[dry-run] MaiPai Stack install plan for ${os}/${arch} at ${install_root}"
    log "[dry-run] checks before any change: required tools, a logged-in desktop session (macOS), free disk for the AI engine program (sized by the disk plan table, shared/diskPlan.json)"
    log "[dry-run] Stack port ${STACK_PORT_BASE} (or the next free one)"
    log "[dry-run] STACK_TAG=${STACK_TAG}"
    setup_stack "$install_root" "$bun_bin" "$os" "$arch" "yes"
    return 0
  fi

  require_root
  STACK_STATUS_FILE="${STACK_STATUS_FILE:-${install_root}/data/stack-install.json}"
  STACK_LOG_HINT="${install_root}/data/logs/stack-install.log"
  [ -d "${install_root}/backend" ] || die "Home is not installed at ${install_root}. Run the installer first."
  trap on_stack_exit EXIT
  stack_status running preflight

  STACK_PROBLEM="This computer is missing a tool the AI engine needs. The install log (${STACK_LOG_HINT}) names it. Install it, then press Try again."
  check_required_tools "$os"
  STACK_PROBLEM=""
  CONSOLE_FIX_HINT="press Try again in the setup wizard, or run: sudo bash ${install_root}/scripts/install.sh --stack-only"
  if ! check_console_session "$os"; then STACK_PROBLEM="$CONSOLE_PROBLEM"; return 1; fi
  local engine_plan_file
  engine_plan_file=$(disk_plan_file_for "$install_root" "$STACK_TAG")
  if [ -n "$engine_plan_file" ]; then
    if ! check_plan_disk "$engine_plan_file" "$(disk_check_level "" "$install_root")" home "$os" "$install_root"; then STACK_PROBLEM="$DISK_PROBLEM"; return 1; fi
  else
    log "Could not read the disk sizes for this release; continuing. The setup wizard checks the disk again before it downloads."
  fi

  # Bun is part of Home's own install; this only fills a gap.
  [ -x "$bun_bin" ] || { STACK_PROBLEM="Home's Bun runtime is missing at ${bun_bin}. Run the installer again, then press Try again."; return 1; }
  # setup_stack sets the stage and the plain-words problem for each part.
  setup_stack "$install_root" "$bun_bin" "$os" "$arch" "no" || return 1
  STACK_DONE="yes"
  stack_status ready
  log "The MaiPai Stack is running. Home will find it at http://127.0.0.1:$(read_marker "${install_root}/stack/.port")"
  print_reboot_note "$os"
}

# What the failure trap needs to know: how far the install got.
# ""         nothing on disk was changed yet
# "stopped"  the old Home and Stack were stopped, the old files are intact
# "replaced" the new files are in place, services not yet confirmed
# "done"     finished
INSTALL_STAGE=""
INSTALL_ROOT_FOR_TRAP=""
INSTALL_OS_FOR_TRAP=""

# MAIPAI-CLI-01: the `maipai start|stop|restart|status` command. Best effort: a failure here never fails the install.
install_maipai_command() {
  local root="$1" dest="${MAIPAI_COMMAND_DEST:-/usr/local/bin/maipai}"
  if [ -f "${root}/scripts/maipai" ] && mkdir -p "$(dirname "$dest")" 2>/dev/null && install -m 0755 "${root}/scripts/maipai" "$dest" 2>/dev/null; then
    MAIPAI_COMMAND_INSTALLED="yes"
  else
    MAIPAI_COMMAND_INSTALLED="no"
    log "Could not install the maipai command (stop and start still work through the service manager). Run the installer again to retry."
  fi
}

# HOST-LAUNCH-03: while the hub restarts the chat row shows "Chat is unavailable while the system upgrades." The installer writes the flag
# the hub reads (backend/src/lib/maintenanceFlag.ts, same path rule: MAIPAI_MAINTENANCE_FLAG, else $MAIPAI_DATA_DIR/local-app, else the
# install's own data/local-app) just before the hub starts, and clears it once Home and the Stack answer or the install fails. The flag
# carries its own end time (MAIPAI_MAINTENANCE_TTL seconds, 20 minutes), so a dead installer cannot leave chat off. Never fatal.
maintenance_flag_path() { printf '%s' "${MAIPAI_MAINTENANCE_FLAG:-${MAIPAI_DATA_DIR:-${1}/data}/local-app/maintenance.json}"; }
maintenance_flag_set() {
  local f; f="$(maintenance_flag_path "$1")"
  mkdir -p "$(dirname "$f")" 2>/dev/null || return 0
  printf '{"until":%s,"reason":"install"}\n' "$(( $(date +%s) + ${MAIPAI_MAINTENANCE_TTL:-1200} ))" > "${f}.tmp.$$" 2>/dev/null && mv -f "${f}.tmp.$$" "$f" 2>/dev/null || rm -f "${f}.tmp.$$" 2>/dev/null || true
  return 0
}
maintenance_flag_clear() { rm -f "$(maintenance_flag_path "$1")" 2>/dev/null || true; return 0; }

# Install progress page (scripts/lib/install-progress/): once the port is chosen, a placeholder holds it and shows the step to anyone who
# opens Home while it is down; it is released right before the real service starts, and the open page reloads itself when Home answers.
# The helper comes from the tree this run just installed, so the first run on an older install has none and shows no page. Never fatal.
INSTALL_PROGRESS_ON="no"
home_progress_begin() {
  local root="$1" port="$2" bun="$3" lib="$1/scripts/lib/install-progress/progress.sh"
  [ "${MAIPAI_INSTALL_PROGRESS:-yes}" = "yes" ] && [ -f "$lib" ] || return 0
  # shellcheck disable=SC1090
  . "$lib" 2>/dev/null || return 0
  PROGRESS_BUN="$bun"
  progress_init "${root}/.install-progress" "MaiPai Home" "stop:Stopping_Home" "fetch:Fetching_the_new_version" "build:Building_the_app" "stack:Building_the_AI_engine" "start:Starting_Home" "check:Checking_that_it_answers" || return 0
  INSTALL_PROGRESS_ON="yes"
  progress_step fetch 12 25 20 "Fetching and installing the new version."
  progress_hold "$port" 0.0.0.0
  return 0
}
# hp <step id> <percent> <next percent> <expected seconds> "<message>"
hp() { [ "$INSTALL_PROGRESS_ON" = "yes" ] && progress_step "$@"; return 0; }
hp_release() { [ "$INSTALL_PROGRESS_ON" = "yes" ] && progress_release; return 0; }

restart_home_service() {
  local os="$1"
  if [ "$os" = "linux" ]; then
    systemctl start maipai-home.service 2>/dev/null || true
  elif [ -f /Library/LaunchDaemons/com.maipai.home.plist ]; then
    launchctl bootstrap system /Library/LaunchDaemons/com.maipai.home.plist 2>/dev/null || true
  fi
}

on_install_exit() {
  local code=$? root="$INSTALL_ROOT_FOR_TRAP" os="$INSTALL_OS_FOR_TRAP"
  trap - EXIT
  install_lock_release "$root"
  [ "$code" -ne 0 ] || return 0
  # No placeholder outlives the installer, on any path: one left holding a port moved Home on the next run.
  if [ "$INSTALL_PROGRESS_ON" = "yes" ]; then progress_fail "Run the installer again; it picks up where it stopped."; hp_release; fi
  stop_stale_progress_servers "$root"
  maintenance_flag_clear "$root"
  case "$INSTALL_STAGE" in
    "")
      log "The install stopped before changing anything on this computer. Read the error above, fix it, then run the installer again."
      ;;
    stopped)
      restart_home_service "$os"
      log "The upgrade stopped before any file was replaced. Home was started again on the version it had before. Your data was not touched. Read the error above, fix it, then run the installer again."
      ;;
    replaced)
      log "The install stopped part way. Your data is safe: it is in ${root}/data, and a copy from before the upgrade is in ${root}/upgrade-backups."
      log "To finish, fix what the error above names and run the same installer command again; it resumes where it stopped."
      if [ -f "${root}/.previous-tag" ]; then
        log "To go back to the previous version ($(read_marker "${root}/.previous-tag")) instead, run: sudo bash ${root}/scripts/install.sh --rollback"
      fi
      log "Logs: ${root}/data/logs/launchd.err.log"
      ;;
  esac
}

main() {
  # A script that replaces its own folder must not run from it: rsync below rewrites scripts/install.sh while bash is
  # still reading it (a go-back runs the installed copy). Run from a temporary copy instead.
  if [ -n "${MAIPAI_INSTALL_SELF_COPY:-}" ] && [ "$MAIPAI_INSTALL_SELF_COPY" = "$0" ]; then
    trap 'rm -f "$MAIPAI_INSTALL_SELF_COPY"' EXIT
  elif [ -z "${MAIPAI_INSTALL_SELF_COPY:-}" ] && [ -f "$0" ] && [ "$#" -gt 0 ]; then
    case " $* " in *" --rollback "*|*" --commit "*|*" --repair "*)
      local self_copy
      if self_copy=$(mktemp "${TMPDIR:-/tmp}/maipai-install.XXXXXX") && cp "$0" "$self_copy"; then
        MAIPAI_INSTALL_SELF_COPY="$self_copy" exec bash "$self_copy" "$@"
      fi ;;
    esac
  fi
  local original_args=("$@")
  local dry_run="no"
  local engine_computer="no"
  local stack_only="no"
  local plan_flag="" plan_flag_seen="no"
  local plan_flag_count=0
  local version_flag="" commit_flag="" rollback="no" rollback_to="" skip_snapshot="no" direct_install="no" repair="no"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dry-run) dry_run="yes" ;;
      --engine-computer) engine_computer="yes" ;;
      --stack-only) stack_only="yes" ;;
      --rollback) rollback="yes" ;;
      --repair) repair="yes" ;;
      --skip-data-snapshot) skip_snapshot="yes" ;;
      --to)
        [ "$#" -ge 2 ] || die "--to needs the release tag to go back to, such as v0.1.0 or sha-1234567."
        rollback_to="$2"; shift ;;
      --version)
        [ "$#" -ge 2 ] || die "--version needs a release tag such as v0.1.0. Run bash scripts/install.sh --help for the next step."
        version_flag="$2"; shift ;;
      --commit)
        [ "$#" -ge 2 ] || die "--commit needs a 7 to 40 character commit SHA."
        commit_flag="$2"; shift ;;
      --plan)
        [ "$#" -ge 2 ] || die "--plan needs a value: recommended, moderate, or minimal. Run bash scripts/install.sh --help for the next step."
        plan_flag="$2"; plan_flag_seen="yes"; plan_flag_count=$((plan_flag_count + 1)); shift ;;
      --help|-h)
        log "Usage: install.sh [--dry-run] [--engine-computer] [--stack-only] [--plan recommended|moderate|minimal] [--version vX.Y.Z] [--commit <sha>] [--rollback]"
        log "With no option this brings up MaiPai Home only. The setup wizard then installs the AI engine (the MaiPai Stack) if this computer should run it."
        log "--stack-only installs just the AI engine on a computer that already runs Home. The setup wizard runs it for you; run it by hand only if the wizard says to."
        log "You can also set MAIPAI_PLAN to recommended, moderate, or minimal. The setup wizard still runs its checks before downloads."
        log "Free disk: the installer checks the plan against the disks that will hold Home, its data and the AI (the installed size, 20 percent more, and the space an install uses while it runs). A smaller plan needs less: --plan moderate or --plan minimal. The setup wizard shows each part with its size."
        log "--version installs a specific release instead of the latest. --rollback goes back to the previous release and the data copy taken before the last upgrade."
        log "--skip-data-snapshot skips the data copy before an upgrade (direct mode only; ship.sh asks for it through a one-shot file)."
        log "--commit installs a landed commit from main and records its sha-<first 7> label."
        log "MAIPAI_PORT (default 3000) and MAIPAI_STACK_PORT (default 8770) change the ports."
        exit 0 ;;
      --*) die "Unknown option: $1. Run bash scripts/install.sh --help for allowed options." ;;
      *) die "Unexpected argument: $1. Run bash scripts/install.sh --help for allowed options." ;;
    esac
    shift
  done

  valid_port "$APP_PORT" || die "MAIPAI_PORT is '${APP_PORT}', which is not a port number. Set it to a number from 1 to 65535, or unset it to use ${DEFAULT_APP_PORT}."
  valid_port "$STACK_PORT_BASE" || die "MAIPAI_STACK_PORT is '${STACK_PORT_BASE}', which is not a port number. Set it to a number from 1 to 65535, or unset it to use 8770."
  if [ -n "$version_flag" ]; then
    valid_release_tag "$version_flag" || die "Invalid version '${version_flag}'. Use a release tag such as v0.1.0."
    [ "$rollback" = "no" ] || die "--version and --rollback cannot be used together. --rollback picks the previous release by itself."
  fi
  if [ -n "$commit_flag" ]; then
    printf '%s' "$commit_flag" | grep -Eq '^[0-9a-f]{7,40}$' || die "Invalid commit SHA '${commit_flag}'. Use 7 to 40 lowercase hexadecimal characters."
    [ -z "$version_flag" ] && [ "$rollback" = "no" ] || die "--commit cannot be combined with --version or --rollback."
  fi
  [ -z "$commit_flag" ] || [ -z "$version_flag" ] || die "--commit and --version cannot be used together."

  local requested_plan=""
  if [ "$plan_flag_seen" = "yes" ]; then
    valid_plan "$plan_flag" || die "Invalid plan '$plan_flag'. Allowed values are recommended, moderate, and minimal. Choose one and run the installer again."
    requested_plan="$plan_flag"
    [ "$plan_flag_count" -le 1 ] || log "--plan was given more than once; using the last value, ${plan_flag}."
    if [ -n "${MAIPAI_PLAN:-}" ] && [ "$MAIPAI_PLAN" != "$plan_flag" ]; then
      log "Both --plan and MAIPAI_PLAN were set; using --plan ${plan_flag}."
    fi
  elif [ -n "${MAIPAI_PLAN:-}" ]; then
    valid_plan "$MAIPAI_PLAN" || die "Invalid MAIPAI_PLAN '$MAIPAI_PLAN'. Allowed values are recommended, moderate, and minimal. Set it to one of those values and run the installer again."
    requested_plan="$MAIPAI_PLAN"
  fi

  local os
  os=$(detect_os)
  local arch
  arch=$(detect_arch)

  if [ "$stack_only" = "yes" ]; then
    [ "$engine_computer" = "no" ] && [ "$rollback" = "no" ] && [ -z "$version_flag" ] && [ -z "$commit_flag" ] \
      || die "--stack-only cannot be combined with --engine-computer, --rollback or --version."
    stack_main "$dry_run"
    exit $?
  fi

  if [ "$engine_computer" = "yes" ]; then
    [ "$dry_run" = "yes" ] || require_root
    setup_engine_computer "$dry_run" "$os" "$arch"
    exit 0
  fi

  if [ "$dry_run" = "yes" ]; then
    if [ -n "$commit_flag" ]; then
      local commit_root
      [ "$(uname -s)" = "Linux" ] && commit_root="$INSTALL_ROOT_LINUX" || commit_root="$INSTALL_ROOT_DARWIN"
      log "[dry-run] would install commit ${commit_flag} of main as sha-${commit_flag:0:7} from mirror $(source_mirror_path "$commit_root")"
      exit 0
    fi
    # A focused dry run of Home's own bring-up. The AI engine is not part
    # of it: the setup wizard asks for it, and `--stack-only --dry-run`
    # shows that plan.
    local install_root
    [ "$os" = "linux" ] && install_root="$INSTALL_ROOT_LINUX" || install_root="$INSTALL_ROOT_DARWIN"
    log "[dry-run] MaiPai Home install plan for ${os}/${arch} at ${install_root}"
    log "[dry-run] checks before any change: required tools, free disk for the plan (sized by the disk plan table, shared/diskPlan.json: Home, the AI engine, its models, plus 20 percent and install space)"
    local dry_plan_file
    dry_plan_file=$(fetch_disk_plan main)
    if [ -n "$dry_plan_file" ]; then
      check_plan_disk "$dry_plan_file" "$(disk_check_level "$requested_plan" "$install_root")" full "$os" "$install_root" || log "[dry-run] a real run would stop here: ${DISK_PROBLEM}"
    fi
    log "[dry-run] Home port ${APP_PORT} (or the next free one)"
    ensure_deno "$install_root" "$os" "$arch" yes
    ensure_bot_host "$install_root" "$os" "$arch" yes
    record_setup_plan "${install_root}/data" "$requested_plan" yes
    log "[dry-run] the MaiPai Stack (the AI engine) is not installed now: the setup wizard installs it if you choose to run the AI on this computer"
    log "[dry-run] would wait for Home at http://127.0.0.1:${APP_PORT}/ and print the address to open"
    open_setup_page "$os" "http://localhost:${APP_PORT}" yes "$(read_marker "${install_root}/.installed-tag")"
    exit 0
  fi

  require_root
  if [ "$repair" = "yes" ]; then
    run_repair "$os"
    exit $?
  fi
  check_required_tools "$os"

  local install_root
  [ "$os" = "linux" ] && install_root="$INSTALL_ROOT_LINUX" || install_root="$INSTALL_ROOT_DARWIN"
  SOURCE_INSTALL_ROOT="$install_root"
  # Held for the whole run: the keeper stands down, and a second installer waits. 75 means nothing was changed.
  if ! install_lock_take "$install_root" "${MAIPAI_LOCK_WAIT:-900}"; then
    printf 'error: another install or repair is running. Wait for it to finish, then run the installer again.\n' >&2
    exit 75
  fi
  local bun_home="${install_root}/.bun"

  local installed_tag previous_tag
  installed_tag=$(read_marker "${install_root}/.installed-tag")
  previous_tag=$(read_marker "${install_root}/.previous-tag")

  local tag
  if [ "$rollback" = "yes" ]; then
    if [ -n "$rollback_to" ]; then previous_tag="$rollback_to"; fi
    [ -n "$previous_tag" ] || die "there is no earlier version to go back to: ${install_root}/.previous-tag does not exist. Rollback only works after an upgrade made by this installer."
    tag="$previous_tag"
  elif [ -n "$version_flag" ]; then
    tag="$version_flag"
  elif [ -n "$commit_flag" ]; then
    ensure_source_mirror "$commit_flag" "$install_root"
    local resolved_commit
    resolved_commit=$(git -C "$(source_mirror_path "$install_root")" rev-parse --verify "${commit_flag}^{commit}") \
      || die "commit ${commit_flag} is ambiguous in the source mirror. Use a full SHA and retry."
    tag="sha-${resolved_commit:0:7}"
    commit_flag="$resolved_commit"
  else
    tag=$(latest_tag)
  fi

  # "upgrade": a finished install is here. "resume": a folder is here but
  # an earlier run never finished. "fresh": nothing yet. record_setup_plan
  # creates data/ before this point, so the folder alone proves nothing.
  local kind="fresh"
  if [ -n "$installed_tag" ]; then kind="upgrade"
  elif [ -d "${install_root}/backend" ]; then kind="resume"
  fi

  stop_stale_progress_servers "$install_root"
  ROLLBACK_CROSSES="no"
  if [ "$rollback" = "yes" ]; then rollback_guard "$install_root" "$tag"; fi

  # An earlier install that already has a Stack rebuilds it in this run (an
  # upgrade, a rollback or a resume), so it needs the desktop session and the
  # room for the build. A fresh install has neither: Home only.
  local has_stack="no" stack_skipped="no"
  if [ -f "${install_root}/stack/.user" ]; then
    has_stack="yes"
    if ! check_console_session "$os"; then
      # A repair must not wait for a login: Home starts without one. The AI engine is left as it is.
      [ "${MAIPAI_REPAIR:-}" = "1" ] || exit 1
      has_stack="no" stack_skipped="yes"
      log "Repair: nobody is logged in, so only Home is repaired and the AI engine is left as it is."
    fi
  fi
  # Free disk, sized by the disk plan table (INSTALL-DISK-01): a fresh install
  # for the whole plan (Home, the AI engine, its models, plus 20 percent and
  # the space an install needs while it runs); an upgrade, a resume or a
  # rollback for Home and the AI engine program only.
  local disk_scope="home" plan_file
  [ "$kind" = "fresh" ] && disk_scope="full"
  plan_file=$(disk_plan_file_for "$install_root" "$tag")
  if [ -n "$plan_file" ]; then
    check_plan_disk "$plan_file" "$(disk_check_level "$requested_plan" "$install_root")" "$disk_scope" "$os" "$install_root" || exit 1
  else
    log "Could not read the disk sizes for ${tag}; continuing. The setup wizard checks the disk again before it downloads."
  fi

  record_setup_plan "${install_root}/data" "$requested_plan" no

  INSTALL_ROOT_FOR_TRAP="$install_root"
  INSTALL_OS_FOR_TRAP="$os"
  trap on_install_exit EXIT
  trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM

  local had_existing_stack="no"
  local previous_port="" kept_port=""
  # DIRECT-FAST-03/04: one decision for everything direct mode skips (the data copy, kept dependencies). The one-shot request from
  # ship.sh is read exactly once, here. Only an upgrade can be direct; gated and unset modes never write the request.
  if [ "$kind" = "upgrade" ] && [ "$rollback" = "no" ]; then
    if [ "$skip_snapshot" = "yes" ] || { [ -n "$commit_flag" ] && direct_install_requested "$commit_flag"; }; then direct_install="yes"; fi
    # The request file is read once; when the installer re-runs itself as the commit's own copy (reexec_with_source_installer) the
    # decision travels in the environment, and only that re-run (MAIPAI_INSTALL_SOURCE_REEXEC, set by the installer itself) honors it.
    if [ -n "${MAIPAI_INSTALL_SOURCE_REEXEC:-}" ] && [ "${MAIPAI_INSTALL_DIRECT:-}" = "yes" ]; then direct_install="yes"; fi
    if [ "$direct_install" = "yes" ]; then export MAIPAI_INSTALL_DIRECT=yes; fi
  fi
  if [ "$kind" != "fresh" ]; then
    previous_port=$(previous_home_port "$os")
    if [ "$rollback" = "yes" ]; then
      log "Going back from ${installed_tag:-the current version} to ${tag}."
    elif [ "$kind" = "upgrade" ]; then
      if [[ "$tag" == sha-* ]]; then log "Existing install ${installed_tag} found at ${install_root} - upgrading to commit ${tag#sha-} of main."; else log "Existing install ${installed_tag} found at ${install_root} - upgrading to ${tag}."; fi
    else
      log "An earlier install at ${install_root} did not finish - continuing with ${tag}."
    fi
    if [ "$os" = "linux" ]; then systemctl stop maipai-home.service 2>/dev/null || true
    else launchctl bootout system /Library/LaunchDaemons/com.maipai.home.plist 2>/dev/null || true
    fi
    INSTALL_STAGE="stopped"
    # SHIP-FIX-3: an address people use never changes on its own. Checked while the old Home can still be started again.
    kept_port=$(upgrade_port "$install_root" "$previous_port")
    if [ -n "$previous_port" ] && [ -n "$kept_port" ] && [ "$kept_port" != "$previous_port" ] && [ -z "${MAIPAI_PORT:-}" ]; then
      log "Home was on port ${previous_port}, left there by an install that failed. It goes back to port ${kept_port}."
    fi
    if [ -n "$kept_port" ] && ! wait_for_port_free "$kept_port"; then die "$(port_taken_message "$kept_port")"; fi
    # The Stack's own service stops too, for the same reason Home's
    # does: its binary lives inside the tree the rsync below replaces.
    # had_existing_stack, set here, is read again after setup_stack
    # below runs: if the rebuild fails, engines.stack.url still points
    # at the process just stopped, and needs clearing rather than being
    # left to point at something no longer running.
    if [ -f "${install_root}/stack/.user" ] && [ "$stack_skipped" = "no" ]; then
      had_existing_stack="yes"
      local existing_stack_user
      existing_stack_user=$(cat "${install_root}/stack/.user")
      local existing_binary="${install_root}/stack/$(render_stack_binary_name "$os" "$arch")"
      # DIRECT-FAST-06: a direct upgrade leaves an unchanged, answering Stack running (no chat dropped, no 51 s service restart).
      STACK_KEEP="no"
      if [ "$direct_install" = "yes" ] && [ "${MAIPAI_REBUILD_STACK:-}" != "1" ] && stack_keepable "$install_root" "$os" "$arch" "${bun_home}/bin/bun"; then
        STACK_KEEP="yes"
        log "The Stack is unchanged (same build, same service) and answering; it stays running through this upgrade."
      fi
      if [ "$STACK_KEEP" != "yes" ] && [ -n "$existing_stack_user" ] && [ -x "$existing_binary" ]; then
        run_as_console_user "$os" "$existing_stack_user" "$existing_binary" stop 2>/dev/null || true
      fi
    fi
    # The data copy is taken with everything stopped, so the database is
    # not mid-write. A rollback keeps the newer data aside instead.
    phase "stopped; data copy next"
    if [ "$kind" = "upgrade" ] && [ "$rollback" = "no" ]; then
      local copy_needed="yes" migrates=0
      if [ "$direct_install" = "yes" ]; then
        schema_differs "$install_root" "$tag" upgrade || migrates=$?
        if [ "$migrates" -eq 1 ]; then copy_needed="no"
        else log "Direct mode, but this upgrade changes the database (or that could not be checked), so the data is copied first."
        fi
      fi
      if [ "${MAIPAI_REPAIR:-}" = "1" ]; then
        log "Repair: the data was already copied and checked."
      elif [ "$copy_needed" = "no" ]; then
        log "Direct mode: the data copy before this upgrade is skipped (data is disposable in direct mode)."
        printf '%s\n' "$installed_tag" > "${install_root}/.snapshot-skipped"
      else
        rm -f "${install_root}/.snapshot-skipped"
        snapshot_data "$install_root" "$installed_tag" \
          || die "could not save a copy of your data before upgrading (is the disk full?). Nothing was changed. Free up space, then run the installer again."
      fi
      record_previous_tag "$install_root" "$installed_tag" "$tag"
    fi
    phase "data copy done; fetching the source"
    # Cleared for every new upgrade; written again just before the service starts (when the migrations can first run).
    if [ "$rollback" = "no" ]; then rm -f "${install_root}/.migrations-started"; fi
    rm -rf "${install_root}.new"
    fetch_release_source "$tag" "${install_root}.new" \
      || die "could not download ${REPO}@${tag}. Check that this computer can reach github.com, then run the installer again. Nothing was changed."
    if [ -n "$commit_flag" ]; then
      reexec_with_source_installer "${install_root}.new" "${original_args[@]}"
    fi
    check_home_pins "${install_root}.new" "${tag}" \
      || die "the source for ${tag} cannot be installed by this installer. Nothing was changed."
    # From here a failure can leave files half replaced, so the exit handler must not say none were.
    INSTALL_STAGE="replaced"
    # The keeper reads this after an update from the Updates page: from here a failure has to be rolled back.
    : > "${install_root}/.upgrade-replaced"
    # rsync --delete so a file the new release removed also disappears
    # here (a plain cp -a only ever adds/overwrites) - but data/,
    # backups/, received-backups/ (lib/paths.ts's own layout, all three
    # direct children of the install root, siblings of backend/), and
    # stack/data/ (the Stack's own equivalent, a child of stack/) are
    # real runtime state, never part of a release tarball, and must
    # never be deleted just because they're absent from `.new`. The same
    # goes for the Bun runtime, the upgrade copies and the version markers.
    rsync -a --delete \
      --exclude=/data --exclude=/data.rolled-back-* --exclude=/backups --exclude=/received-backups \
      --exclude=/stack --exclude=/.bun --exclude=/.deno --exclude=/.coding --exclude=/.coding.failed --exclude=/.bot-host --exclude=/upgrade-backups \
      --exclude=/node_modules --exclude=/backend/node_modules --exclude=/frontend/node_modules --exclude=/.deps-hash \
      --exclude=/.installed-tag --exclude=/.previous-tag --exclude=/.migrations-started --exclude=/.stack-port-base --exclude=/.port-chosen --exclude=/.install-user \
      --exclude=/.install.lock --exclude=/.upgrade-replaced --exclude=/known-good.jsonl --exclude=/.keeper \
      "${install_root}.new/" "${install_root}/"
    rm -rf "${install_root}.new"
    INSTALL_STAGE="replaced"
    phase "source replaced"
    if [ "$rollback" = "yes" ]; then
      rollback_restore_data "$install_root" "$tag" || die "could not restore the data copy from ${tag}. Your current data is still in ${install_root}/data. Run the installer with --rollback again, or restore a copy by hand from ${install_root}/upgrade-backups."
    fi
  else
    fetch_release_source "$tag" "$install_root" \
      || die "could not download ${REPO}@${tag}. Check that this computer can reach github.com, then run the installer again. Nothing was installed."
    INSTALL_STAGE="replaced"
  fi

  # Chosen only now, after an existing Home has been stopped above: probed
  # while the old service still held its port, an upgrade moved Home to the
  # next free port (3001) every time, and the address in the final line and
  # every bookmark changed with it. An upgrade keeps the port the last
  # install used unless MAIPAI_PORT says otherwise.
  local want_port="$APP_PORT"
  if [ -n "$kept_port" ]; then want_port="$kept_port"; fi
  local port
  port=$(find_free_port "$want_port")
  if [ "$port" != "$want_port" ] && [ -n "${MAIPAI_PORT:-$kept_port}" ]; then die "$(port_taken_message "$want_port")"; fi
  if [ "$port" != "$want_port" ]; then
    log "Port ${want_port} is already in use - using ${port} instead."
  fi
  if [ "$kind" != "fresh" ]; then home_progress_begin "$install_root" "$port" "${install_root}/.bun/bin/bun"; fi

  ensure_bun_system_wide "$bun_home"
  ensure_deno "$install_root" "$os" "$arch"
  ensure_bot_host "$install_root" "$os" "$arch"
  local bun_bin="${bun_home}/bin/bun"
  local deps_now reuse_deps="no"
  deps_now=$(deps_hash "$install_root" "$bun_bin" "$os" "$arch")
  if [ "$direct_install" = "yes" ] && deps_reusable "$install_root" "$bun_bin" "$os" "$arch"; then reuse_deps="yes"; fi
  INSTALL_DEPS_REUSE="$reuse_deps" INSTALL_QUARANTINE_LIGHT="$direct_install" clear_quarantine_and_sign "$os" "$install_root" "$bun_bin"
  phase "tools ready; building the app"
  hp build 25 55 45 "Building the app."
  build_app "$install_root" "$bun_bin" "$reuse_deps" "$deps_now" "$direct_install"
  phase "app built; preflight"
  hp_release   # the preflight looks at the port, so the placeholder steps aside for it
  local preflight_mode=""
  if [ -n "$installed_tag" ] || [ "$rollback" = "yes" ]; then preflight_mode="installed"; fi
  run_install_preflight "$bun_bin" "${install_root}/backend" "$port" "$preflight_mode"
  if [ "$INSTALL_PROGRESS_ON" = "yes" ]; then progress_hold "$port" 0.0.0.0; fi
  phase "preflight done"

  # Records for the wizard's Stack step, which runs later with a clean
  # environment: the Stack port base and, on Linux, the person to run the
  # Stack as.
  # A repair passes the port only to keep it; nobody chose it.
  [ -z "${MAIPAI_PORT:-}" ] || [ "${MAIPAI_REPAIR:-}" = "1" ] || printf '%s\n' "$MAIPAI_PORT" > "${install_root}/.port-chosen"
  printf '%s\n' "$STACK_PORT_BASE" > "${install_root}/.stack-port-base"
  if [ "$os" = "linux" ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ] && [ "$SUDO_USER" != "$SERVICE_USER" ]; then
    printf '%s\n' "$SUDO_USER" > "${install_root}/.install-user"
  fi

  # A Stack that was already here is rebuilt before Home starts, as it always
  # was: its binary lives in the tree this run replaced. A fresh install has
  # none; the setup wizard installs it when the person says this computer
  # runs the AI.
  local stack_port
  if [ "$has_stack" = "yes" ]; then
    phase "Stack step"
    hp stack 55 85 100 "Building the AI engine. This is the longest step."
    if ! setup_stack "$install_root" "$bun_bin" "$os" "$arch" "no" "reuse"; then
      log "The MaiPai Stack could not be rebuilt. Home's service was not started."
      exit 1
    fi
    stack_port=$(read_marker "${install_root}/stack/.port")
  elif [ "$stack_skipped" = "yes" ]; then
    stack_port=$(read_marker "${install_root}/stack/.port")
  else
    stack_port="$STACK_PORT_BASE"
  fi
  valid_port "$stack_port" || stack_port="$STACK_PORT_BASE"

  # From here the hub can start and run its migrations: a rollback must now bring the data copy back (SHIP-ROLLBACK-02).
  phase "Stack ready; starting Home"
  hp start 88 98 30 "Starting Home. This page reloads by itself when it is ready."
  hp_release   # Home takes the port back; the open page keeps polling and reloads when Home answers
  maintenance_flag_set "$install_root"
  mark_migrations_started "$install_root"
  if [ "$os" = "linux" ]; then
    ensure_service_user_linux
    install_stack_step_unit "$install_root"
    install_systemd_unit "$install_root" "$bun_bin" "$port" "$stack_port"
  else
    install_launchd_daemon "$install_root" "$bun_bin" "$port" "$stack_port"
    install_log_rotation "$os" "$install_root"
  fi

  if ! wait_for_url "http://127.0.0.1:${port}/" "MaiPai Home" 120; then
    log "Home did not come up. Its log: ${install_root}/data/logs/launchd.err.log"
    log "Fix what the log names, then run the installer again; it resumes safely."
    exit 1
  fi
  if [ "$has_stack" = "yes" ]; then
    wait_for_url "http://127.0.0.1:${stack_port}/healthz" "The MaiPai Stack" 20 \
      || log "The Stack is not answering yet. Home will keep retrying; its log: ${install_root}/stack/data/logs/stack.error.log"
  fi

  maintenance_flag_clear "$install_root"
  phase "Home answers"
  install_app_helper "$os" "$install_root"

  install_maipai_command "$install_root"

  # Markers last, so an install that died earlier is still seen as
  # unfinished by the next run.
  if [ "$rollback" = "yes" ]; then
    printf '%s\n' "$tag" > "${install_root}/.installed-tag"
    if [ -n "$installed_tag" ] && [ "$installed_tag" != "$tag" ]; then printf '%s\n' "$installed_tag" > "${install_root}/.previous-tag"; fi
  else
    if [ -n "$installed_tag" ] && [ "$installed_tag" != "$tag" ]; then printf '%s\n' "$installed_tag" > "${install_root}/.previous-tag"; fi
    printf '%s\n' "$tag" > "${install_root}/.installed-tag"
  fi
  INSTALL_STAGE="done"
  record_known_good "$install_root"
  # Home was just started, so an earlier `maipai stop` no longer holds the keeper back.
  [ "${MAIPAI_REPAIR:-}" = "1" ] || rm -f "${install_root}/.keeper/paused-until"
  install_keeper "$install_root" "$os" || true
  install_lock_release "$install_root"
  prune_rolled_back_copies "$install_root" || log "Could not prune old rollback copies in ${install_root}"
  trap - EXIT
  phase "done"

  log ""
  log "MaiPai Home ${tag} is installed and running at http://localhost:${port}"
  [ "${MAIPAI_COMMAND_INSTALLED:-no}" != "yes" ] || log "Stop or start Home any time with: maipai stop, maipai start, maipai status"
  if [ "$os" = "darwin" ]; then
    local lan_name
    lan_name=$(scutil --get LocalHostName 2>/dev/null || true)
    [ -z "$lan_name" ] || log "From another device on your network: http://${lan_name}.local:${port}"
  fi
  if [ "$has_stack" = "yes" ]; then
    log "Logs: ${install_root}/data/logs/ (Home), ${install_root}/stack/data/logs/ (Stack)."
    print_reboot_note "$os"
  else
    log "The setup wizard asks where the AI runs. If it runs on this computer, the wizard installs the AI engine then and shows its progress."
    log "No browser at this computer? From another computer on your network, open that address with this computer's name in place of localhost."
    log "Logs: ${install_root}/data/logs/"
  fi
  open_setup_page "$os" "http://localhost:${port}" no "$installed_tag" || true
  log ""
  log "Open this address to finish setup: http://localhost:${port}"
}

# Guarded so scripts/install.test.ts and uninstall.sh can `source` this
# file to reuse its functions (render/pure ones for testing; detect_os/
# detect_arch/render_stack_binary_name for uninstall.sh, one definition
# instead of a second copy) without main() also running for real.
# `[[ "${BASH_SOURCE[0]}" == "${0}" ]]` looks like the right check and
# is wrong: piped execution (this script's own documented `curl -fsSL
# ... | bash` usage) has an EMPTY BASH_SOURCE[0] and $0 of "bash", so
# that comparison is false and main() would silently never run - found
# by a code review, confirmed with `echo 'echo "[${BASH_SOURCE[0]}]
# [$0]"' | bash` printing "[] [bash]". `(return 0 2>/dev/null)` is the
# portable "am I sourced" test instead: `return` at the top level of an
# executed script is an error (so the subshell exits non-zero and the
# `&&` short-circuits), while a sourced file's `return` succeeds - true
# for direct execution, piped execution, and `bash install.sh` alike,
# proven against all three before trusting it here.
if ! (return 0 2>/dev/null); then
  main "$@"
fi
