#!/usr/bin/env bash
# Intent: run a test suite or named test files of THIS worktree on a second machine, so a plain test run does not load the dev machine. Prints one result line; never a gate result.
# Usage: bash scripts/jobs/remote-test.sh <backend|frontend|scripts> [--shards N] [--minutes M]
#        bash scripts/jobs/remote-test.sh <test file>... [--minutes M]      (files of one workspace, paths from the repo root)
#        bash scripts/jobs/remote-test.sh setup                             (puts this machine's Bun, Deno and gitleaks versions on the remote, user level)
# The remote is named outside the repo: MAIPAI_REMOTE_TEST_HOST (an SSH alias), or a line `MAIPAI_REMOTE_TEST_HOST=<alias>` in
# ~/.config/maipai/remote-test.env. Optional there too: MAIPAI_REMOTE_TEST_TEMP_FILE (the remote's CPU temperature file) and
# MAIPAI_REMOTE_TEST_MAX_C (stop the run at this temperature, default 85).
# What it does: copies the files git knows about (no node_modules, no data folders, nothing secret-shaped) to this worktree's own folder
# under ~/maipai-remote-test on the remote, installs from the lockfile there, runs with a time limit (default 40 minutes) and a job cap
# (default 6 shards, at most 8), and saves the log under data-scratch/runs/. Two whole suites and four named-file runs at a time (lease.sh run --slots); a run that
# waits for a slot says so in its result line. It does not start when the remote has under 6 GB of free memory,
# and a run whose tests pass 4 GB of memory is stopped (scripts/lib/capped.sh). Processes a run leaves behind are stopped when it ends.
# Exit: 0 pass, 1 fail, 124 time limit, 75 not run (remote unreachable, busy, not set up or too hot), 2 wrong use.
# It is not the gate: scripts/check.sh and scripts/land.sh --checked run on this machine only. Details: docs/dev/dev-jobs.md.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
TOP="$(cd "$HERE/../.." && pwd -P)"
say() { echo "remote-test: $*"; }
not_gate() { say "this is not the gate. Run scripts/check.sh and scripts/land.sh --checked on this machine; a remote result never stamps or lands anything."; exit 2; }

[ -n "${MAIPAI_GATE_RUN:-}${MAIPAI_GATE_STAMP:-}${MAIPAI_LAND_ENTRY:-}" ] && not_gate
SHARDS=6; MINUTES=40; TARGETS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --checked|--gate|--stamp|--land) not_gate ;;
    --shards) SHARDS="${2:-}"; shift ;;
    --minutes) MINUTES="${2:-}"; shift ;;
    -*) say "unknown option $1. See the usage lines at the top of scripts/jobs/remote-test.sh."; exit 2 ;;
    *) TARGETS+=("$1") ;;
  esac
  shift
done
case "$SHARDS" in ''|*[!0-9]*) say "--shards needs a number from 1 to 8."; exit 2 ;; esac
case "$MINUTES" in ''|*[!0-9]*) say "--minutes needs a number from 1 to 90."; exit 2 ;; esac
[ "$SHARDS" -ge 1 ] && [ "$SHARDS" -le 8 ] || { say "the job cap is at most 8 shards (asked for $SHARDS). Use --shards 8 or fewer."; exit 2; }
[ "$MINUTES" -ge 1 ] && [ "$MINUTES" -le 90 ] || { say "the time limit is 1 to 90 minutes (asked for $MINUTES)."; exit 2; }
[ ${#TARGETS[@]} -ge 1 ] || { say "name a suite (backend, frontend, scripts), test files, or setup. Example: bash scripts/jobs/remote-test.sh backend"; exit 2; }

CONFIG="${MAIPAI_REMOTE_TEST_CONFIG:-$HOME/.config/maipai/remote-test.env}"
if [ -z "${MAIPAI_REMOTE_TEST_HOST:-}" ] && [ -f "$CONFIG" ]; then
  while IFS='=' read -r key value; do
    case "$key" in MAIPAI_REMOTE_TEST_HOST|MAIPAI_REMOTE_TEST_TEMP_FILE|MAIPAI_REMOTE_TEST_MAX_C|MAIPAI_REMOTE_TEST_ROOT) [ -n "${!key:-}" ] || export "$key=$value" ;; esac
  done < "$CONFIG"
fi
HOST="${MAIPAI_REMOTE_TEST_HOST:-}"
[ -n "$HOST" ] || { say "no remote is set. Set MAIPAI_REMOTE_TEST_HOST to an SSH alias, or put MAIPAI_REMOTE_TEST_HOST=<alias> in $CONFIG (remote-test.env), then run this again."; exit 2; }
RROOT="${MAIPAI_REMOTE_TEST_ROOT:-maipai-remote-test}"
MAXC="${MAIPAI_REMOTE_TEST_MAX_C:-85}"
TEMPF="${MAIPAI_REMOTE_TEST_TEMP_FILE:-}"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=4)

# What to run: one suite, or files of one workspace.
MODE=suite; WS=""; SROOT="."; FILES=()
case "${TARGETS[0]}" in
  setup) MODE=setup ;;
  backend) WS=backend; SROOT=tests ;;
  frontend|scripts) WS="${TARGETS[0]}" ;;
  *)
    MODE=files
    for f in "${TARGETS[@]}"; do
      f="${f#./}"
      [ -f "$TOP/$f" ] || { say "no such test file: $f. Give paths from the repo root, for example backend/tests/app.test.ts."; exit 2; }
      w="${f%%/*}"
      case "$w" in backend|frontend|scripts) ;; *) say "$f is not under backend/, frontend/ or scripts/."; exit 2 ;; esac
      [ -z "$WS" ] || [ "$WS" = "$w" ] || { say "name files of one workspace per run ($WS and $w were mixed)."; exit 2; }
      WS="$w"; FILES+=("./${f#*/}")
    done ;;
esac
[ "$MODE" = files ] || [ ${#TARGETS[@]} -eq 1 ] || { say "name one suite per run, or only test files."; exit 2; }

if [ "$MODE" = setup ]; then
  BUNV="$(bun --version)"; DENOV="$(deno --version 2>/dev/null | awk 'NR==1{print $2}')"; LEAKV="$(gitleaks version 2>/dev/null)"
  "${SSH[@]}" "$HOST" "RROOT=$(printf %q "$RROOT") BUNV=$(printf %q "$BUNV") DENOV=$(printf %q "$DENOV") LEAKV=$(printf %q "$LEAKV") bash -s" <<'REMOTE'
set -eu
[ "$(uname -s)" = Linux ] || { echo "remote-test: setup knows Linux remotes only; install Bun $BUNV into ~/$RROOT/bin by hand."; exit 1; }
case "$(uname -m)" in x86_64) b=x64; d=x86_64 ;; aarch64) b=aarch64; d=aarch64 ;; *) echo "remote-test: unknown CPU type $(uname -m)"; exit 1 ;; esac
R="$HOME/$RROOT"; mkdir -p "$R/bin" "$R/dl" "$R/trees" "$R/tmp"; cd "$R/dl"
if [ "$("$R/bin/bun" --version 2>/dev/null || true)" != "$BUNV" ]; then
  curl -fsSL --max-time 300 -o bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$BUNV/bun-linux-$b.zip"
  curl -fsSL --max-time 60 -o bun.sums "https://github.com/oven-sh/bun/releases/download/bun-v$BUNV/SHASUMS256.txt"
  grep " bun-linux-$b.zip\$" bun.sums | sed "s/bun-linux-$b.zip/bun.zip/" | sha256sum -c - >/dev/null
  unzip -oq bun.zip && mv "bun-linux-$b/bun" "$R/bin/bun"
fi
ln -sf bun "$R/bin/bunx"   # tests call bunx (lingui extract, the bundle check); the release zip ships only bun
if [ -n "$DENOV" ] && [ "$("$R/bin/deno" --version 2>/dev/null | awk 'NR==1{print $2}')" != "$DENOV" ]; then
  curl -fsSL --max-time 300 -o deno.zip "https://github.com/denoland/deno/releases/download/v$DENOV/deno-$d-unknown-linux-gnu.zip"
  curl -fsSL --max-time 60 -o deno.sum "https://github.com/denoland/deno/releases/download/v$DENOV/deno-$d-unknown-linux-gnu.zip.sha256sum"
  [ "$(cut -d' ' -f1 deno.sum)" = "$(sha256sum deno.zip | cut -d' ' -f1)" ]
  unzip -oq deno.zip -d "$R/bin"
fi
# Code session tests call gitleaks (the secret check before a push); without it an upload route answers 500.
if [ -n "$LEAKV" ] && [ "$b" = x64 ] && [ "$("$R/bin/gitleaks" version 2>/dev/null)" != "$LEAKV" ]; then
  curl -fsSL --max-time 120 -o gitleaks.tgz "https://github.com/gitleaks/gitleaks/releases/download/v$LEAKV/gitleaks_${LEAKV}_linux_x64.tar.gz"
  curl -fsSL --max-time 60 -o gitleaks.sums "https://github.com/gitleaks/gitleaks/releases/download/v$LEAKV/gitleaks_${LEAKV}_checksums.txt"
  grep " gitleaks_${LEAKV}_linux_x64.tar.gz\$" gitleaks.sums | sed 's/gitleaks_.*/gitleaks.tgz/' | sha256sum -c - >/dev/null
  tar -xzf gitleaks.tgz -C "$R/bin" gitleaks
fi
echo "remote-test: setup done, bun $("$R/bin/bun" --version)$([ -x "$R/bin/deno" ] && echo ", $("$R/bin/deno" --version | head -1)") in ~/$RROOT/bin. Remove everything with: rm -rf ~/$RROOT"
REMOTE
  exit $?
fi

# A cap on runs at a time, through the same counting slots the local suites use (scripts/jobs/slots.ts): two whole suites, four named-file
# runs. A run with no free slot waits (up to 30 minutes) and says how long it waited in its result line.
if [ -z "${MAIPAI_REMOTE_TEST_NO_SLOT:-}${MAIPAI_REMOTE_TEST_IN_SLOT:-}" ]; then
  args=("${TARGETS[@]}" --shards "$SHARDS" --minutes "$MINUTES")
  slot="remote-test:2"; [ "$MODE" = files ] && slot="remote-test-files:${MAIPAI_REMOTE_TEST_FILE_SLOTS:-4}"
  started="$(mktemp "${TMPDIR:-/tmp}/remote-test-started.XXXXXX")"; rm -f "$started"
  MAIPAI_REMOTE_TEST_IN_SLOT=1 MAIPAI_REMOTE_TEST_ASKED_AT="$(date +%s)" MAIPAI_REMOTE_TEST_STARTED_FILE="$started" \
    bash "$HERE/lease.sh" run --slots "$slot" --what "remote-test ${TARGETS[0]}" --wait 30m -- bash "${BASH_SOURCE[0]}" "${args[@]}"
  rc=$?
  if [ ! -e "$started" ]; then say "NOT RUN ${TARGETS[0]}: no free slot after waiting 30 minutes (${slot#*:} at a time); nothing ran, run it again later"; exit 75; fi
  rm -f "$started"; exit "$rc"
fi
[ -z "${MAIPAI_REMOTE_TEST_STARTED_FILE:-}" ] || : > "$MAIPAI_REMOTE_TEST_STARTED_FILE"
WAITED=""; [ -z "${MAIPAI_REMOTE_TEST_ASKED_AT:-}" ] || { w=$(( $(date +%s) - MAIPAI_REMOTE_TEST_ASKED_AT )); [ "$w" -lt 5 ] || WAITED=" waited ${w}s for a slot,"; }

LABEL="$WS"; [ "$MODE" = files ] && LABEL="$WS (${#FILES[@]} file$([ ${#FILES[@]} -eq 1 ] || echo s))"
TREE="$(basename "$TOP")-$(printf %s "$TOP" | cksum | cut -d' ' -f1)"
mkdir -p "$TOP/data-scratch/runs"
LOG="data-scratch/runs/remote-test-$WS-$(date +%Y%m%d-%H%M%S)-$$.log"
BEGAN=$SECONDS
not_run() { say "NOT RUN $LABEL: $1 (remote, not a gate result) log $LOG"; exit 75; }
cd "$TOP" || exit 2

# Only what git knows about leaves this machine, minus data folders and anything secret-shaped.
LIST="$(mktemp "${TMPDIR:-/tmp}/remote-test-files.XXXXXX")"; trap 'rm -f "$LIST"' EXIT
{ git -c core.quotepath=off ls-files; git -c core.quotepath=off ls-files --others --exclude-standard; } \
  | perl -ne 'chomp; next if m{(^|/)\.env} || m{\.(pem|key|p12|sqlite|db)$} || m{^(data|data-[^/]*|backups)/} || m{(^|/)node_modules/}; print "$_\n" if -f $_ || -l $_' | sort -u > "$LIST"
[ -s "$LIST" ] || { say "git lists no files here; run it from a Home worktree."; exit 2; }
{
  echo "remote-test: $LABEL from $(git rev-parse --short HEAD 2>/dev/null) ($(wc -l < "$LIST" | tr -d ' ') files), shards $SHARDS, limit ${MINUTES}m"
  "${SSH[@]}" "$HOST" "mkdir -p $(printf %q "$RROOT/trees/$TREE") $(printf %q "$RROOT/trees/commons-tags")" < /dev/null || echo "REMOTE-UNREACHABLE"
} > "$LOG" 2>&1
grep -q REMOTE-UNREACHABLE "$LOG" && not_run "the remote did not answer over SSH; check that it is on and that the alias works"
rsync -a --files-from="$LIST" ./ "$HOST:$RROOT/trees/$TREE/" >> "$LOG" 2>&1 || not_run "copying the files to the remote failed"
rsync -a "$LIST" "$HOST:$RROOT/trees/$TREE/.remote-test-files" >> "$LOG" 2>&1 || not_run "copying the file list to the remote failed"
# The pinned shared packages are file: folders beside the worktree (docs/PINNING.md); the same layout is kept on the remote.
for tag in $(grep -ho 'file:\.\./\.\./commons-tags/[^/"]*' backend/package.json frontend/package.json 2>/dev/null | sed 's|.*/||' | sort -u); do
  [ -d "$TOP/../commons-tags/$tag" ] || not_run "the pinned package folder ../commons-tags/$tag is missing here; run bash scripts/check.sh --pre once to create it"
  rsync -a --exclude .git --exclude data-scratch --exclude .runs --exclude node_modules "$TOP/../commons-tags/$tag" "$HOST:$RROOT/trees/commons-tags/" >> "$LOG" 2>&1 || not_run "copying $tag to the remote failed"
done

{
  printf 'RROOT=%q TREE=%q MODE=%q WS=%q SROOT=%q SHARDS=%q MINUTES=%q MAXC=%q TEMPF=%q MINFREE=%q MAXRSS=%q BUNV=%q\n' "$RROOT" "$TREE" "$MODE" "$WS" "$SROOT" "$SHARDS" "$MINUTES" "$MAXC" "$TEMPF" "${MAIPAI_REMOTE_TEST_MIN_FREE_MB:-6000}" "${MAIPAI_REMOTE_TEST_MAX_RSS_MB:-4000}" "$(bun --version 2>/dev/null)"
  printf 'FILES=('; [ ${#FILES[@]} -eq 0 ] || printf '%q ' "${FILES[@]}"; printf ')\n'
  cat <<'REMOTE'
set -u
R="$HOME/$RROOT"; T="$R/trees/$TREE"
export PATH="$R/bin:$PATH" TMPDIR="$R/tmp/$TREE.$$" DENO_DIR="$R/deno-cache" BUN_INSTALL_CACHE_DIR="$R/bun-cache" MAIPAI_JOBS_OFF=1 MAIPAI_REMOTE_TEST=1 MAIPAI_TEST_MAX_RSS_MB="$MAXRSS"
[ "$(bun --version 2>/dev/null)" = "$BUNV" ] || { echo "REMOTE-NOT-SET-UP"; exit 96; }
cd "$T" || exit 97
# Runs of one worktree share this folder: the tidy-up and install step is one at a time, the tests themselves run side by side.
exec 9> "$T/.remote-test.lock"; flock -w 900 9 || { echo "REMOTE-BUSY"; exit 98; }
temp() { local m=0 v f; for f in ${TEMPF:-/sys/class/thermal/thermal_zone*/temp}; do v=$(cat "$f" 2>/dev/null || echo 0); [ "$v" -gt 1000 ] && v=$((v / 1000)); [ "$v" -gt "$m" ] && m=$v; done; echo "$m"; }
free_mb=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 99999)
[ "$free_mb" -ge "$MINFREE" ] || { echo "REMOTE-LOW-MEMORY $free_mb"; exit 99; }
[ "$(temp)" -lt $((MAXC - 10)) ] || { echo "REMOTE-RC=143 PEAK-C=$(temp) HOT=1"; exit 143; }
# Folders of worktrees that have not run here for two weeks are removed, so finished sessions do not fill the disk.
find "$R/trees" -mindepth 2 -maxdepth 2 -name .remote-test-files -mtime +14 2>/dev/null | while IFS= read -r old; do rm -rf "$(dirname "$old")"; done
# Files that left the worktree since the last copy go away here too, so a deleted test cannot keep running.
find . -type f ! -path '*/node_modules/*' ! -name '.remote-test*' ! -name .deps-hash | sed 's|^\./||' | sort > .remote-test-have
sort .remote-test-files | comm -23 .remote-test-have - | while IFS= read -r f; do rm -f -- "$f"; done
h=$(cat bun.lock package.json backend/package.json frontend/package.json 2>/dev/null | sha256sum | cut -c1-16)
if [ "$(cat .deps-hash 2>/dev/null)" != "$h" ] || [ ! -d node_modules ]; then
  timeout 600 bun install --frozen-lockfile --force > .remote-test-install.log 2>&1 || { tail -20 .remote-test-install.log; echo "REMOTE-INSTALL-FAILED"; exit 96; }
  # Fill the Deno cache the way scripts/install.sh does. With an empty cache about 25 sandbox tests skip without a word (denoGate.test.ts).
  if command -v deno >/dev/null 2>&1; then for e in backend/packages/*/handler_test.ts; do [ -f "$e" ] && DENO_NO_PACKAGE_JSON=1 timeout 120 deno cache --no-check "$e" >/dev/null 2>&1; done; fi
  echo "$h" > .deps-hash
fi
flock -u 9
rm -rf "$TMPDIR"; mkdir -p "$TMPDIR"; PEAKF="$T/.remote-test-peak.$$"; HOTF="$T/.remote-test-hot.$$"
if [ "$MODE" = suite ]; then cmd=(bun scripts/gate/shardTests.ts --dir "$WS" --root "$SROOT" --shards "$SHARDS")
else cd "$WS" || exit 97; cmd=("$T/scripts/lib/capped.sh" -- bun test --timeout 20000 "${FILES[@]}"); fi
# Anything a finished run left behind goes away: every process started with this run's temp folder, and, before a run, any process under
# the trees that is older than the longest allowed run. A test process that ignores a polite stop is stopped hard.
sweep() { local d p; for d in /proc/[0-9]*; do p=${d#/proc/}; [ "$p" = "$$" ] || [ "$p" = "$BASHPID" ] && continue; { tr '\0' '\n' < "$d/environ"; } 2>/dev/null | grep -qx "TMPDIR=$TMPDIR" && kill "-$1" "$p" 2>/dev/null; done; }
for d in /proc/[0-9]*; do p=${d#/proc/}; c=$(readlink "$d/cwd" 2>/dev/null) || continue
  case "$c" in "$R"/trees/*) e=$(ps -o etimes= -p "$p" 2>/dev/null | tr -d ' '); [ "${e:-0}" -gt 6000 ] && kill -KILL "$p" 2>/dev/null ;; esac; done
timeout --kill-after=15 "${MINUTES}m" nice -n 5 "${cmd[@]}" &
P=$!
echo 0 > "$PEAKF"; rm -f "$HOTF"
( peak=0; while kill -0 $P 2>/dev/null; do t=$(temp); [ "$t" -gt "$peak" ] && { peak=$t; echo "$peak" > "$PEAKF"; }
    if [ "$t" -ge "$MAXC" ]; then touch "$HOTF"; kill -TERM -- -$P 2>/dev/null || kill -TERM $P; sleep 5; sweep KILL; break; fi; sleep 5; done ) &
wait $P; rc=$?
sweep TERM; sleep 1; sweep KILL
rm -rf "$TMPDIR"
echo "REMOTE-RC=$rc PEAK-C=$(cat "$PEAKF") HOT=$([ -f "$HOTF" ] && echo 1 || echo 0)"
rm -f "$PEAKF" "$HOTF"
exit $rc
REMOTE
} | "${SSH[@]}" "$HOST" "TREE=$TREE bash -s" >> "$LOG" 2>&1
SSH_RC=$?

TOOK=$((SECONDS - BEGAN))
VERDICT="$(grep -a '^REMOTE-RC=' "$LOG" | tail -1)"
if [ -z "$VERDICT" ]; then
  if grep -aq '^REMOTE-NOT-SET-UP' "$LOG"; then not_run "the remote has no Bun $(bun --version 2>/dev/null); run bash scripts/jobs/remote-test.sh setup"; fi
  if grep -aq '^REMOTE-LOW-MEMORY' "$LOG"; then not_run "the remote has too little free memory ($(grep -a '^REMOTE-LOW-MEMORY' "$LOG" | awk '{print $2}') MB, floor ${MAIPAI_REMOTE_TEST_MIN_FREE_MB:-6000} MB); run it again when other runs finish"; fi
  if grep -aq '^REMOTE-BUSY' "$LOG"; then not_run "another run of this worktree held the remote folder for 15 minutes; run it again"; fi
  if grep -aq '^REMOTE-INSTALL-FAILED' "$LOG"; then not_run "bun install failed on the remote; read the log"; fi
  not_run "the connection to the remote ended before a result (ssh exit $SSH_RC); run it again"
fi
RC="${VERDICT#REMOTE-RC=}"; RC="${RC%% *}"
PEAK="$(echo "$VERDICT" | sed -n 's/.*PEAK-C=\([0-9]*\).*/\1/p')"
case "$VERDICT" in *HOT=1*) not_run "the remote was too hot (${PEAK} C, limit ${MAXC} C) and the run was stopped; let it cool, then use fewer shards" ;; esac
TAIL="(remote, not a gate result)${WAITED:-} ${TOOK}s peak ${PEAK} C log $LOG"
# A failure in a file that is known to behave differently on the remote is flagged before the result line.
UNTRUSTED="$HERE/remote-test-untrusted.txt"
if [ "$RC" != 0 ] && [ -f "$UNTRUSTED" ]; then
  if [ "$MODE" = files ]; then
    for f in "${TARGETS[@]}"; do cause="$(awk -F'\t' -v f="${f#./}" '$1==f{print $2}' "$UNTRUSTED")"; [ -z "$cause" ] || say "note: ${f#./} cannot be trusted on the remote: $cause"; done
  else say "note: $(grep -c "^$WS/" "$UNTRUSTED") $WS files cannot be trusted on the remote (scripts/jobs/remote-test-untrusted.txt); check the failing files against it"; fi
fi
case "$RC" in
  0) say "PASS $LABEL $TAIL"; exit 0 ;;
  124) say "TIMEOUT $LABEL after ${MINUTES}m $TAIL"; exit 124 ;;
  137) say "FAIL $LABEL: stopped, a test used more than ${MAIPAI_REMOTE_TEST_MAX_RSS_MB:-4000} MB of memory or was killed; run the files one at a time to find it $TAIL"; exit 1 ;;
  *) say "FAIL $LABEL $TAIL"; exit 1 ;;
esac
