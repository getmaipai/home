#!/usr/bin/env bash
# RED-FIXER-01 (PREP-39, 2026-12-30): when the watcher finds main red it starts this by itself. One fixer at a time. In its own worktree it
# tries the local coder (pi-lane), then Codex (api-worker's model only when Codex is unavailable), judges the diff HERE, reruns the failing
# files, lands through land.sh and records the result. After two failed attempts it reverts the culprit, or raises one line when a revert is
# unsafe. It never ships, never skips or deletes a test, never edits a protected file or grows an allowlist or baseline.
#   bash scripts/red-fixer.sh run <red sha>    what watcher.sh starts
#   bash scripts/red-fixer.sh status           what pipeline.sh status prints
# Off switch: touch <watch data>/fixer/OFF.
set -euo pipefail
umask 077
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
common="$(git rev-parse --git-common-dir 2>/dev/null)" || { echo "red-fixer.sh: run this inside a Home checkout." >&2; exit 1; }
[[ "$common" = /* ]] || common="$(cd "$(dirname "$common")" && pwd -P)/$(basename "$common")"
main="$(cd "$(dirname "$common")" && pwd -P)"
watch="${MAIPAI_WATCH_DATA:-$main/data-scratch/watch}"
data="$watch/fixer"; lock="$data/lock"
mkdir -p "$data"
for lib in "$here/gitnet.sh" "$here/lib/gitnet.sh"; do [[ ! -f "$lib" ]] || { source "$lib"; break; }; done
declare -F bounded_run >/dev/null || bounded_run() { shift 2; "$@"; }

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
note() { echo "$(now) $*" >>"$data/fixer.log"; echo "red-fixer: $*"; }
result() { python3 - "$data/results.jsonl" "$1" "$2" "$3" "$(now)" <<'PY'
import json, sys
path, sha, res, detail, ts = sys.argv[1:]
open(path, "a").write(json.dumps(dict(ts=ts, sha=sha, result=res, detail=detail)) + "\n")
PY
}
raise_line() { # $1 sha, $2 files, $3 why: the one line the coordinator reads (pipeline.sh status prints it)
  printf -- '- %s NEEDS A PERSON: main red at %s (%s): %s\n' "$(now)" "${1:0:7}" "$2" "$3" >>"$data/needs-coordinator.md"
  result "$1" raised "$3"; note "raised for the coordinator: $3"
}

holder() { local p; p="$(cat "$lock/pid" 2>/dev/null || true)"; [[ "$p" =~ ^[0-9]+$ ]] && kill -0 "$p" 2>/dev/null && echo "$p"; }
status() {
  if [[ -f "$data/OFF" ]]; then echo "fixer: off ($data/OFF)"
  elif holder >/dev/null; then echo "fixer: running (pid $(holder)): $(cat "$lock/doing" 2>/dev/null || echo starting)"
  else echo "fixer: idle$(tail -n 1 "$data/results.jsonl" 2>/dev/null | python3 -c 'import json,sys
try: r=json.loads(sys.stdin.read()); print("; last: %s %s at %s" % (r["result"], r["sha"][:7], r["ts"]))
except Exception: print("")')"
  fi
  [[ ! -s "$data/needs-coordinator.md" ]] || tail -n 3 "$data/needs-coordinator.md"
}
take_lock() {
  if mkdir "$lock" 2>/dev/null; then echo "$$" >"$lock/pid"; return 0; fi
  holder >/dev/null && return 1
  rm -rf "$lock"; mkdir "$lock" 2>/dev/null || return 1; echo "$$" >"$lock/pid"
}

# Files the fixer may never change. Safety, child, auth and credential files stay a report; so do the gates, the pipeline and every
# allowlist, baseline or test configuration (growing one hides a failure).
protected_re='^docs/design/RULES\.md$|(^|/)\.claude/|^scripts/(check|wt|land|lander|watcher|ship|rush-ship|red-fixer|verify|test-changed)\.sh$|^scripts/(quick-verdict\.ts|test-changed\.map)$|^scripts/(gate|hooks)/|[Ss]afety|[Cc]hild|[Tt]een|[Cc]onsent|[Aa]uth|[Cc]redential|[Ss]ecret|[Aa]dult[Ll]ock|[Aa]ge[Bb]and|contentPolicy|toolGates|[Ss]ession\.ts$|totp|passkey|apiKeys|quickConnect|setupLocalOnly|routes/(setup|grants)'
hides_re='allow|baseline|known-red|verify-known|flakes|ratchet|bunfig|tsconfig|eslint|test-changed\.map|\.snap$'
pins_re='(^|/)(package\.json|bun\.lock|bun\.lockb|deno\.lock)$|db/migrations/|(^|/)pins?(\.|/)'
is_test() { [[ "$1" =~ \.(test|spec)\.[a-z]+$ || "$1" =~ (^|/)(tests|__tests__)/ ]]; }

# An existing test may only change to WAIT for its event: every removed line comes back unchanged (indentation aside) unless it is a wait
# that asserts nothing, and no added line can skip, narrow, swallow or comment out a check.
test_diff_ok() { # $1 worktree, $2 base, $3 file
  git -C "$1" diff --cached -U0 "$2" -- "$3" | python3 -c '
import re, sys, collections
gone, new = [], []
for l in sys.stdin.read().splitlines():
    if l.startswith(("---", "+++")): continue
    if l.startswith("-"): gone.append(l[1:].strip())
    elif l.startswith("+"): new.append(l[1:].strip())
bad = re.compile(r"\.(skip|only|todo|failing|skipIf|todoIf|if)\b|\bx(it|test|describe)\(|\bretry\b|\bcatch\b|^if\s*\(|\breturn\b\s*;?$|/\*|\*/|^//.*(expect|assert)|setDefaultTimeout")
if any(bad.search(l) for l in new): sys.exit(1)
have = collections.Counter(new)
wait = re.compile(r"sleep|setTimeout|setImmediate|waitFor|tick\(|flush|new Promise|Bun\.sleep")
for l in gone:
    if not l or l.startswith("import "): continue
    if have[l] > 0: have[l] -= 1; continue
    if wait.search(l) and not re.search(r"expect|assert", l): continue
    sys.exit(1)
'
}

stage_all() { # stage every change by file name
  local f
  while IFS= read -r -d '' f; do git -C "$1" add -A -- "${f:3}"; done < <(git -C "$1" status --porcelain -z --no-renames)
}
judge() { # $1 worktree, $2 base; prints why the proposal is not acceptable, or nothing
  local wt="$1" base="$2" st f why=""
  stage_all "$wt"
  [[ -n "$(git -C "$wt" diff --cached --name-only "$base")" ]] || { echo "no change proposed"; return 0; }
  while IFS=$'\t' read -r st f; do
    if [[ "$f" =~ $protected_re ]]; then why+="$f is protected; "
    elif [[ "$f" =~ $hides_re ]]; then why+="$f is an allowlist, baseline or test configuration; "
    elif is_test "$f" && [[ "$st" == D ]]; then why+="$f is a deleted test; "
    elif is_test "$f" && [[ "$st" != A ]] && ! test_diff_ok "$wt" "$base" "$f"; then why+="$f weakens an existing test; "
    fi
  done < <(git -C "$wt" diff --cached --name-status --no-renames "$base")
  printf '%s' "$why"
}

test_command() { # one script that runs every failing file
  if [[ -n "${MAIPAI_REDFIX_TEST_CMD:-}" ]]; then printf '%s\n' "$MAIPAI_REDFIX_TEST_CMD"; return 0; fi
  echo 'rc=0' # every file runs: a coder must see all the failures, not only the first
  local f
  for f in $1; do
    case "$f" in
      backend/*|frontend/*) printf '(cd %q && bun test --timeout 20000 %q) || rc=1\n' "${f%%/*}" "./${f#*/}" ;;
      scripts/*) printf 'bun test --timeout 20000 %q || rc=1\n' "./$f" ;;
      post-landing-check) echo 'bash scripts/check.sh --pre || rc=1' ;;
      *) echo 'rc=1' ;;
    esac
  done
  echo 'exit $rc'
}
# pi-lane refuses an unscoped run in a repo this size: it gets the culprit's source files and the failing tests (the judge still guards them).
edit_files() { # $1 worktree, $2 culprit, $3 failing files
  local f
  { [[ -z "$2" ]] || git -C "$1" diff --name-only --no-renames "$2^" "$2" 2>/dev/null | grep -E '\.(ts|tsx|js|mjs|sh|py|json|css)$' || true
    printf '%s\n' $3; } | while IFS= read -r f; do
    [[ -f "$1/$f" && ! "$f" =~ $protected_re && ! "$f" =~ $hides_re && ! "$f" =~ $pins_re && " $3 " != *" $f "* ]] && echo "$f" || true
  done | head -n 8
  for f in $3; do [[ -f "$1/$f" && ! "$f" =~ $protected_re ]] && echo "$f" || true; done
}
passes() { (cd "$1" && bounded_run "${MAIPAI_REDFIX_TEST_SECONDS:-900}" "fixer test run" nice -n 10 bash "$2") >>"$3" 2>&1; }

lane_out() { # is this paid lane marked out in the budget file?
  python3 - "${BUDGET_FILE:-$HOME/.claude/budget.json}" "$1" <<'PY'
import datetime, json, sys
try:
    u = json.load(open(sys.argv[1]))[sys.argv[2]]["out_until"].replace("Z", "+00:00")
    d = datetime.datetime.fromisoformat(u)
    if d.tzinfo is None: d = d.replace(tzinfo=datetime.timezone.utc)
    sys.exit(0 if d > datetime.datetime.now(datetime.timezone.utc) else 1)
except Exception: sys.exit(1)
PY
}
# Run one coder in the worktree. Exit 75 means the lane was not available, so it does not count as an attempt.
coder() { # $1 lane, $2 worktree, $3 brief, $4 test script, $5 log, $6 sha
  local lane="$1" wt="$2" brief="$3" script="$4" log="$5" t="${MAIPAI_REDFIX_CODER_SECONDS:-2400}" var rc=0 lease="RED-${6:0:7}"
  case "$lane" in local) var="${MAIPAI_REDFIX_LOCAL_CMD:-}" ;; codex) var="${MAIPAI_REDFIX_CODEX_CMD:-}" ;; api) var="${MAIPAI_REDFIX_API_CMD:-}" ;; esac
  if [[ -n "$var" ]]; then (cd "$wt" && bounded_run "$t" "fixer $lane coder" bash -c "$var") >"$log" 2>&1 || rc=$?; return $rc; fi
  case "$lane" in
    local)
      command -v pi-lane >/dev/null || return 75
      local -a edit=(); local e
      while IFS= read -r e; do [[ -n "$e" ]] && edit+=("$e"); done <"$wt/data-scratch/redfix-edit.txt"
      (( ${#edit[@]} )) || return 75
      if command -v coord >/dev/null; then coord lane take studio "$lease" >/dev/null 2>&1 || return 75; fi
      # Never Max: it takes the live hub's big model away from whoever is using it.
      (cd "$wt" && PI_LANE_MODEL=maipai-coder PI_LANE_FALLBACK=0 bounded_run "$((t + 600))" "fixer local coder" \
        pi-lane run --worktree "$wt" --brief "$brief" --test "bash $script" --edit "${edit[@]}" --timeout "$t" --name "redfix-${6:0:7}") >"$log" 2>&1 || rc=$?
      ! command -v coord >/dev/null || coord lane free studio "$lease" >/dev/null 2>&1 || true
      grep -qE '^(REFUSED|BLOCKED|ENV)' "$log" && return 75 ;;
    codex)
      command -v codex-luna-low >/dev/null || return 75
      lane_out codex && return 75
      (cd "$wt" && bounded_run "$t" "fixer Codex coder" codex-luna-low exec -s workspace-write -C "$wt" - <"$brief") >"$log" 2>&1 || rc=$?
      (( rc == 0 || rc == 124 )) || rc=75 ;;
    api)
      command -v opencode-api >/dev/null || return 75
      lane_out api && return 75
      (cd "$wt" && bounded_run "$t" "fixer API coder" opencode-api run -m anthropic/claude-sonnet-5-5 "$(cat "$brief")") >"$log" 2>&1 || rc=$?
      (( rc == 0 || rc == 124 )) || rc=75 ;;
  esac
  return $rc
}

make_worktree() {
  if [[ -n "${MAIPAI_REDFIX_WORKTREE_CMD:-}" ]]; then bash -c "$MAIPAI_REDFIX_WORKTREE_CMD" | tail -n 1; return; fi
  (cd "$main" && bounded_run 900 "fixer worktree" bash scripts/wt.sh start "redfix-${1:0:7}") 2>>"$data/fixer.log" | tail -n 1
}
land() { # $1 worktree, $2 log
  local cmd="${MAIPAI_REDFIX_LAND_CMD:-bash scripts/land.sh}"
  (cd "$1" && bounded_run "${MAIPAI_REDFIX_LAND_SECONDS:-3600}" "fixer landing" bash -c "$cmd") >>"$2" 2>&1
}
commit() { git -C "$1" commit -q -m "$2

Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>"; }

revert_unsafe() { # $1 worktree, $2 culprit, $3 failing files; prints why, or nothing
  local wt="$1" culprit="$2" st f
  git -C "$wt" cat-file -e "$culprit^{commit}" 2>/dev/null && git -C "$wt" merge-base --is-ancestor "$culprit" HEAD || { echo "the culprit is not on this main"; return 0; }
  git -C "$wt" rev-parse -q --verify "$culprit^2" >/dev/null && { echo "the culprit is a merge"; return 0; }
  while IFS=$'\t' read -r st f; do
    if [[ "$f" =~ $pins_re ]]; then echo "the culprit changes a pin or a migration ($f)"; return 0; fi
    if [[ "$f" =~ $protected_re ]]; then echo "the culprit changes a protected file ($f)"; return 0; fi
    if is_test "$f" && [[ "$st" == A ]]; then echo "reverting would delete a test ($f)"; return 0; fi
    if [[ " $3 " == *" $f "* ]]; then echo "reverting would change the failing test itself ($f)"; return 0; fi
  done < <(git -C "$wt" diff --name-status --no-renames "$culprit^" "$culprit")
}

# FAST-TIER-05: the second cheap proof, before any coder. Returns 1 only when the culprit is disproved: it was reverted cleanly here and
# every failing file still fails. A culprit that cannot be reverted safely proves nothing either way, so the coder still runs.
culprit_explains() { # $1 worktree, $2 base, $3 culprit, $4 failing files, $5 log dir
  local wt="$1" f ok=1
  [[ -n "$3" && -z "$(revert_unsafe "$wt" "$3" "$4")" ]] || return 0
  if git -C "$wt" revert --no-commit "$3" >>"$5/proof.log" 2>&1; then
    ok=0
    for f in $4; do
      test_command "$f" >"$wt/data-scratch/redfix-proof.sh"
      if passes "$wt" "$wt/data-scratch/redfix-proof.sh" "$5/proof.log"; then ok=1; break; fi
    done
  fi
  git -C "$wt" revert --quit >/dev/null 2>&1 || true
  git -C "$wt" reset -q --hard "$2"; git -C "$wt" clean -qfd
  (( ok ))
}

fix_one() { # $1 red sha
  local sha="$1" report="$watch/reds/$1.md" files culprit sig green dir wt="" base lane rc why attempts=0 tried=""
  [[ -f "$report" ]] || { note "no red note for ${sha:0:7}; nothing to do"; return 0; }
  files="$(sed -n 's/^- Failing files: //p' "$report" | head -n 1)"
  culprit="$(sed -n 's/^- Culprit: `\([0-9a-f]*\)`.*/\1/p' "$report" | head -n 1)"
  [[ -n "$files" && "$files" != unknown ]] || { raise_line "$sha" unknown "the red note names no failing file"; return 0; }
  green="$(cat "$watch/last-green" 2>/dev/null || echo none)"
  sig="$(printf '%s' "$files" | tr ' ' '\n' | sort | cksum | cut -d' ' -f1)"
  mkdir -p "$data/tried" "$data/$sha"; dir="$data/$sha"
  # The same failing files since the same green are one red, however many commits landed on top of it.
  if [[ "$(cat "$data/tried/$sig" 2>/dev/null || true)" == "$green" ]]; then note "${sha:0:7}: this red was already worked on since the last green"; return 0; fi
  printf '%s: making a worktree\n' "${sha:0:7}" >"$lock/doing"
  wt="$(make_worktree "$sha" || true)"
  [[ -n "$wt" && -d "$wt" ]] || { raise_line "$sha" "$files" "could not make a worktree (see $data/fixer.log)"; return 0; }
  base="$(git -C "$wt" rev-parse HEAD)"
  mkdir -p "$wt/data-scratch"; test_command "$files" >"$wt/data-scratch/redfix-test.sh"
  # data-scratch is ignored in the real repo; this keeps the fixer's own script out of the diff everywhere.
  grep -qx 'data-scratch/' "$(git -C "$wt" rev-parse --git-path info/exclude)" 2>/dev/null || { local ex; ex="$(git -C "$wt" rev-parse --git-path info/exclude)"; [[ "$ex" = /* ]] || ex="$wt/$ex"; mkdir -p "$(dirname "$ex")"; echo 'data-scratch/' >>"$ex"; }
  if passes "$wt" "$wt/data-scratch/redfix-test.sh" "$dir/baseline.log"; then
    result "$sha" already-green "the failing files pass at ${base:0:7}"; note "${sha:0:7}: the failing files already pass at ${base:0:7}"; remove_wt "$wt"; return 0
  fi
  printf '%s: checking that reverting the culprit turns a failing file green\n' "${sha:0:7}" >"$lock/doing"
  if ! culprit_explains "$wt" "$base" "$culprit" "$files" "$dir"; then
    echo "$green" >"$data/tried/$sig"
    raise_line "$sha" "$files" "reverting ${culprit:0:7} does not turn any failing file green, so no coder was started (log $dir/proof.log)"
    remove_wt "$wt"; return 0
  fi
  { printf 'main of MaiPai Home is red. Fix it with the smallest change in this worktree only.\n\nFailing test files: %s\nCulprit commit: %s\nRun them with: bash data-scratch/redfix-test.sh\n\n' "$files" "${culprit:-unknown}"
    printf 'Rules, checked by a script after you finish; a change that breaks one is thrown away:\n- Fix the source. Never skip, delete or weaken a test or an assertion. A test that only fails under load is changed to wait for its event, nothing else.\n- Never edit docs/design/RULES.md, any safety, child, auth, consent or credential file, the gate or pipeline scripts, an allowlist or baseline, a config, package.json or a lockfile.\n- Do not commit, push, land or ship.\n\nThe watcher report follows.\n\n'
    head -c 16000 "$report"; } >"$wt/data-scratch/redfix-brief.md"
  cp "$wt/data-scratch/redfix-brief.md" "$dir/brief.md"
  edit_files "$wt" "$culprit" "$files" >"$wt/data-scratch/redfix-edit.txt"
  for lane in local codex api; do
    [[ "$lane" != api || "$tried" != *codex* ]] || continue
    (( attempts < 2 )) || break
    printf '%s: %s coder on %s\n' "${sha:0:7}" "$lane" "$files" >"$lock/doing"
    note "${sha:0:7}: trying the $lane coder"
    rc=0; coder "$lane" "$wt" "$wt/data-scratch/redfix-brief.md" "$wt/data-scratch/redfix-test.sh" "$dir/$lane.log" "$sha" || rc=$?
    if (( rc == 75 )); then note "${sha:0:7}: the $lane coder was not available"; continue; fi
    tried+=" $lane"; attempts=$((attempts + 1))
    test_command "$files" >"$wt/data-scratch/redfix-test.sh" # the coder cannot change what is rerun
    why="$(judge "$wt" "$base")"
    git -C "$wt" diff --cached "$base" >"$dir/$lane.diff" 2>/dev/null || true
    if [[ -z "$why" ]] && ! passes "$wt" "$wt/data-scratch/redfix-test.sh" "$dir/$lane-rerun.log"; then why="the failing files still fail"; fi
    if [[ -z "$why" ]]; then
      printf '%s: landing the %s fix\n' "${sha:0:7}" "$lane" >"$lock/doing"
      git -C "$wt" diff --cached --quiet || commit "$wt" "Fix red main ${sha:0:7}: $files (red fixer, $lane coder)"
      if land "$wt" "$dir/land.log"; then result "$sha" fixed "$lane coder, $(git -C "$wt" rev-parse --short HEAD)"; note "${sha:0:7}: fixed and landed ($lane)"
      else raise_line "$sha" "$files" "a fix passes the failing files but did not land (branch kept in $wt, log $dir/land.log)"; wt=""; fi
      echo "$green" >"$data/tried/$sig"; [[ -z "$wt" ]] || remove_wt "$wt"; return 0
    fi
    note "${sha:0:7}: $lane attempt rejected: $why"
    git -C "$wt" reset -q --hard "$base"; git -C "$wt" clean -qfd
  done
  echo "$green" >"$data/tried/$sig"
  if (( attempts < 2 )); then raise_line "$sha" "$files" "only $attempts coder attempt(s) could run and none fixed it (logs in $dir)"
  elif [[ -z "$culprit" ]]; then raise_line "$sha" "$files" "two attempts failed and no culprit commit is known"
  else
    why="$(revert_unsafe "$wt" "$culprit" "$files")"
    if [[ -z "$why" ]] && ! git -C "$wt" revert --no-commit "$culprit" >>"$dir/revert.log" 2>&1; then why="reverting ${culprit:0:7} conflicts"; fi
    if [[ -z "$why" ]] && ! passes "$wt" "$wt/data-scratch/redfix-test.sh" "$dir/revert-rerun.log"; then why="reverting ${culprit:0:7} does not make the failing files pass"; fi
    if [[ -z "$why" ]]; then
      commit "$wt" "Revert ${culprit:0:7}: it broke $files (red fixer, two fix attempts failed)"
      if land "$wt" "$dir/land.log"; then result "$sha" reverted "$culprit"; note "${sha:0:7}: reverted ${culprit:0:7} and landed"
      else raise_line "$sha" "$files" "the revert of ${culprit:0:7} did not land (branch kept in $wt)"; return 0; fi
    else raise_line "$sha" "$files" "two attempts failed and a revert is unsafe: $why"; fi
  fi
  remove_wt "$wt"
}
remove_wt() {
  local branch; branch="$(git -C "$1" symbolic-ref -q --short HEAD || true)"
  git -C "$main" worktree remove --force "$1" >/dev/null 2>&1 || true
  [[ -z "$branch" ]] || git -C "$main" branch -d "$branch" >/dev/null 2>&1 || true
}
newest_red() { # the newest recorded run, if it is red
  python3 - "$watch/runs.jsonl" <<'PY'
import json, sys
last = {}
try:
    for line in open(sys.argv[1]):
        try: r = json.loads(line)
        except Exception: continue
        if r.get("result") in ("green", "flaky", "red"): last = r
except OSError: pass
print(last.get("sha", "") if last.get("result") == "red" else "")
PY
}

run() {
  local sha="${1:?red sha}" seen=" " next
  [[ ! -f "$data/OFF" ]] || { note "off ($data/OFF)"; return 0; }
  take_lock || { note "another fixer is running; ${sha:0:7} is left to it"; return 0; }
  trap 'rm -rf "$lock"' EXIT
  # A red that arrived while this one was being worked on is taken next.
  while [[ -n "$sha" && "$seen" != *" $sha "* ]]; do
    seen+="$sha "
    fix_one "$sha" || note "${sha:0:7}: the fixer stopped on an error (see $data/fixer.log)"
    next="$(newest_red)"; sha="$next"
  done
}

case "${1:-status}" in
  run) run "${2:-}" ;;
  status) status ;;
  *) echo "usage: bash scripts/red-fixer.sh run <red sha> | status" >&2; exit 2 ;;
esac
