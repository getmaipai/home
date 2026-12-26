#!/usr/bin/env bash
# Developer disk keeper (DISK-KEEPER-01): keeps the build Mac from filling up again. Dev hygiene only; the product's own disk guard
# (docs/design/disk-guard-2026-11-19.md) never touches these folders, and this script never touches /usr/local/maipai-home.
# Dry run is the default: nothing is removed without --apply, and every removal is appended to the log.
#
#   disk-keeper.sh check                       one line, statfs only (fast, for a session-start hook); exit 3 when past the threshold
#   disk-keeper.sh report                      sizes by category: worktrees, scratch experiments, weights, caches, build dirs, run dirs
#   disk-keeper.sh worktrees [--apply] [--keep GLOB]... [--sizes]
#                                              classify every worktree; with --apply remove only SAFE ones (clean, and merged or pushed)
#   disk-keeper.sh worktrees --archived [--apply]
#                                              only worktrees whose Claude sessions are all archived (the app's session files say so);
#                                              the 2 hour "recently touched" wait is skipped, every other safety check stays. Run by
#                                              launchd every 15 minutes (com.maipai.archived-cleanup) so an archived session leaves nothing behind.
#                                              With --apply it also runs the sweep when the last one is 6 hours old
#   disk-keeper.sh sweep [--apply]             what the schedule runs: merged, clean, idle worktrees under <org>/wt only.
#                                              Ignored data/ and data-scratch/ do not hold such a tree; small
#                                              text files from data-scratch are copied to ~/Developer/cleanup-notes-<date>/ first
#   disk-keeper.sh esp [--apply] [--older-days N]      ESP-IDF build folders and managed_components under ~/esp untouched for N days (14)
#   disk-keeper.sh experiments [--older-days N]        experiment folders with no RESULTS.md, untouched for N days (report only)
#   disk-keeper.sh devservers                          processes holding the uv cache lock, orphaned ones marked (report only)
#   disk-keeper.sh weights [--apply] [--min-mb N] [--older-days N]
#                                              list model weights no profile or tier names; with --apply delete those in a finished
#                                              experiment (its folder holds RESULTS.md, or it sits in the scratch root and is old)
#
# Environment: MAIPAI_DISK_WARN_PCT (85), MAIPAI_DISK_WARN_FREE_GB (150), MAIPAI_SCRATCH_WEIGHTS (~/scratch/maipai-weights),
# MAIPAI_SCRATCH_CAP_GB (150), MAIPAI_DISK_LOG (~/.local/share/maipai/disk-keeper/removed.tsv), MAIPAI_DISK_KEEP (space separated
# globs matched against worktree path or branch), MAIPAI_DISK_SWEEP_IDLE_SECS (86400: the sweep's idle wait), MAIPAI_CLEANUP_NOTES,
# MAIPAI_DISK_ESP (~/esp), MAIPAI_UV_CACHE, MAIPAI_DISK_REPOS (checkouts whose worktrees are scanned), MAIPAI_ASSIGNED_FILES
# (source files that name assigned models), MAIPAI_DISK_ACTIVE_SECS (7200: a worktree touched this recently counts as in use).
set -uo pipefail

ORG="${MAIPAI_DISK_ORG:-$HOME/Developer/github.com/getmaipai}"
WARN_PCT="${MAIPAI_DISK_WARN_PCT:-85}"
WARN_FREE_GB="${MAIPAI_DISK_WARN_FREE_GB:-150}"
SCRATCH="${MAIPAI_SCRATCH_WEIGHTS:-$HOME/scratch/maipai-weights}"
CAP_GB="${MAIPAI_SCRATCH_CAP_GB:-150}"
LOG="${MAIPAI_DISK_LOG:-$HOME/.local/share/maipai/disk-keeper/removed.tsv}"
ACTIVE_SECS="${MAIPAI_DISK_ACTIVE_SECS:-7200}"
LIVE="${MAIPAI_LIVE_INSTALL:-/usr/local/maipai-home}"
NOTES="${MAIPAI_CLEANUP_NOTES:-$HOME/Developer/cleanup-notes-$(date +%F)}"
ESP="${MAIPAI_DISK_ESP:-$HOME/esp}"
UV_CACHE="${MAIPAI_UV_CACHE:-${UV_CACHE_DIR:-$HOME/.cache/uv}}"
REPOS="${MAIPAI_DISK_REPOS:-$ORG/home $ORG/stack $ORG/commons $ORG/bot $ORG/catalog $ORG/stackchan $ORG/.github}"
KEEP_GLOBS="${MAIPAI_DISK_KEEP:-}"
WEIGHT_EXT='safetensors|gguf|ckpt|pth|pt|onnx|npz|bin|mlpackage|mlmodel'

gb() { awk -v k="$1" 'BEGIN { printf "%.1f GB", k / 1048576 }'; }
now() { date +%s; }
log_removal() { # kind bytes path reason
  mkdir -p "$(dirname "$LOG")"; printf '%s\t%s\t%s\t%s\t%s\n' "$(now)" "$2" "$1" "$3" "$4" >> "$LOG"
}

# free space of the data volume: prints "<used_pct> <free_kb> <total_kb>"
volume() { df -k "${MAIPAI_DISK_VOLUME:-/System/Volumes/Data}" 2>/dev/null | awk 'NR==2 { t=$2; f=$4; printf "%d %d %d\n", (t>0 ? (t-f)*100/t : 0), f, t }'; }

cmd_check() {
  read -r pct free total < <(volume)
  [[ -n "${pct:-}" ]] || { echo "disk-keeper: cannot read the volume" >&2; return 0; }
  local free_gb=$(( free / 1048576 ))
  if (( pct >= WARN_PCT || free_gb < WARN_FREE_GB )); then
    echo "DISK WARNING: ${pct}% used, ${free_gb} GB free. Run: bash scripts/disk-keeper.sh report   (then: worktrees, weights)"
    return 3
  fi
  echo "disk ok: ${pct}% used, ${free_gb} GB free"
}

# ---------------------------------------------------------------- worktrees
# classify <path> <branch> -> prints "<CLASS>\t<reason>"; CLASS is SAFE, DIRTY, UNPUSHED, ACTIVE, PROTECTED or ODD
classify() {
  local path="$1" branch="$2" main="$3" g tip porcelain real lsout data="" rb wtroot
  case "$path" in "$LIVE"|"$LIVE"/*) printf 'PROTECTED\tlive install\n'; return;; esac
  for g in $KEEP_GLOBS; do
    # shellcheck disable=SC2254
    case "$path" in $g) printf 'PROTECTED\tkeep list %s\n' "$g"; return;; esac
    # shellcheck disable=SC2254
    case "$branch" in $g) printf 'PROTECTED\tkeep list %s\n' "$g"; return;; esac
  done
  [[ -e "$path/.git" ]] || { printf 'ODD\tfolder or .git is gone\n'; return; }
  [[ -n "$branch" ]] || { printf 'ODD\tdetached HEAD\n'; return; }
  tip="$(git -C "$path" rev-parse HEAD 2>/dev/null)" || { printf 'ODD\tgit cannot read it\n'; return; }
  porcelain="$(git --no-optional-locks -C "$path" status --porcelain=v1 --ignored 2>/dev/null)" || { printf 'ODD\tgit status failed\n'; return; }
  # ignored caches are disposable; anything else (tracked edits, untracked, other ignored files) means a person must look
  porcelain="$(printf '%s\n' "$porcelain" | grep -Ev '^!! (.*/)?(node_modules|__pycache__|\.pytest_cache|\.ruff_cache|\.turbo|\.vite|dist|\.next|\.cache|gate-stamps|ort|\.venv)/$|^!! (.*/)?\.eslintcache$|^!! (.*/)?\.DS_Store$|^$' || true)"
  real="$(cd "$path" && pwd -P)"
  # Under <org>/wt, ignored data/ and data-scratch/ are dev data: they do not hold a tree whose commits are all on origin/main.
  wtroot="$(cd "$ORG/wt" 2>/dev/null && pwd -P)"
  if [[ -n "$wtroot" && "$real" == "$wtroot"/* ]]; then
    data="$(printf '%s\n' "$porcelain" | grep -E '^!! (.*/)?data(-scratch|-test)?/?$' || true)"
    porcelain="$(printf '%s\n' "$porcelain" | grep -Ev '^!! (.*/)?data(-scratch|-test)?/?$|^$' || true)"
  fi
  if [[ -n "$porcelain" ]]; then printf 'DIRTY\t%s changed, untracked or ignored paths\n' "$(printf '%s\n' "$porcelain" | wc -l | tr -d ' ')"; return; fi
  lsout="${LSOF_CWD:-}"
  if (( LSOF_OK )); then
    printf '%s\n' "$lsout" | WT_P="$real" awk 'substr($0,1,1)=="n" {d=substr($0,2); p=ENVIRON["WT_P"]; if (d==p || index(d, p "/")==1) f=1} END {exit !f}' \
      && { printf 'ACTIVE\ta process has its working directory inside\n'; return; }
  else
    printf 'ACTIVE\tlsof failed, cannot rule out a running process\n'; return
  fi
  local gd newest
  gd="$(git -C "$path" rev-parse --absolute-git-dir 2>/dev/null)"
  newest="$(stat -f %m "$gd/HEAD" "$gd/index" "$gd/logs/HEAD" 2>/dev/null | sort -n | tail -1)"
  if [[ -n "$newest" ]] && (( $(now) - newest < ACTIVE_SECS )); then printf 'ACTIVE\tgit state touched in the last %ss\n' "$ACTIVE_SECS"; return; fi
  if [[ -n "$data" ]] && (( ACTIVE_SECS > 0 )); then
    local line
    while IFS= read -r line; do
      line="${line#!! }"
      if [[ -n "$(find "$path/${line%/}" -mtime "-${ACTIVE_SECS}s" -print 2>/dev/null | head -1)" ]]; then
        printf 'ACTIVE\t%s was written in the last %ss\n' "${line%/}" "$ACTIVE_SECS"; return
      fi
    done <<< "$data"
  fi
  # merged: ancestor of origin/main, or every patch already on origin/main (git cherry: squash and rebase merges)
  if git -C "$main" merge-base --is-ancestor "$tip" origin/main 2>/dev/null; then printf 'SAFE\tmerged (ancestor of origin/main)\n'; return; fi
  if ! git -C "$main" cat-file -e "$tip^{commit}" 2>/dev/null; then printf 'ODD\ttip not in the main repo\n'; return; fi
  if ! git -C "$main" cherry origin/main "$tip" 2>/dev/null | grep -q '^+'; then printf 'SAFE\tmerged (git cherry: every patch is on origin/main)\n'; return; fi
  # pushed: some remote-tracking ref already holds the tip
  rb="$(git -C "$main" branch -r --contains "$tip" 2>/dev/null | grep -v 'HEAD ->' | head -1 | tr -d ' ')"
  if [[ -n "$data" ]]; then printf 'DIRTY\tignored data folders and not merged\n'; return; fi
  if [[ -n "$rb" ]]; then printf 'SAFE\tpushed (%s holds the tip)\n' "$rb"; return; fi
  printf 'UNPUSHED\t%s commit(s) not on origin/main or any remote branch\n' "$(git -C "$main" cherry origin/main "$tip" 2>/dev/null | grep -c '^+')"
}

# archive_notes <worktree> <repo>: copy text files under 1 MB from every data-scratch folder before the tree goes; 1 if a copy fails
archive_notes() {
  local path="$1" dest f rel
  dest="$NOTES/$(basename "$2")/$(basename "$path")"
  [[ -e "$dest" ]] && dest="$dest.$(now)"
  while IFS= read -r -d '' f; do
    LC_ALL=C grep -Iq . "$f" 2>/dev/null || continue
    rel="${f#"$path"/}"
    mkdir -p "$dest/$(dirname "$rel")" && cp -p "$f" "$dest/$rel" || return 1
  done < <(find "$path" \( -name node_modules -o -name .git -o -name venv -o -name .venv \) -prune -o -type f -path '*/data-scratch/*' -size -1048576c -print0 2>/dev/null)
}

# under <dir> <file>: true when a path in <file> is <dir> or inside it
under() { WT_P="$1" awk '{p=ENVIRON["WT_P"]; if ($0==p || index($0, p "/")==1) f=1} END {exit !f}' "$2"; }

cmd_worktrees() {
  local apply=0 sizes=0 archived=0 merged_only=0 wt_only=0 arch_f="" live_f=""
  # temp files live in a global list so the EXIT trap (the script has no other trap) can remove them on any exit, including errors and Ctrl-C
  WT_TMP_FILES=""; trap 'rm -f -- $WT_TMP_FILES' EXIT
  while (( $# )); do case "$1" in
    --apply) apply=1;; --sizes) sizes=1;; --archived) archived=1;; --merged-only) merged_only=1;; --wt-only) wt_only=1;; --keep) KEEP_GLOBS="$KEEP_GLOBS ${2:-}"; shift;;
    *) echo "worktrees: unknown option $1" >&2; return 2;; esac; shift; done
  if (( archived )); then
    # one path per line: folders of archived sessions, and folders of sessions still open (a folder both lists is never removed)
    arch_f="$(mktemp)"; live_f="$(mktemp)"; WT_TMP_FILES="$WT_TMP_FILES $arch_f $live_f"
    python3 - "$arch_f" "$live_f" <<'PY'
import glob, json, os, sys
arch, live = open(sys.argv[1], "w"), open(sys.argv[2], "w")
root = os.path.expanduser("~/Library/Application Support/Claude/claude-code-sessions")
for f in glob.glob(root + "/*/*/local_*.json"):
    try: d = json.load(open(f))
    except Exception: continue
    out = arch if d.get("isArchived") else live
    for k in ("cwd", "originCwd"): 
        if isinstance(d.get(k), str): out.write(d[k] + "\n")
    for v in d.get("shellFolders") or []:
        if isinstance(v, str): out.write(v + "\n")
PY
    ACTIVE_SECS=0
  fi
  LSOF_CWD="$(lsof -d cwd -Fn 2>/dev/null)" && LSOF_OK=1 || LSOF_OK=0   # computed here: classify runs in subshells and cannot cache
  local repo line path branch cls reason n_safe=0 n_other=0 safe_kb=0 kb
  local other_f; other_f="$(mktemp)"; WT_TMP_FILES="$WT_TMP_FILES $other_f"
  local wtroot; wtroot="$(cd "$ORG/wt" 2>/dev/null && pwd -P)"
  for repo in $REPOS; do
    [[ -d "$repo/.git" ]] || continue
    path=""; branch=""
    while IFS= read -r line; do
      case "$line" in
        "worktree "*) path="${line#worktree }"; branch="";;
        "branch "*) branch="${line#branch refs/heads/}";;
        "")
          if [[ -n "$path" && "$path" != "$repo" ]] && { (( ! wt_only )) || [[ -n "$wtroot" && "$path" == "$wtroot"/* ]]; } && { (( ! archived )) || { under "$path" "$arch_f" && ! under "$path" "$live_f"; }; }; then
            IFS=$'\t' read -r cls reason < <(classify "$path" "$branch" "$repo")
            if (( merged_only )) && [[ "$cls" == SAFE && "$reason" != merged* ]]; then cls=UNMERGED; fi
            kb=0; if (( sizes || apply )); then kb="$(du -sk "$path" 2>/dev/null | awk '{print $1}')"; kb="${kb:-0}"; fi
            if [[ "$cls" == SAFE ]]; then
              n_safe=$((n_safe + 1)); safe_kb=$((safe_kb + kb))
              if (( apply )); then
                if [[ "$reason" == merged* ]] && ! archive_notes "$path" "$repo"; then
                  printf 'KEPT     could not archive data-scratch notes of %s\n' "$path"
                elif git -C "$repo" worktree remove "$path" >/dev/null 2>&1; then
                  log_removal worktree $((kb * 1024)) "$path" "$reason; branch ${branch:-none}"
                  case "$reason" in merged*) git -C "$repo" branch -d "$branch" >/dev/null 2>&1 || git -C "$repo" branch -D "$branch" >/dev/null 2>&1 && true;; esac
                  printf 'REMOVED  %-10s %s  (%s)\n' "$(gb "$kb")" "$path" "$reason"
                else
                  printf 'KEPT     git refused to remove %s (it holds files git will not discard)\n' "$path"
                fi
              else
                printf 'would remove  %-10s %s  (%s)\n' "$(gb "$kb")" "$path" "$reason"
              fi
            else
              n_other=$((n_other + 1))
              printf '%-9s %-10s %s [%s] %s\n' "$cls" "$(gb "$kb")" "$path" "${branch:-no branch}" "$reason" >> "$other_f"
            fi
          fi
          path=""; branch="";;
      esac
    done < <(git -C "$repo" worktree list --porcelain; echo)
  done
  echo
  echo "Needs a person (never touched by this command):"
  sort "$other_f"; echo; awk '{c[$1]++} END {for (k in c) printf "  %s: %d\n", k, c[k]}' "$other_f"
  echo
  if (( apply )); then echo "Removed or kept: $n_safe safe worktrees ($(gb "$safe_kb")); $n_other left for a person. Log: $LOG"
  else echo "Dry run: $n_safe worktrees are safe to remove ($( ((sizes)) && gb "$safe_kb" || echo 'add --sizes for GB')); $n_other need a person. Add --apply to remove the safe ones."; fi
  rm -f -- "$other_f" ${arch_f:+"$arch_f"} ${live_f:+"$live_f"}
}

# ---------------------------------------------------------------- weights
assigned_text() {
  local f files="${MAIPAI_ASSIGNED_FILES:-}" out=""
  if [[ -z "$files" ]]; then
    files="$ORG/home/backend/src/lib/tiers.ts $ORG/home/backend/src/lib/modelCatalog.ts $ORG/stack/backend/src/lib/tiers.ts $ORG/stack/backend/src/lib/partDefs.ts $ORG/stack/backend/src/rows/partDefs.json"
    for f in "$LIVE"/backend/src/lib/tiers.ts "$LIVE"/backend/src/lib/modelCatalog.ts "$LIVE"/stack/backend/src/lib/tiers.ts "$LIVE"/stack/backend/src/lib/partDefs.ts "$LIVE"/stack/backend/src/rows/partDefs.json; do files="$files $f"; done
  fi
  for f in $files; do [[ -r "$f" ]] && out+="$(tr 'A-Z' 'a-z' < "$f")"$'\n'; done
  printf '%s' "$out"
}

weight_roots() {
  local d
  for d in "$ORG"/*/data-scratch "$ORG"/wt/*/data-scratch "${MAIPAI_DISK_HOME:-$HOME}/video-bench" "$SCRATCH"; do [[ -d "$d" && ! -L "$d" ]] && echo "$d"; done
}

# experiment dir of a weight file: first folder under a data-scratch or scratch root
experiment_of() {
  local f="$1" root rest
  for root in "$ORG"/*/data-scratch "$ORG"/wt/*/data-scratch "$SCRATCH" "${MAIPAI_DISK_HOME:-$HOME}/video-bench"; do
    case "$f" in "$root"/*) rest="${f#"$root"/}"; echo "$root/${rest%%/*}"; return;; esac
  done
  dirname "$f"
}

cmd_weights() {
  local apply=0 min_mb=500 older=3
  while (( $# )); do case "$1" in
    --apply) apply=1;; --min-mb) min_mb="${2:-500}"; shift;; --older-days) older="${2:-3}"; shift;;
    *) echo "weights: unknown option $1" >&2; return 2;; esac; shift; done
  local text roots root f kb stem base exp why n=0 total=0 removed=0 mtime age
  text="$(assigned_text)"
  [[ -n "$text" ]] || { echo "weights: cannot read any source naming the assigned models (tiers.ts, partDefs.ts, modelCatalog.ts); refusing to propose deletions." >&2; return 4; }
  echo "Model weights >= ${min_mb} MB that no tier, part definition or catalog entry names:"
  while IFS= read -r root; do
    while IFS= read -r f; do
      [[ -n "$f" ]] || continue
      case "$f" in "$LIVE"/*) continue;; esac
      base="$(basename "$f")"; stem="${base%.*}"
      # assigned if the file name, its stem, or its folder name appears in an assigned source
      if printf '%s' "$text" | grep -qiwF -- "$(printf '%s' "$stem" | tr 'A-Z' 'a-z')" || printf '%s' "$text" | grep -qiwF -- "$(basename "$(dirname "$f")" | tr 'A-Z' 'a-z')"; then
        printf '  assigned  (kept)  %s\n' "$f"; continue
      fi
      kb=$(( $(stat -f %z "$f" 2>/dev/null || echo 0) / 1024 ))
      exp="$(experiment_of "$f")"; mtime="$(stat -f %m "$f")"; age=$(( ($(now) - mtime) / 86400 ))
      why=""
      if [[ -f "$exp/RESULTS.md" ]]; then why="experiment finished (RESULTS.md present)"
      elif [[ "$f" == "$SCRATCH"/* ]] && (( age >= older )); then why="scratch root, untouched ${age} days"; fi
      n=$((n + 1)); total=$((total + kb))
      if [[ -n "$why" ]] && (( age >= older )); then
        if (( apply )); then
          if lsof -- "$f" >/dev/null 2>&1; then printf '  KEPT      %-10s %s (open by a process)\n' "$(gb "$kb")" "$f"
          else rm -f -- "$f" && { removed=$((removed + kb)); log_removal weight $((kb * 1024)) "$f" "$why"; printf '  REMOVED   %-10s %s (%s)\n' "$(gb "$kb")" "$f" "$why"; }
          fi
        else printf '  would remove %-10s %s (%s)\n' "$(gb "$kb")" "$f" "$why"; fi
      else
        printf '  keep for now %-10s %s (%s)\n' "$(gb "$kb")" "$f" "${why:+younger than $older days}${why:-experiment not marked finished: add RESULTS.md when done}"
      fi
    done < <(find "$root" -type f -size +"${min_mb}"M 2>/dev/null | grep -E "\.(${WEIGHT_EXT})$" | grep -vE "/(site-packages|venv|\.venv|node_modules)/" | head -500)
  done < <(weight_roots)
  echo
  echo "$n unassigned weight files, $(gb "$total") in all$( ((apply)) && echo "; removed $(gb "$removed"). Log: $LOG" )."
}

cmd_sweep() {
  ACTIVE_SECS="${MAIPAI_DISK_SWEEP_IDLE_SECS:-86400}"
  cmd_worktrees --merged-only --wt-only "$@"
}

# The archived-session job runs every 15 minutes and is already loaded, so the sweep rides on it instead of a job of its own.
sweep_if_due() {
  local stamp="$(dirname "$LOG")/sweep.stamp" last
  last="$(stat -f %m "$stamp" 2>/dev/null || echo 0)"
  (( $(now) - last >= ${MAIPAI_DISK_SWEEP_EVERY_SECS:-21600} )) || return 0
  mkdir -p "$(dirname "$stamp")" && touch "$stamp"
  echo "Scheduled sweep:"; cmd_sweep --apply
}

# ---------------------------------------------------------------- ESP-IDF build output
# true when nothing inside <dir> changed in <days> days
stale() { [[ -z "$(find "$1" -mtime "-${2}d" -print 2>/dev/null | head -1)" ]]; }

cmd_esp() {
  local apply=0 older=14 d parent base kb total=0 n=0 cwds
  while (( $# )); do case "$1" in
    --apply) apply=1;; --older-days) older="${2:-14}"; shift;;
    *) echo "esp: unknown option $1" >&2; return 2;; esac; shift; done
  [[ -d "$ESP" ]] || { echo "esp: no $ESP"; return 0; }
  cwds="$(lsof -d cwd -Fn 2>/dev/null)" || { echo "esp: lsof failed, cannot rule out a running build; nothing proposed" >&2; return 4; }
  cwds="$(printf '%s\n' "$cwds" | sed -n 's/^n//p')"
  echo "ESP-IDF build folders and managed_components under $ESP untouched for ${older} days (idf.py rebuilds both):"
  while IFS= read -r d; do
    parent="$(dirname "$d")"; base="$(basename "$d")"
    case "$d" in "$LIVE"/*) continue;; esac
    if [[ "$base" == managed_components ]]; then
      [[ -f "$parent/dependencies.lock" || -f "$parent/main/idf_component.yml" || -f "$parent/idf_component.yml" ]] || continue
    else
      [[ -f "$d/CMakeCache.txt" || -f "$d/build.ninja" || -f "$d/flasher_args.json" ]] || continue
    fi
    [[ -z "$(git -C "$parent" ls-files -- "$base" 2>/dev/null | head -1)" ]] || continue
    stale "$d" "$older" || continue
    printf '%s\n' "$cwds" | WT_P="$(cd "$parent" && pwd -P)" awk '{p=ENVIRON["WT_P"]; if ($0==p || index($0, p "/")==1) f=1} END {exit !f}' && continue
    kb="$(du -sk "$d" 2>/dev/null | awk '{print $1}')"; kb="${kb:-0}"; n=$((n + 1)); total=$((total + kb))
    if (( apply )); then
      rm -rf -- "$d" && { log_removal esp-build $((kb * 1024)) "$d" "untouched ${older} days"; printf '  REMOVED       %-10s %s\n' "$(gb "$kb")" "$d"; }
    else printf '  would remove  %-10s %s\n' "$(gb "$kb")" "$d"; fi
  done < <(find "$ESP" -maxdepth 7 \( -path "$ESP/esp-idf*" -o -path "$ESP/stackchan-backups" -o -name .git \) -prune -o -type d \( -name build -o -name 'build-*' -o -name 'build_*' -o -name managed_components \) -prune -print 2>/dev/null)
  echo "  $n folders, $(gb "$total")$( ((apply)) && echo " removed. Log: $LOG" || echo '. Add --apply to remove them.')"
}

# ---------------------------------------------------------------- abandoned experiments, orphaned dev servers (report only)
cmd_experiments() {
  local older=14 root e kb cwds n=0 total=0 list="" seen="" real="" min_kb=$(( ${MAIPAI_ABANDONED_MIN_MB:-100} * 1024 ))
  while (( $# )); do case "$1" in
    --older-days) older="${2:-14}"; shift;;
    *) echo "experiments: unknown option $1" >&2; return 2;; esac; shift; done
  cwds="$(lsof -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
  echo "Abandoned experiment folders (no RESULTS.md, nothing written for ${older} days; report only):"
  for root in "$ORG"/*/data-scratch "$ORG"/wt/*/data-scratch "$SCRATCH"; do
    [[ -d "$root" && ! -L "$root" ]] || continue
    for e in "$root"/*/; do
      e="${e%/}"; [[ -d "$e" && ! -L "$e" ]] || continue
      case "$(basename "$e")" in reports|bin|runs|jobs|ship|backups) continue;; esac
      real="$(cd "$e" && pwd -P)"
      case "$seen" in *"|$real|"*) continue;; esac   # a sibling checkout reached through a symlink
      seen+="|$real|"
      [[ ! -f "$e/RESULTS.md" ]] && stale "$e" "$older" || continue
      printf '%s\n' "$cwds" | WT_P="$real" awk '{p=ENVIRON["WT_P"]; if ($0==p || index($0, p "/")==1) f=1} END {exit !f}' && continue
      kb="$(du -sk "$e" 2>/dev/null | awk '{print $1}')"; kb="${kb:-0}"
      (( kb >= min_kb )) || continue
      n=$((n + 1)); total=$((total + kb)); list+="$kb"$'\t'"$e"$'\n'
    done
  done
  printf '%s' "$list" | sort -rn | head -20 | awk -F'\t' '{ printf "  abandoned  %8.1f GB  %s\n", $1/1048576, $2 }'
  echo "  $n abandoned folders of $((min_kb / 1024)) MB or more, $(gb "$total") (largest 20 shown)."
}

cmd_devservers() {
  local pid ppid etime cmd n=0
  echo "Processes holding the uv cache lock ($UV_CACHE/.lock; a held lock blocks uv cache clean and prune):"
  for pid in $(lsof -t -- "$UV_CACHE/.lock" 2>/dev/null); do
    read -r ppid etime cmd < <(ps -o ppid=,etime=,command= -p "$pid") || continue
    n=$((n + 1))
    if [[ "$ppid" == 1 ]]; then printf '  orphaned  pid %s, up %s: %.160s\n' "$pid" "$etime" "$cmd"
    else printf '  in use    pid %s, up %s (parent %s): %.160s\n' "$pid" "$etime" "$ppid" "$cmd"; fi
  done
  echo "  $n holders. \"orphaned\" means its parent is gone (or it is a launchd service): check, then kill that pid."
}

# ---------------------------------------------------------------- report
sizeline() { local kb; kb="$(du -sk "$1" 2>/dev/null | awk '{print $1}')"; [[ -n "$kb" ]] && printf '  %12s  %s\n' "$(gb "$kb")" "$1"; }

cmd_report() {
  read -r pct free total < <(volume)
  echo "Volume: ${pct}% used, $(gb "$free") free of $(gb "$total") (warn at ${WARN_PCT}% or under ${WARN_FREE_GB} GB free)"
  cmd_check >/dev/null; local rc=$?
  echo
  echo "1. Worktrees (dry run classification, GB per class; clone-shared node_modules make du overcount):"
  cmd_worktrees --sizes 2>&1 | grep -E '^(would remove|Dry run|Needs|[A-Z]{3,9} +[0-9.]+ GB)' | awk '
    /^would remove/ { c["SAFE"]++; next } /^Dry run/ { print "  " $0; next }
    /^(DIRTY|UNPUSHED|ACTIVE|PROTECTED|ODD)/ { c[$1]++; s[$1]+=$2 }
    END { for (k in c) printf "  %-10s %d worktrees\n", k, c[k] }'
  echo
  echo "2. Experiment folders in data-scratch (largest first; RESULTS.md means finished):"
  for d in "$ORG"/*/data-scratch; do [[ -d "$d" ]] && for e in "$d"/*/; do [[ -d "$e" ]] && { kb="$(du -sk "$e" 2>/dev/null | awk '{print $1}')"; printf '%s\t%s\t%s\n' "$kb" "$e" "$([[ -f "${e}RESULTS.md" ]] && echo finished || echo open)"; }; done; done \
    | sort -rn | head -8 | awk -F'\t' '{ printf "  %12.1f GB  %s [%s]\n", $1/1048576, $2, $3 }'
  echo
  echo "3. Model weights outside the product (see: disk-keeper.sh weights) and the scratch root $SCRATCH (cap ${CAP_GB} GB):"
  sizeline "$SCRATCH"
  [[ -d "$SCRATCH" ]] && { local skb; skb="$(du -sk "$SCRATCH" | awk '{print $1}')"; (( skb / 1048576 > CAP_GB )) && echo "  OVER CAP: delete finished experiments' weights."; }
  echo
  echo "4. Caches:"; for d in "$HOME/.cache/huggingface" "$HOME/.bun/install/cache" "$HOME/Library/Caches" "$HOME/.cache"; do [[ -e "$d" ]] && sizeline "$d"; done
  echo
  echo "5. Build dirs:"; for d in "$HOME/Library/Developer/Xcode/DerivedData" "$HOME/Library/Developer/CoreSimulator"; do [[ -e "$d" ]] && sizeline "$d"; done
  echo
  echo "6. Run dirs and session state:"; for d in "$ORG/home/data" "$ORG/home/backups" "$HOME/.claude/projects" "$HOME/Library/Application Support/Claude" /private/tmp/claude-501 "$ORG/home/data-scratch/jobs"; do [[ -e "$d" ]] && sizeline "$d"; done
  echo
  echo "7. ESP-IDF build output (dry run; see: disk-keeper.sh esp):"; cmd_esp | tail -1
  echo
  cmd_experiments
  echo
  cmd_devservers
  echo
  if (( rc == 3 )); then echo "WARNING: past the threshold. Next: worktrees --apply (safe ones), weights --apply (finished experiments)."; else echo "Below the threshold."; fi
  return $rc
}

case "${1:-}" in
  check) cmd_check;;
  report) cmd_report;;
  worktrees) shift; cmd_worktrees "$@"; rc=$?
    case " $* " in *" --archived "*) case " $* " in *" --apply "*) sweep_if_due;; esac;; esac
    exit $rc;;
  weights) shift; cmd_weights "$@";;
  sweep) shift; cmd_sweep "$@";;
  esp) shift; cmd_esp "$@";;
  experiments) shift; cmd_experiments "$@";;
  devservers) cmd_devservers;;
  *) sed -n 2,23p "$0" | sed 's/^# \{0,1\}//'; exit 2;;
esac
