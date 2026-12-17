#!/usr/bin/env bash
# Uninstalls MaiPai Home from this machine (plan 4.15). Removes whatever
# service registration exists (systemd, launchd, or a Windows service -
# step 11 is the actual service installer; this handles "none installed
# yet" gracefully rather than assuming one exists, since it can land and
# be exercised before that step does), then asks whether to keep or wipe
# the household's own data - `data/` (people, memories, conversations,
# models) AND its two sibling directories (backend/src/lib/paths.ts's own
# layout: local backups and backups a paired device pushed here are never
# nested inside `data/`). Honors MAIPAI_DATA_DIR/MAIPAI_BACKUP_DIR the
# same way the backend itself does, for an install that relocated them.
# Never destroys anything silently: the default on every prompt is "keep.",
# and a confirmed answer renames each data folder to <name>.set-aside-<date>
# beside itself rather than deleting it, so a wrong answer costs one rename
# back instead of a household's records.
#
# Also removes the MaiPai Stack (HOME-STACK-01), if scripts/install.sh
# installed one: reads the account it runs as back from stack/.user (the
# marker install.sh wrote), and joins the one existing confirmation
# below rather than a second prompt of its own - "delete my data" means
# every directory listed, stack/data included, or none of them.
set -euo pipefail
# SCRIPT_DIR is where this script lives; ROOT is the install being removed.
# MAIPAI_HOME_ROOT overrides ROOT so a test (or an unusual layout) can point
# the whole run at another folder without moving the repo.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="${MAIPAI_HOME_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
DATA_LOCATION=(bun "${SCRIPT_DIR}/../backend/scripts/data-location.ts")

# Sourced, not copied: detect_os/detect_arch/render_stack_binary_name
# below are install.sh's own (one definition - a code review found an
# earlier version of this file re-typed the OS/arch mapping inline,
# which a new architecture or platform branch could update in one file
# and not the other). Safe to source: install.sh only runs its own
# main() when executed or piped, never when sourced (see its own
# comment at the bottom for why that guard is written the way it is).
source "${SCRIPT_DIR}/install.sh"

echo "MaiPai Home uninstaller"
echo "Repo root: $ROOT"
echo

# The keeper goes first, or it would restart what is being removed (HOME-KEEPER-01).
if [ -f "${MAIPAI_LAUNCHD_DIR:-/Library/LaunchDaemons}/com.maipai.home-keeper.plist" ] || [ -f "${MAIPAI_SYSTEMD_UNIT_DIR:-/etc/systemd/system}/maipai-home-keeper.service" ]; then
  echo "== Found the Home keeper"
  sudo bash -c 'source "$1/scripts/install.sh"; uninstall_keeper "$(detect_os)"' keeper "$ROOT"
  echo "   Removed."
fi

# --- Service (the exact names/locations scripts/install.sh registers) ---
SERVICE_NAME="maipai-home"
removed_service=false
# Every system location below has an override, so a run against a temp folder
# touches nothing outside it.
SYSTEMD_UNIT_DIR="${MAIPAI_SYSTEMD_UNIT_DIR:-/etc/systemd/system}"
SUDOERS_FILE="${MAIPAI_SUDOERS_FILE:-/etc/sudoers.d/maipai-home}"
LAUNCHD_DIR="${MAIPAI_LAUNCHD_DIR:-/Library/LaunchDaemons}"
LOCAL_BIN_DIR="${MAIPAI_LOCAL_BIN_DIR:-/usr/local/bin}"

if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q "^${SERVICE_NAME}\.service"; then
  echo "== Found a systemd unit: ${SERVICE_NAME}.service"
  sudo systemctl stop "${SERVICE_NAME}.service" 2>/dev/null || true
  sudo systemctl disable "${SERVICE_NAME}.service" 2>/dev/null || true
  sudo rm -f "${SYSTEMD_UNIT_DIR}/${SERVICE_NAME}.service"
  # The one-shot unit the setup wizard starts to install the AI engine, and
  # the rule that lets Home start it.
  sudo systemctl stop "${STACK_STEP_UNIT}" 2>/dev/null || true
  sudo rm -f "${SYSTEMD_UNIT_DIR}/${STACK_STEP_UNIT}" "${SUDOERS_FILE}"
  sudo systemctl daemon-reload
  echo "   Removed."
  removed_service=true
fi

if command -v launchctl >/dev/null 2>&1; then
  # A LaunchDaemon (system domain), not a LaunchAgent - install.sh
  # registers it that way deliberately, so the hub keeps running with no
  # one logged in, the same reason systemd's unit above targets
  # multi-user.target rather than a per-user session.
  PLIST="${LAUNCHD_DIR}/com.maipai.home.plist"
  if [ -f "$PLIST" ]; then
    echo "== Found a launchd daemon: $PLIST"
    sudo launchctl bootout system "$PLIST" 2>/dev/null || true
    sudo rm -f "$PLIST"
    echo "   Removed."
    removed_service=true
  fi
  # The daily log trimmer install.sh adds next to it.
  LOGROTATE_PLIST="${LAUNCHD_DIR}/com.maipai.logrotate.plist"
  if [ -f "$LOGROTATE_PLIST" ]; then
    echo "== Found the log rotation daemon: $LOGROTATE_PLIST"
    sudo launchctl bootout system "$LOGROTATE_PLIST" 2>/dev/null || true
    sudo rm -f "$LOGROTATE_PLIST"
    echo "   Removed."
  fi
fi

# The maipai start/stop command install.sh adds (MAIPAI-CLI-01).
MAIPAI_COMMAND="${LOCAL_BIN_DIR}/maipai"
if [ -f "${MAIPAI_COMMAND}" ]; then
  echo "== Found the maipai command: ${MAIPAI_COMMAND}"
  sudo rm -f "${MAIPAI_COMMAND}"
  echo "   Removed."
fi

if ! $removed_service; then
  echo "== No registered service found (systemd/launchd) - nothing to unregister."
  echo "   On Windows, run: winsw.exe uninstall \"<install dir>\\maipai-home-service.xml\" from an elevated prompt."
fi
echo

# --- The Stack's own service (HOME-STACK-01), if install.sh installed
# one: the marker file names the account it runs as (install.sh runs it
# as the logged-in console user, never root - see that script's own
# header for why). Unregistering it happens either way, below, after
# the one confirmation - `maipai-stack uninstall-service` both stops the
# service and, with --remove-data, deletes STACK_DATA_DIR in one call,
# so it is normally the thing that actually deletes stack/data, not a
# plain rm.
#
# STACK_USER (found) and STACK_BINARY_USABLE (can actually run
# uninstall-service) are deliberately tracked separately - a code
# review found an earlier version conflated them into one variable,
# cleared entirely the moment the binary check failed, which silently
# dropped stack/data from the confirmation below even when it plainly
# still existed on disk (the binary losing its execute bit, or being
# removed by a partial reinstall, are real states, not hypothetical
# ones - the data surviving either one is exactly the case this
# confirmation exists to protect).
STACK_USER=""
STACK_DATA_DIR=""
STACK_BINARY=""
STACK_BINARY_USABLE=false
if [ -f "${ROOT}/stack/.user" ]; then
  STACK_USER="$(cat "${ROOT}/stack/.user")"
  STACK_DATA_DIR="${ROOT}/stack/data"
  STACK_OS="$(detect_os 2>/dev/null || echo "")"
  STACK_ARCH="$(detect_arch 2>/dev/null || echo "")"
  if [ -n "$STACK_OS" ] && [ -n "$STACK_ARCH" ]; then
    STACK_BINARY="${ROOT}/stack/$(render_stack_binary_name "$STACK_OS" "$STACK_ARCH")"
    [ -n "$STACK_USER" ] && [ -x "$STACK_BINARY" ] && STACK_BINARY_USABLE=true
  fi
fi

if [ -n "$STACK_USER" ]; then
  if $STACK_BINARY_USABLE; then
    echo "== Found the Stack, running as ${STACK_USER}: ${STACK_BINARY}"
  else
    echo "== Found a Stack install (ran as ${STACK_USER}) but its binary is missing or not executable at ${STACK_BINARY}."
    echo "   Its data will still be offered below; its service registration will need removing by hand (see the note after)."
  fi
else
  echo "== No Stack install found (or scripts/install.sh's Stack half never came up) - nothing to unregister there."
fi
echo

# --- data/, and its two sibling directories (backend/src/lib/paths.ts's
# own layout: backupDir and receivedBackupsDir are deliberately siblings
# of data/, never subdirectories inside it) ---
#
# A code review (2026-09-06) found this section had two real gaps:
# hardcoding "$ROOT/data" ignored the exact MAIPAI_DATA_DIR override the
# backend itself honors (an admin who relocated their data directory got
# a false "nothing found here"), and this header's own claim that
# deleting "data/" covers backups was never true - backups live in
# siblings this script never touched, silently leaving real household
# data behind after what was presented as a full wipe. Both fixed: every
# directory below is found the same way the backend finds it (the env
# override first, the documented default otherwise), and all three are
# offered together under one confirmation, since "delete my data" means
# all of it or none of it, not two out of three directories.
# DATA-LOCATION-03b: describe before delete, and set aside instead of
# deleting. Nothing below is removed with rm -rf: each folder that survives
# the confirmation is renamed to <name>.set-aside-<YYYYMMDD> beside itself,
# so a wrong answer costs a rename back instead of a household's records.
SET_ASIDE_STAMP="$(date +%Y%m%d)"

# Prints what one folder holds through data-location.ts describe, indented so
# it reads as part of this listing. A folder describe cannot read is reported,
# never fatal: the uninstall still has to reach its prompt.
describe_data_folder() {
  local dir="$1"
  echo "   --- What ${dir} holds ---"
  if ! "${DATA_LOCATION[@]}" describe "$dir" 2>&1 | sed 's/^/   /'; then
    echo "   Could not describe ${dir}. Look at it by hand before answering."
  fi
}

# Renames a data folder aside and says where it went. An existing target gets
# a number, so two runs on the same day do not fight over one name.
set_aside() {
  local dir="$1"
  local base="${dir%/}"
  local target="${base}.set-aside-${SET_ASIDE_STAMP}"
  local n=1
  while [ -e "$target" ]; do
    n=$((n + 1))
    target="${base}.set-aside-${SET_ASIDE_STAMP}-${n}"
  done
  mv "$base" "$target" && echo "   Set aside ${base} -> ${target}. Put it back with: mv \"${target}\" \"${base}\""
}

DATA_DIR="${MAIPAI_DATA_DIR:-$ROOT/data}"
BACKUP_DIR="${MAIPAI_BACKUP_DIR:-$ROOT/backups}"
RECEIVED_BACKUPS_DIR="$(dirname "$BACKUP_DIR")/received-backups"

# upgrade-backups/ holds the data copies install.sh takes before an
# upgrade, and data.rolled-back-* the newer data a rollback set aside:
# both are household data too.
UPGRADE_DIRS=("$ROOT/upgrade-backups")
for D in "$ROOT"/data.rolled-back-*; do [ -d "$D" ] && UPGRADE_DIRS+=("$D"); done

FOUND_ANY=false
for D in "$DATA_DIR" "$BACKUP_DIR" "$RECEIVED_BACKUPS_DIR" "${UPGRADE_DIRS[@]}"; do
  if [ -d "$D" ]; then
    FOUND_ANY=true
    SIZE=$(du -sh "$D" 2>/dev/null | cut -f1)
    echo "== Found: $D ($SIZE)"
    describe_data_folder "$D"
  fi
done
if [ -n "$STACK_USER" ] && [ -d "$STACK_DATA_DIR" ]; then
  FOUND_ANY=true
  SIZE=$(du -sh "$STACK_DATA_DIR" 2>/dev/null | cut -f1)
  echo "== Found: $STACK_DATA_DIR ($SIZE) - the Stack's own models and settings"
  describe_data_folder "$STACK_DATA_DIR"
fi

CONFIRM=""
if $FOUND_ANY; then
  echo "   Together, this is every person, memory, conversation, model and backup."
  read -r -p "   Delete all of it? Type exactly \"DELETE MY DATA\" to confirm, anything else keeps everything: " CONFIRM
  if [ "$CONFIRM" = "DELETE MY DATA" ]; then
    for D in "$DATA_DIR" "$BACKUP_DIR" "$RECEIVED_BACKUPS_DIR" "${UPGRADE_DIRS[@]}"; do
      if [ -d "$D" ]; then
        set_aside "$D"
      fi
    done
  else
    echo "   Kept - nothing above was touched. Move these somewhere safe if you're removing this directory too."
  fi
else
  echo "== No data directories found at $DATA_DIR, $BACKUP_DIR, or $RECEIVED_BACKUPS_DIR."
  echo "   If you moved MAIPAI_DATA_DIR or MAIPAI_BACKUP_DIR elsewhere, set them before running this script."
fi
echo

if [ -n "$STACK_USER" ]; then
  if $STACK_BINARY_USABLE; then
    if [ "$CONFIRM" = "DELETE MY DATA" ]; then
      echo "== Removing the Stack's service and setting its data aside..."
      # The service goes first, then this script renames stack/data itself:
      # one set-aside rule for every folder here, whether or not the binary is
      # usable, so no branch can delete household data.
      run_as_console_user "$STACK_OS" "$STACK_USER" STACK_DATA_DIR="$STACK_DATA_DIR" "$STACK_BINARY" uninstall-service
      if [ -d "$STACK_DATA_DIR" ]; then
        set_aside "$STACK_DATA_DIR"
      fi
    else
      echo "== Removing the Stack's service (data kept)..."
      run_as_console_user "$STACK_OS" "$STACK_USER" STACK_DATA_DIR="$STACK_DATA_DIR" "$STACK_BINARY" uninstall-service
    fi
  else
    # No usable binary to call uninstall-service through, so this
    # script sets stack/data aside itself when confirmed (it is a plain
    # directory under $STACK_DATA_DIR, not something only the binary
    # can move) - but the service registration needs a person to
    # remove it, since this script has no way to run one as $STACK_USER.
    if [ "$CONFIRM" = "DELETE MY DATA" ]; then
      if [ -d "$STACK_DATA_DIR" ]; then
        set_aside "$STACK_DATA_DIR"
      fi
    fi
    echo "== Could not run uninstall-service (no usable binary) - remove its service registration by hand as ${STACK_USER}:"
    echo "   macOS:  sudo -u ${STACK_USER} launchctl bootout gui/\$(id -u ${STACK_USER})/com.maipai.stack"
    echo "   Linux:  sudo -u ${STACK_USER} systemctl --user stop maipai-stack.service"
  fi
  echo
fi

if [ "$CONFIRM" = "DELETE MY DATA" ]; then
  echo "== Your data folders were set aside, not deleted. Delete the *.set-aside-${SET_ASIDE_STAMP} folders yourself once you are sure."
else
  echo "== Your data was kept: $DATA_DIR and the folders listed above."
fi
echo "== Done. The application files under $ROOT are still here -"
echo "   delete this directory yourself once you've confirmed data/ is handled."
