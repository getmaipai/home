#!/usr/bin/env bash
# MaiPai Home pre-commit gate. Checks the @maipai/core, @maipai/ui and
# @maipai/spec pins against getmaipai/commons, runs the backend's checks
# (including the settings registry drift check against commons/spec),
# then the frontend's, then the pinned @maipai/standards core. See
# docs/dev.md. @maipai/spec's own checks (lint, tests, codegen drift)
# run in commons's own check.sh, not here - this repo just pins a tag.
#
# GATE-SPEED-02 (a) (2026-09-22): under `full` scope, both suites' cost
# is already unavoidable - no narrower scope applies, unlike the
# backend-only or frontend-only cases, where the other suite's absence
# already does the narrowing GATE-SCOPE-01 exists for. That's the one
# case this runs the backend and frontend suites concurrently in their
# own subshells instead of serially, each leg's output buffered and
# printed whole once it finishes (never interleaved line by line), the
# worse of the two exit codes wins.
#
# Scoped gates (GATE-SCOPE-01, org CLAUDE.md "Verification" > "Scoped
# gates", owner's rule 2026-09-23): the gate decides which stages a
# change can possibly touch from the diff itself, not from a flag or a
# session's own judgment, so a frontend-only commit is never held behind
# the backend suite (or the reverse). --full always runs everything;
# --docs is kept only so an existing "docs commit" habit still works -
# if the diff actually reaches wider than docs, the computed (wider)
# scope runs instead and says so, rather than silently under-checking.
#
# --release (RELEASE-GATE-01, 2026-10-19): the release gate. When a clean,
# green full run from the last 4 hours covers every code change in this
# commit (scripts/gate/releaseGate.ts), it runs only the docs-scope checks
# for the changelog and docs; otherwise it runs the full gate.
# --pre sessions queue through the machine-wide heavy slot so concurrent
# sessions do not launch typechecks and lints together. The lander and
# watcher set GATE_HEAVY_HELD=1 themselves and never queue.
set -euo pipefail
cd "$(dirname "$0")/.."
# Every direct `bun test` below runs under the memory cap (stops a runaway test at 12 percent of RAM, 2 to 16 GB; MAIPAI_TEST_CAP=off disables).
CAPPED="$PWD/scripts/lib/capped.sh"; [ "${MAIPAI_TEST_CAP:-}" = off ] && CAPPED=""
GATE_COMMON_DIR="$(git rev-parse --git-common-dir)"
case "$GATE_COMMON_DIR" in /*) ;; *) GATE_COMMON_DIR="$(cd "$GATE_COMMON_DIR" && pwd)" ;; esac
GATE_HOME_ROOT="$(cd "$GATE_COMMON_DIR/.." && pwd)"
GATE_STATS_OUTPUT="${MAIPAI_GATE_STATS_OUTPUT:-$GATE_HOME_ROOT/data-scratch/gate-stats/runs.jsonl}"

# GATE-OLD-05: the frontend typecheck runs out of heap unless Node gets a bigger old space, so every tsc run here inherits it. A NODE_OPTIONS the caller already set wins; only the missing flag is added.
if [ -z "${NODE_OPTIONS:-}" ]; then
  export NODE_OPTIONS="--max-old-space-size=8192"
else
  case " ${NODE_OPTIONS} " in
    *" --max-old-space-size"*) ;;
    *) export NODE_OPTIONS="${NODE_OPTIONS} --max-old-space-size=8192" ;;
  esac
fi

FULL_FORCED=0
DOCS_REQUESTED=0
PRE_ONLY=0
BENCH_ONLY=0
RELEASE_REQUESTED=0
for arg in "$@"; do
  case "$arg" in
    --full) FULL_FORCED=1 ;;
    --docs) DOCS_REQUESTED=1 ;;
    --pre) PRE_ONLY=1 ;;
    --bench) BENCH_ONLY=1 ;;
    --release) RELEASE_REQUESTED=1 ;;
  esac
done

# A stale checkout is reported, never failed here (the lander and watcher run their own copies): scripts/fresh-check.sh.
if [ "$PRE_ONLY" = 1 ] && [ "${GATE_HEAVY_HELD:-0}" != 1 ]; then FRESH_NO_FETCH=1 bash scripts/fresh-check.sh || true; fi
GATE_LOCK="${MAIPAI_GATE_LOCK:-../.github/standards/bin/gate-lock.sh}"
if [ "$PRE_ONLY" = 1 ] && [ "${GATE_HEAVY_HELD:-0}" != 1 ]; then
  if [ -f "$GATE_LOCK" ]; then
    # The wrapper sets GATE_HEAVY_HELD=1 for the child once it holds a slot, so the child runs the preflight directly.
    # GATE-SPEED-06 (2027-01-01): a preflight waited minutes for one of three shared slots. It now has eight to pick from and no
    # load delay, so it starts at once; the wrapper still caps its memory. MAIPAI_GATE_SERIAL=1 keeps the old three-slot wait.
    if [ "${MAIPAI_GATE_SERIAL:-0}" != 1 ]; then export GATE_HEAVY_SLOTS="${MAIPAI_PRE_SLOTS:-8}" GATE_HEAVY_LOAD_WAIT_SECONDS=0; fi
    exec bash "$GATE_LOCK" heavy "home-pre-$$" -- bash scripts/check.sh --pre
  else
    echo "== preflight: gate-lock $GATE_LOCK is missing; running without the machine-wide heavy slot" >&2
  fi
fi

# GATE-FAST-01 (2026-10-16): the bench lane runs only the tests the flake
# ledger (scripts/gate/flakes.json "bench") keeps out of the gate: real
# network, wall-clock timing. On demand, no lock, one shard per workspace,
# MAIPAI_BENCH=1 so budget assertions written with test.skipIf run here.
if [ "$BENCH_ONLY" = 1 ]; then
  rc=0
  echo "== bench lane: backend"
  MAIPAI_BENCH=1 bun scripts/gate/shardTests.ts --dir backend --root tests --shards 1 --lane bench || rc=1
  echo "== bench lane: frontend"
  MAIPAI_BENCH=1 bun scripts/gate/shardTests.ts --dir frontend --root . --shards 1 --lane bench || rc=1
  echo "== bench lane: scripts"
  MAIPAI_BENCH=1 bun scripts/gate/shardTests.ts --dir scripts --root . --shards 1 --lane bench || rc=1
  # Gate files that keep a bench-only assertion (test.skipIf(!process.env.MAIPAI_BENCH)) run here too.
  for ws in backend frontend; do
    budget_files="$(grep -rlF --include='*.test.ts' --include='*.test.tsx' 'skipIf(!process.env.MAIPAI_BENCH)' "$ws" --exclude-dir=node_modules 2>/dev/null | sed "s#^$ws/##" || true)"
    [ -n "$budget_files" ] || continue
    echo "== bench lane: $ws bench-only assertions in gate files"
    # shellcheck disable=SC2086
    (cd "$ws" && MAIPAI_BENCH=1 ${CAPPED:+"$CAPPED" --} bun test $budget_files) || rc=1
  done
  [ "$rc" = 0 ] && echo "== bench lane passed" || echo "== bench lane FAILED (see above); these tests are not gate tests, fix or rewrite them offline"
  exit "$rc"
fi

GATE_START_EPOCH=$(date +%s)
GATE_STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
# RELEASE-GATE-01: a release reuses a green full run only when that run
# tested exactly a commit (no uncommitted or untracked files at the start,
# and HEAD unchanged at the end), so record the tree state now.
GATE_START_HEAD="$(git rev-parse HEAD 2>/dev/null || echo unknown)"
GATE_TREE_CLEAN=0
[ -z "$(git status --porcelain 2>/dev/null)" ] && GATE_TREE_CLEAN=1
GATE_STAGE_LOG="$(mktemp)"
GATE_FAILURE_LOG="$(mktemp)"
GATE_FIRST_RED=""
GATE_LOAD=""
GATE_LOCK_WAIT=0
GATE_RUN_KIND=gate
record_stage() {
  local now elapsed
  now=$(date +%s)
  if [ -n "${STAGE_T:-}" ]; then
    elapsed=$((now-STAGE_T))
    echo "   (${STAGE_NAME}: ${elapsed}s)" >&2
    printf '%s\t%s\n' "$STAGE_NAME" "$elapsed" >> "$GATE_STAGE_LOG"
  fi
}
stage() { record_stage; STAGE_T=$(date +%s); STAGE_NAME="$1"; echo "== $1"; }
stage_end() { record_stage; unset STAGE_T STAGE_NAME; }
record_failure() {
  local stage_name="${STAGE_NAME:-gate setup}"
  [ -n "$GATE_FIRST_RED" ] || GATE_FIRST_RED="$stage_name"
  printf 'fail\t%s\t%s\n' "$stage_name" "$1" >> "$GATE_FAILURE_LOG"
}
child_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    record_failure "$rc"
    record_stage
    tests_kill 2>/dev/null || true
  fi
  if [ -n "${GATE_CHILD_DONE:-}" ]; then : > "$GATE_CHILD_DONE"; fi
  exit "$rc"
}

# The run's one EXIT handler: bash keeps a single EXIT trap, so the scope
# temp files (compute_scope() below) and the full-gate lock (taken once
# the scope is known) both clean up here rather than one trap replacing
# the other. Subshells (the concurrent legs, every $(...)) never run it.
# A gate killed mid-run (a SIGTERM while it waits on the full scope's two
# legs) stops its own legs before freeing the lock: bash does not kill a
# background subshell when its parent exits, and a released lock with
# this run's bun test and vite build still going would let the next
# queued gate overlap them, the exact memory pressure the lock prevents
# (found in review). Only PIDs this run started are ever signalled.
SCOPE_CHANGED_FILE=""
SCOPE_IMPORTED_FILE=""
GATE_LOCK_LABEL=""
BACKEND_PID=""
FRONTEND_PID=""
GATE_LEG_DONE_DIR=""
descendants() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do echo "$c"; descendants "$c"; done; }
stop_tree() {
  local tree
  tree="$(descendants "$1")"
  kill "$1" $tree 2>/dev/null || true
}
on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ -z "$GATE_FIRST_RED" ] && [ ! -s "$GATE_FAILURE_LOG" ]; then record_failure "$rc"; fi
  record_stage
  tests_kill 2>/dev/null || true
  if [ -n "$BACKEND_PID" ]; then stop_tree "$BACKEND_PID"; fi
  if [ -n "$FRONTEND_PID" ]; then stop_tree "$FRONTEND_PID"; fi
  wait 2>/dev/null || true
  rm -f "$SCOPE_CHANGED_FILE" "$SCOPE_IMPORTED_FILE"
  [ -z "${SETTINGS_SCRATCH:-}" ] || rm -rf "$SETTINGS_SCRATCH"
  [ -z "$GATE_LEG_DONE_DIR" ] || rm -rf "$GATE_LEG_DONE_DIR"
  if [ -n "$GATE_LOCK_LABEL" ]; then
    bash "$GATE_LOCK" release "$GATE_LOCK_LABEL" >/dev/null 2>&1 || true
  fi
  if [ -n "${GATE_STATS_OUTPUT:-}" ]; then
    GATE_STATS_EXIT="$rc" GATE_STATS_START_EPOCH="$GATE_START_EPOCH" GATE_STATS_TS="$GATE_STARTED_AT" \
      GATE_STATS_WORKTREE="$(pwd -P)" GATE_STATS_SCOPE="${SCOPE:-unknown}" GATE_STATS_SCOPE_REASON="${SCOPE_WHY:-unknown}" \
      GATE_STATS_LOAD="$GATE_LOAD" GATE_STATS_LOCK_WAIT="$GATE_LOCK_WAIT" GATE_STATS_HEAD="$(git rev-parse HEAD 2>/dev/null || echo unknown)" \
      GATE_STATS_MERGE_BASE="${GATE_DIFF_BASE:-}" GATE_STATS_LANE="${GATE_LOCK_LABEL:-none}" GATE_STATS_KIND="$GATE_RUN_KIND" \
      GATE_STATS_CLEAN="$([ "$GATE_TREE_CLEAN" = 1 ] && [ "$(git rev-parse HEAD 2>/dev/null)" = "$GATE_START_HEAD" ] && echo 1 || echo 0)" \
      bun scripts/gate/stats.ts "$GATE_STATS_OUTPUT" "$GATE_STAGE_LOG" "$GATE_FAILURE_LOG" || echo "gate stats append failed" >&2
  fi
  rm -f "$GATE_STAGE_LOG" "$GATE_FAILURE_LOG"
}
trap on_exit EXIT

# --- Scope computation (before anything else can print, so it is
# genuinely the gate's first line) -----------------------------------
#
# The diff is the tracked working tree against the merge base with
# origin/main, not literally "the staged diff": this workflow stages
# and commits in one step, so at the moment check.sh actually runs
# there is usually nothing staged at all, and a staged-only read would
# fall back to "full" on every single run. Comparing the tracked
# working tree (committed + staged + unstaged, never untracked - see
# compute_scope()'s own note below) against the merge base covers
# everything the run's own tests will actually see, and is never
# narrower than "the staged diff" or "main...HEAD" would have been - a
# stale local base only ever widens the scope, never narrows it, so
# origin/main is preferred when it exists but main is a safe fallback
# in a checkout with no remote configured.
gate_diff_base() {
  # DUP-CHECK-01 (2026-11-12): the lander names the main it rebased on, so a landing is scoped to its own change even while GitHub's
  # main lags the landed main by a backup batch, and no second fetch runs.
  if [ -n "${MAIPAI_GATE_DIFF_BASE:-}" ]; then echo "$MAIPAI_GATE_DIFF_BASE"; return; fi
  # GATE-SPEED-01 (e): origin/main is only as fresh as the last fetch. A
  # stale ref makes the merge-base old, so commits other people already
  # pushed count as "this change" and can widen a docs diff to full (a
  # scripts/ or package.json file in them). One short best-effort fetch
  # (8 s cap, offline is fine) keeps the base current; set
  # MAIPAI_GATE_NO_FETCH=1 to skip it.
  if [ "${MAIPAI_GATE_NO_FETCH:-0}" != 1 ] && [ -z "${_GATE_FETCHED:-}" ]; then
    perl -e 'alarm 8; exec @ARGV' git fetch --quiet origin main >/dev/null 2>&1 || true
    _GATE_FETCHED=1
  fi
  if git rev-parse --verify origin/main >/dev/null 2>&1; then
    git merge-base HEAD origin/main
  elif git rev-parse --verify main >/dev/null 2>&1; then
    git merge-base HEAD main
  else
    echo ""
  fi
}

# The actual path-classification logic (which bucket each changed path
# falls into, the crosses-packages and frontend-imports-backend rules)
# lives in scripts/gateScope.ts, unit tested there with bun:test - bash
# string matching over dozens of path shapes is exactly the kind of
# thing that silently drifts wrong with no test suite proving it, and
# this script only ever proves "did it exit 0 today". check.sh's own
# job is just gathering the two file lists gateScope.ts needs (git is
# naturally a shell job) and reading its two-line result without ever
# eval-ing anything a file path could inject into.
SCOPE=""
SCOPE_WHY=""

compute_scope() {
  local base files=() f
  base="$(gate_diff_base)"
  GATE_DIFF_BASE="$base"

  # Tracked, changed files first - an untracked file never WIDENS this
  # (found live: another session's own stray output sitting in this
  # shared working tree, backend/scripts/bench/query-rewrite.ts,
  # widened a --docs run to backend and cost it the full four-minute
  # suite - only tracked files decide the scope when any exist). This
  # also means --docs is honoured whenever every tracked, changed file
  # is a doc, exactly as the flag's own caller intends - no separate
  # code path needed for that; it falls out of using tracked files
  # alone whenever the tracked set is non-empty.
  #
  # But an untracked file is exactly how a brand-new file looks before
  # its first `git add` - the ordinary, common case of creating a file
  # and running check.sh before staging anything at all (this comment
  # block's own sibling above: "at the moment check.sh actually runs
  # there is usually nothing staged"). If NO tracked file changed at
  # all, there is no "another session's stray file" ambiguity to
  # protect against - untracked files are the only signal of what this
  # run is actually for, so they're included then (a review caught an
  # earlier version of this fix dropping them unconditionally, which
  # would have forced `full` on every single new-file-only change,
  # exactly the cost this whole item exists to eliminate).
  #
  # Residual, accepted gap (a second review round, empirically checked
  # rather than reopened a third time): a tracked change in one area
  # plus a brand-new untracked file in a DIFFERENT, unscoped area, both
  # meant for the same not-yet-staged commit, scopes to only the
  # tracked area - the untracked one is silently dropped here, same as
  # the "another session's stray file" case, since this function can't
  # tell the two apart. This is safe, not just tolerated: it can never
  # let an under-scoped commit actually land, because require-gate-
  # before-commit.sh (GATE-HOOK-01, getmaipai/.github) recomputes the
  # required scope from the real staged diff at commit time, not from
  # this run's own guess - confirmed live, staging both files and
  # attempting the commit denies with "needs 'frontend'" against a
  # stale 'docs' stamp, every time. What this function computes is a
  # fast, best-effort convenience for the common case, never the actual
  # safety boundary; a session that hits this gap sees an honest commit
  # denial naming the real scope needed, not a silent gap in what
  # shipped.
  if [ -n "$base" ]; then
    while IFS= read -r -d '' f; do files+=("$f"); done \
      < <(git diff -z --name-only --no-renames "$base" -- .)
  fi
  if [ "${#files[@]}" -eq 0 ]; then
    while IFS= read -r -d '' f; do files+=("$f"); done \
      < <(git ls-files -z --others --exclude-standard)
  fi

  local changed_file imported_file
  changed_file="$(mktemp)"
  imported_file="$(mktemp)"
  # Removed by on_exit() (the EXIT trap), not a RETURN trap: `set -e`
  # aborting the whole script from a failing command inside this
  # function (bun missing, gateScope.ts throwing) skips straight past a
  # RETURN trap without firing it - confirmed live on this machine's own
  # bash. Copied into globals, since $changed_file/$imported_file are
  # this function's locals and won't exist by the time EXIT fires.
  SCOPE_CHANGED_FILE="$changed_file"
  SCOPE_IMPORTED_FILE="$imported_file"
  # "${files[@]}" on a genuinely empty array throws "unbound variable"
  # under set -u on this machine's own bash (3.2.57 - macOS never
  # shipped past the last GPLv2 release, and 3.2's array expansion
  # predates bash 4.4's fix for exactly this) - a clean tree with
  # nothing to scope is a real, common case (re-running the gate to
  # verify a just-pushed state), not an edge case to let crash the
  # whole run before gateScope.ts ever gets to say "full, nothing to
  # scope" itself.
  if [ "${#files[@]}" -gt 0 ]; then
    printf '%s\n' "${files[@]}" > "$changed_file"
  else
    : > "$changed_file"
  fi
  # The @maipai/home-backend/src/... paths frontend/ imports directly
  # (types and runtime alike) - found live at gate time with this git
  # grep, not a hand-kept list that can silently go stale as new
  # imports are added; classifyScope() (scripts/gateScope.ts) compares
  # a changed backend/ path's own extension-stripped form against this
  # list to decide the direct-import full-gate escalation. `git grep`
  # exits 1 (not an error) when it finds nothing - real in any repo (or
  # this repo, someday) whose frontend/ doesn't import backend code at
  # all, and under this function's own `set -o pipefail` that would
  # otherwise kill the whole gate run via the pipeline's own exit
  # status (getmaipai/home#144 - dormant on the real frontend/, which
  # always has a real match today, but scripts/checkScope.test.ts's
  # own minimal fixture repo hit it immediately, so it's fixed here
  # rather than left filed).
  { git grep -hoE '@maipai/home-backend/src/[A-Za-z0-9_./-]+' -- frontend/ 2>/dev/null || true; } \
    | sed 's#@maipai/home-backend/#backend/#' \
    | sort -u > "$imported_file"

  { IFS= read -r SCOPE; IFS= read -r SCOPE_WHY; } < <(bun scripts/gateScope.ts "$changed_file" "$imported_file")
  rm -f "$changed_file" "$imported_file"
}

compute_scope
if [ "$DOCS_REQUESTED" = 1 ] && [ "$SCOPE" != "docs" ]; then
  echo "== scope: $SCOPE ($SCOPE_WHY) - wider than the --docs requested, running $SCOPE instead of narrowing to it"
fi
# GATE-SPEED-10 (2027-01-01, owner): a check runs the least that can catch the change. Whole suites run only when the change itself
# calls for them: a lockfile or package.json, the gate's own scripts, a spec path, a safety surface (wt.sh's T2 list), or a clean tree.
# Anything else runs the preflight plus only the tests the changed files can affect (scripts/test-changed.sh); the watcher runs every
# suite on main after landing. --full is a request, not a command: it is honored only when one of those reasons holds.
# MAIPAI_GATE_WHOLE=1 forces the whole suites for one run.
TESTS_MODE=affected
TESTS_WHY="$SCOPE_WHY"
case "$SCOPE_WHY" in
  "a workspace package.json or lockfile"*|"the gate itself"*|"a spec workspace path"*|"no changed files"*) TESTS_MODE=whole ;;
esac
if [ "$TESTS_MODE" = affected ] && [ -n "${GATE_DIFF_BASE:-}" ] && [ -f scripts/wt.sh ]; then
  T2_GLOBS="$(sed -n 's/^export WT_T2_GLOBS="\(.*\)"$/\1/p' scripts/wt.sh | head -n 1)"
  while IFS= read -r changed_path; do
    [ -n "$changed_path" ] || continue
    for glob in $T2_GLOBS; do
      # shellcheck disable=SC2254
      case "$changed_path" in $glob) TESTS_MODE=whole; TESTS_WHY="a safety surface changed ($changed_path)"; break 2 ;; esac
    done
  done < <(git diff --name-only --no-renames "$GATE_DIFF_BASE" -- . 2>/dev/null)
fi
if [ "${MAIPAI_GATE_WHOLE:-0}" = 1 ]; then TESTS_MODE=whole; TESTS_WHY="MAIPAI_GATE_WHOLE=1"; fi
if [ "$TESTS_MODE" = whole ]; then
  SCOPE=full
elif [ "$FULL_FORCED" = 1 ]; then
  echo "== --full asked, but this change does not need the whole suites ($SCOPE_WHY): running the preflight and the tests it can affect. MAIPAI_GATE_WHOLE=1 forces them."
fi
echo "== tests: $TESTS_MODE ($TESTS_WHY)"
if [ "$RELEASE_REQUESTED" = 1 ]; then
  if RELEASE_WHY="$(MAIPAI_GATE_STATS_OUTPUT="$GATE_STATS_OUTPUT" bun scripts/gate/releaseGate.ts)"; then
    SCOPE=docs
  else
    SCOPE=full
  fi
  SCOPE_WHY="${RELEASE_WHY#release gate: }"
fi
echo "== scope: $SCOPE ($SCOPE_WHY)"
# The code map (docs/dev/code-map.md) must describe the code on every scope. Regenerate with: python3 scripts/code-map.py
if [ -f scripts/code-map.py ]; then
  python3 scripts/code-map.py --check || exit 1
fi
# One row per backlog item id, on every scope including --pre, so the lander refuses a duplicated one (scripts/backlogIds.ts).
if [ -f scripts/backlogIds.ts ] && [ -f docs/BACKLOG.md ]; then
  bun scripts/backlogIds.ts check || exit 1
fi
# The scripts index (scripts/INDEX.md) must list every script. Regenerate with: python3 scripts/make-scripts-index.py
if [ -f scripts/make-scripts-index.py ]; then
  python3 scripts/make-scripts-index.py --check || echo "WARN: regenerate and commit scripts/INDEX.md (not a failure, so a parallel landing cannot bounce yours)"
fi
if [ -z "${GATE_DIFF_BASE:-}" ]; then GATE_DIFF_BASE="$(gate_diff_base 2>/dev/null || true)"; fi

# One check at a time in this exact worktree, including standalone --pre.
# The full run keeps this descriptor open while its child --pre runs; that
# child inherits the lock and recognizes it by the Git worktree lock path.
source scripts/gate/worktreeLock.sh
if ! acquire_worktree_lock; then exit 1; fi

if [ "$PRE_ONLY" != 1 ]; then
  stage "preflight"
  bash scripts/check.sh --pre
  stage_end
fi

# GATE-SPEED-10: the affected-tests path ends here. Lint only the changed frontend files, run the tests the change can affect, done.
if [ "$PRE_ONLY" != 1 ] && [ "$SCOPE" != "docs" ] && [ "$TESTS_MODE" = affected ] && [ "$RELEASE_REQUESTED" != 1 ] && [ "$BENCH_ONLY" != 1 ]; then
  GATE_RUN_KIND=affected
  stage "frontend: eslint on the changed files"
  changed_frontend="$(git diff --name-only --no-renames --diff-filter=d "${GATE_DIFF_BASE:-HEAD}" -- frontend 2>/dev/null | grep -E '\.(ts|tsx)$' | sed 's#^frontend/##' || true)"
  if [ -n "$changed_frontend" ]; then
    # shellcheck disable=SC2086
    (cd frontend && bunx eslint --cache --cache-location .eslintcache $changed_frontend)
  fi
  stage "tests this change can affect"
  bash scripts/test-changed.sh
  stage_end
  echo "== check passed: preflight and affected tests ($TESTS_WHY). The watcher runs every suite on main after landing."
  exit 0
fi

# One full gate at a time on this machine (org CLAUDE.md > Verification;
# getmaipai/.github docs/DECISIONS.md, 2026-09-27): the full scope takes
# the machine-wide lock before any memory-heavy work, blocking FIFO
# behind any other repo's gate, and on_exit() frees it on every exit
# path. Docs and backend quick runs skip it (Jesse, 2026-10-23: quick
# checks must not queue behind a full gate). A frontend run takes its own
# lighter lock below, so it queues only behind other frontend gates.
# The lock comes from the sibling .github checkout, not the pinned standards
# tag below: it is one machine resource every caller must agree on,
# whatever tag each pins. GATE_LOCK_ITEM, when a caller sets it, names
# the item in `gate-lock.sh status`.
if { [ "$SCOPE" = "full" ] || [ "$SCOPE" = "frontend" ]; } && [ "$PRE_ONLY" != 1 ]; then
  # HOST-GUARD-09: a full or frontend gate does not start under memory pressure or while the host guard paused heavy work; exit 75 is
  # "deferred", never a pass. MAIPAI_MEMORY_GATE=off overrides.
  if [ -f scripts/lib/hostmem.sh ]; then . scripts/lib/hostmem.sh; hostmem_gate "The $SCOPE gate" || exit 75; fi
  # GATE-SPEED-04 (2027-01-01, owner): checks run side by side. Every test worker already takes a slot from the machine-wide worker
  # pool (scripts/gate/shardTests.ts, reserveWorkerSlot), which caps workers by cores and free memory, so the one-at-a-time lock was a
  # second guard that made sessions queue for up to 90 minutes. MAIPAI_GATE_SERIAL=1 brings the lock back for one run.
  if [ "${MAIPAI_GATE_SERIAL:-0}" != 1 ]; then
    GATE_LOAD=$(sysctl -n vm.loadavg 2>/dev/null || uptime)
    echo "== checks share the worker pool (no queue); system load: $GATE_LOAD"
  else
  if [ ! -f "$GATE_LOCK" ]; then
    echo "== gate-lock: $GATE_LOCK is missing (getmaipai/.github checkout older than gate-lock.sh, or set MAIPAI_GATE_LOCK); not running a $SCOPE gate without the machine-wide lock"
    exit 1
  fi
  # A frontend-only diff takes its own lock, so it never waits behind a
  # backend or full gate (GATE-SPEED-01 d); frontend gates still queue
  # behind each other.
  if [ "$SCOPE" = "frontend" ]; then export GATE_LOCK_NAME=frontend; fi
  if [ -z "${GATE_LOCK_LANE:-}" ]; then
    GATE_BRANCH="$(git branch --show-current)"
    case "$GATE_BRANCH" in
      codex-a-*) GATE_LOCK_LANE=codex-a ;;
      codex-b-*) GATE_LOCK_LANE=codex-b ;;
      codex-c-*) GATE_LOCK_LANE=codex-c ;;
      codex-d-*) GATE_LOCK_LANE=codex-d ;;
      codex/*) GATE_LOCK_LANE=codex ;;
      opencode/*) GATE_LOCK_LANE=opencode ;;
      *) GATE_LOCK_LANE="" ;;
    esac
  fi
  export GATE_LOCK_LANE
  GATE_LOCK_LABEL="home-$$"
  # This lane must remain queued through long concurrent work. Extend the
  # lock's normal cap for this invocation; load is diagnostic only.
  export GATE_LOCK_PER_POSITION_SECONDS=86400 GATE_LOCK_MAX_SECONDS=86400
  LOCK_START=$(date +%s)
  if ! GATE_LOCK_PID=$$ bash "$GATE_LOCK" acquire "$GATE_LOCK_LABEL" "${GATE_LOCK_ITEM:-}" "${GATE_LOCK_LANE:-}"; then
    echo "== gate-lock: could not take the machine-wide full-gate lock (see above); not running the $SCOPE gate"
    exit 1
  fi
  GATE_LOCK_WAIT=$(($(date +%s)-LOCK_START))
  GATE_LOAD=$(sysctl -n vm.loadavg 2>/dev/null || uptime)
  echo "== system load: $GATE_LOAD"
  fi
fi

STANDARDS_REPO="${MAIPAI_STANDARDS_DIR:-../.github}"
STD_TAG="std-v0.4.3"
if [ ! -x "$STANDARDS_REPO/standards/bin/ensure-tag.sh" ]; then
  echo "getmaipai/.github is missing at $STANDARDS_REPO or older than std-v0.4.3 (set MAIPAI_STANDARDS_DIR to a checkout that has standards/bin/ensure-tag.sh)"
  exit 1
fi
STANDARDS_DIR="$(bash "$STANDARDS_REPO/standards/bin/ensure-tag.sh" "$STD_TAG")"
export MAIPAI_STANDARDS_DIR="$STANDARDS_DIR"

# The @maipai/core, @maipai/ui and @maipai/spec pins, each a full commons
# tag name (not a bare version - core-v0.1.0, ui-v0.3.3, spec-v0.1.1).
# Each resolves to its own immutable per-tag worktree via getmaipai/
# commons's scripts/ensure-tag.sh (SHARED-PIN-01, 2026-09-20) instead of
# reading whatever the commons/ checkout itself happens to have checked
# out - that checkout is one mutable directory shared by every session
# on the machine, and reading it directly let one session's `git
# checkout` there silently detach every other consumer's install
# underneath it (found live: a session gating Home at ui-v0.2.4 did
# exactly this). Bumping a pin is now two edits - the tag string here,
# and the matching file: dependency in backend/package.json or
# frontend/package.json (it names the same tag in its own path) - then
# `bun install --force` in that workspace (a plain `bun install` does
# not refresh a file: dependency's snapshot in bun's content-addressed
# store - found live, step 5a, docs/dev.md).
#
# Needed whenever the scope isn't docs-only: both workspaces' own
# package.json reference these pins by path, so bun install fails
# without them resolved first, regardless of which scope's tests run.
if [ "$SCOPE" != "docs" ]; then
  CORE_TAG="core-v0.1.9"
  CODE_AGENT_TAG="code-agent-v0.2.7"
  UI_TAG="ui-v0.5.1121"
  SPEC_TAG="spec-v0.1.680"
  SHARED_REPO="${MAIPAI_COMMONS_DIR:-../commons}"
  if [ ! -d "$SHARED_REPO" ]; then
    echo "getmaipai/commons is missing at $SHARED_REPO (set MAIPAI_COMMONS_DIR); backend and frontend import @maipai/core, @maipai/ui and @maipai/spec from its workspaces."
    exit 1
  fi
  SHARED_REPO="$(cd "$SHARED_REPO" && pwd)"
  # Absolute on purpose: later stages `cd backend` before passing it on, so the
  # relative default would resolve to home/commons, which does not exist.
  MAIPAI_COMMONS_DIR="$SHARED_REPO"

  # Resolves one workspace's pin to its tag worktree (creating it via
  # ensure-tag.sh if no consumer has asked for that tag yet, reusing it
  # otherwise) and checks the worktree's own package.json version
  # against the tag name, the same honesty-of-the-pin contract the
  # standards core already uses - this only ever fires if a tag itself
  # were cut against the wrong commit, since ensure-tag.sh has already
  # confirmed the tag exists and the worktree is really checked out
  # there. Prints the worktree path on stdout.
  ensure_pin() {
    local workspace="$1"
    local tag="$2"
    local expected_version="${tag#"$workspace"-v}"
    local dir
    dir="$(bash "$SHARED_REPO/scripts/ensure-tag.sh" "$workspace" "$tag")"
    if [ ! -f "$dir/$workspace/package.json" ]; then
      echo "$tag's worktree at $dir has no $workspace/package.json - check the workspace name." >&2
      exit 1
    fi
    local actual_version
    actual_version="$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$dir/$workspace/package.json")"
    if [ "$actual_version" != "$expected_version" ]; then
      echo "@maipai/$workspace at $dir/$workspace is version $actual_version, but its own tag is $tag - the tag was cut against the wrong commit in getmaipai/commons." >&2
      exit 1
    fi
    echo "$dir"
  }

  CORE_DIR="$(ensure_pin core "$CORE_TAG")"
  CODE_AGENT_DIR="$(ensure_pin code-agent "$CODE_AGENT_TAG")"
  UI_DIR="$(ensure_pin ui "$UI_TAG")"
  SPEC_DIR="$(ensure_pin spec "$SPEC_TAG")"
fi

# run_parallel_stages "<stage name>" "<shell command>" ...: runs every command at once in its own subshell, output to its own
# temp file, waits on each pid separately, then prints each command's output under its stage line, passing ones first and
# failing ones last (so the last "== " line is a failing stage). Returns 1 if any failed. Safe under set -e.
run_parallel_stages() {
  local tmp i n=0 rc any=0
  local -a names=() pids=() rcs=()
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/parallel-stages.XXXXXX")"
  while [ "$#" -ge 2 ]; do
    names+=("$1")
    ( eval "$2" ) >"$tmp/$n.out" 2>&1 &
    pids+=($!)
    n=$((n+1)); shift 2
  done
  for ((i=0; i<n; i++)); do
    rc=0; wait "${pids[$i]}" || rc=$?
    rcs+=("$rc")
    if [ "$rc" -ne 0 ]; then any=1; fi
  done
  for ((i=0; i<n; i++)); do
    if [ "${rcs[$i]}" -eq 0 ]; then stage "${names[$i]}"; cat "$tmp/$i.out"; fi
  done
  for ((i=0; i<n; i++)); do
    if [ "${rcs[$i]}" -ne 0 ]; then stage "${names[$i]}"; cat "$tmp/$i.out"; fi
  done
  rm -rf "$tmp"
  return "$any"
}

pre_settings_registry() {
    # Generated into a private scratch directory, never into the shared commons checkout (2026-11-02). The generators also get a private
    # MAIPAI_DATA_DIR (GEN-DATADIR-01): they import backend code that opens hub.db, and a leftover DB with a newer schema broke them.
    # DUP-CHECK-01: the lander passes the registry it generated for this exact tree (MAIPAI_PRE_SETTINGS_FILE), so it is compared, not made twice.
    PRE_SETTINGS_SCRATCH="$(mktemp -d)"
    PRE_SETTINGS_FILE="$PRE_SETTINGS_SCRATCH/spec/settings/keys.json"
    if [ -n "${MAIPAI_PRE_SETTINGS_FILE:-}" ] && [ -f "$MAIPAI_PRE_SETTINGS_FILE" ]; then
      PRE_SETTINGS_FILE="$MAIPAI_PRE_SETTINGS_FILE"
    elif ! (cd backend && MAIPAI_COMMONS_DIR="$PRE_SETTINGS_SCRATCH" MAIPAI_DATA_DIR="$PRE_SETTINGS_SCRATCH/data" bun run gen:settings >/dev/null); then
      rm -rf "$PRE_SETTINGS_SCRATCH"; echo "backend settings registry could not be generated"; return 1
    fi
    if ! node - "$SPEC_DIR" "$PRE_SETTINGS_FILE" <<'NODE'
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const [specDir, outputPath] = process.argv.slice(2);
const spec = JSON.parse(execFileSync("git", ["-C", specDir, "show", "HEAD:spec/settings/keys.json"], { encoding: "utf8" }));
const generated = JSON.parse(fs.readFileSync(outputPath, "utf8"));
const byKey = new Map(spec.map((entry) => [entry.key, entry]));
// Keys Home declares ahead of the pinned spec tag (spec first is still owed in commons), listed once in
// scripts/settings-ahead-of-spec.json for this check and the full gate's. An entry may be absent from the tag, never
// different from it; delete the key there when a spec tag carries it.
const aheadOfSpec = new Set(JSON.parse(fs.readFileSync("scripts/settings-ahead-of-spec.json", "utf8")));
const missing = generated.filter((entry) => !entry.key.startsWith("engines.stack.") && !(aheadOfSpec.has(entry.key) && !byKey.has(entry.key)) && JSON.stringify(byKey.get(entry.key)) !== JSON.stringify(entry));
const required = ["engines.stack.where", "engines.stack.remote.host", "engines.stack.remote.ssh_port", "engines.stack.remote.local_port", "engines.stack.remote.allow_tailnet"];
const localPort = byKey.get("engines.stack.remote.local_port");
if (localPort?.level !== "advanced") missing.push({ key: "engines.stack.remote.local_port (expected advanced)" });
const missingRequired = required.filter((key) => !byKey.has(key));
if (missing.length || missingRequired.length) {
  console.error(`Home settings drift: ${missing.map((entry) => entry.key).join(", ")}; missing spec-owned keys: ${missingRequired.join(", ")}`);
  process.exit(1);
}
NODE
    then
      rm -rf "$PRE_SETTINGS_SCRATCH"
      echo "backend settings registry is stale against $SPEC_TAG"
      return 1
    fi
    rm -rf "$PRE_SETTINGS_SCRATCH"
}

# The secrets scan over only the changed files: they are copied, paths kept, into a scratch folder and that folder is scanned.
pre_secrets_changed() {
  command -v gitleaks >/dev/null 2>&1 || { echo "WARN: gitleaks not installed (brew install gitleaks)"; return 0; }
  local scratch f rc=0
  scratch="$(mktemp -d)"
  while IFS= read -r f; do
    [ -n "$f" ] && [ -f "$f" ] || continue
    mkdir -p "$scratch/$(dirname "$f")" && cp "$f" "$scratch/$f"
  done <<< "$PRE_CHANGED_PATHS"
  [ -f .gitleaks.toml ] && cp .gitleaks.toml "$scratch/.gitleaks.toml"
  [ -f .gitleaksignore ] && cp .gitleaksignore "$scratch/.gitleaksignore"
  (cd "$scratch" && gitleaks dir --no-banner --redact .) || rc=$?
  rm -rf "$scratch"
  return "$rc"
}

preflight_stage() { stage "$1"; }
run_preflight() {
  if [ "$SCOPE" != "docs" ]; then
    preflight_stage "pre: dependencies match the lockfiles"
    ( . scripts/lib/deps.sh && deps_preflight "$PWD" ) || return 1
  fi
  # GATE-SPEED-06 (2027-01-01): the steps ran one after another (about 195 s). They now run in two waves, each all at once: first the
  # generators and the read-only scans, then the typechecks and ratchets, which read what the generators write.
  local backend=0; if [ "$SCOPE" = "backend" ] || [ "$SCOPE" = "full" ]; then backend=1; fi
  local -a wave=()
  # GATE-SPEED-13 (2027-01-01): in the affected-tests mode a step runs only when the change can break it, and the secrets scan reads
  # only the changed files (the whole tree is 173 MB and took 142 s). The watcher runs the whole preflight on main after every landing.
  local narrow=0 changed_paths=""
  if [ "${TESTS_MODE:-whole}" = affected ] && [ -n "${GATE_DIFF_BASE:-}" ]; then
    narrow=1
    changed_paths="$( { git diff --name-only --no-renames --diff-filter=d "$GATE_DIFF_BASE" -- .; git ls-files --others --exclude-standard; } 2>/dev/null | sort -u)"
  fi
  touched() { [ "$narrow" = 0 ] || printf '%s\n' "$changed_paths" | grep -qE "$1"; }
  wave+=("pre: no live video service calls" "bun run scripts/lint-no-live-hosts.ts")
  if [ "$backend" = 1 ]; then
    wave+=("pre: settings registry generated files" "pre_settings_registry")
    # MAIPAI_PRE_GENERATED=1: the lander generated these files for this tree moments ago and committed any change, so it is not run twice.
    if [ "${MAIPAI_PRE_GENERATED:-0}" != 1 ]; then
      wave+=("pre: API docs generated files" '(gen_data="$(mktemp -d)"; trap '"'"'rm -rf "$gen_data"'"'"' EXIT; cd backend && MAIPAI_DATA_DIR="$gen_data/data" bun run gen:api-docs >/dev/null)')
    fi
    # A migration or table change that forgets the schema-version bump turned the watcher red three times on 2026-10-29 and 10-30.
    touched '^backend/(src/db/|drizzle|migrations)|schema' && wave+=("pre: schema version matches the schema" 'cd backend && MAIPAI_TEST_NO_PORTS=1 ${CAPPED:+"$CAPPED" --} bun test --timeout 60000 tests/schemaChain.test.ts')
  fi
  if [ "${MAIPAI_PRE_GENERATED:-0}" != 1 ]; then
    wave+=("pre: elements adoption generated file" "bun run scripts/elementsAdoption.ts")
  fi
  touched '^(frontend/|scripts/hooks/)' && wave+=("pre: UI rules and shrinking baselines" 'bash scripts/hooks/guard-canaries.test.sh && (cd frontend && env -u MAIPAI_SKIP_UI_RULES bun run lint:ui-rules >/dev/null)')
  # Catalogs current, placeholders intact, no needs-review flag on child, teen, crisis, consent, refusal, spoken, robot or SEARCH-DOWN-EMPTY-01 copy.
  touched '^frontend/' && wave+=("pre: i18n lint, catalogs and safety review flags" 'cd frontend && bun run lint:i18n --timeout 60000 >/dev/null && bun run i18n:check >/dev/null')
  # CHECK-PRE-PACKAGES-01: every bundled package passes the loader's own check (a refused app vanishes at boot with no other sign). Always, not
  # path-scoped: a spec pin bump can refuse a package without touching backend/packages. About 1.4 s, no server.
  touched '^backend/(packages/|src/lib/bundledPackages)' && wave+=("pre: bundled packages load" 'cd backend && MAIPAI_TEST_NO_PORTS=1 ${CAPPED:+"$CAPPED" --} bun test --timeout 60000 ./src/lib/bundledPackages.test.ts >/dev/null')
  if [ "$narrow" = 1 ]; then
    PRE_CHANGED_PATHS="$changed_paths"
    wave+=("pre: secrets scan (changed files)" 'pre_secrets_changed')
  else
    wave+=("pre: secrets scan" 'if command -v gitleaks >/dev/null 2>&1; then gitleaks dir --no-banner --redact .; else echo "WARN: gitleaks not installed (brew install gitleaks)"; fi')
  fi
  wave+=("pre: PII wordlist" 'bash "$STANDARDS_DIR/standards/bin/pii-scan.sh" "$(pwd)"')
  preflight_stage "pre: generators and scans (running at once)"
  run_parallel_stages "${wave[@]}" || return 1

  # The typechecks are independent, so they run at once (about 170 s serial, the longest one alone in parallel).
  local -a tc_args=()
  if [ "$backend" = 1 ]; then
    tc_args+=("pre: backend and scripts typecheck" "cd backend && bunx tsc --noEmit")
    tc_args+=("pre: backend and scripts typecheck" "cd backend && bunx tsc --noEmit -p ../scripts/tsconfig.json")
  fi
  if [ "$SCOPE" = "frontend" ] || [ "$backend" = 1 ]; then
    tc_args+=("pre: frontend typecheck" "cd frontend && bunx tsc --noEmit")
  fi
  # PREP-03: counts that may only go down (docs/dev/ratchets.md); a raise needs a Ratchet-raise commit trailer and a committed baseline.
  if [ "$SCOPE" != "docs" ]; then
    tc_args+=("pre: ratchets" "bash scripts/ratchets.sh --no-write")
  fi
  if [ "${#tc_args[@]}" -gt 0 ]; then
    preflight_stage "pre: typechecks (running at once)"
    run_parallel_stages "${tc_args[@]}" || return 1
  fi
  stage_end
}

if [ "$PRE_ONLY" = 1 ]; then
  GATE_RUN_KIND=pre
  run_preflight
  exit 0
fi

# One root-level install covers both workspaces (bun's own workspace
# resolution) - needed once for whichever scope actually runs code.
if [ "$SCOPE" != "docs" ]; then
  stage "install"
  bun install --silent
  record_stage
  unset STAGE_T STAGE_NAME
fi

# stage_end() closes out whichever stage a leg's own subshell last
# opened: each leg below runs in its own process, so it gets its own
# STAGE_T/STAGE_NAME instead of racing the other leg's, but nothing
# after a leg's last real stage ever calls stage() again in that same
# subshell to print that stage's own elapsed time - printed here
# explicitly instead, since the per-stage numbers are what this item's
# own measurement reads.
# GATE-SPEED-01 (a): test suites run as parallel bun processes split by
# measured file duration (scripts/gate/shardTests.ts): same pass/fail
# meaning, fail fast, one exit code, temp folders removed at the end.
# MAIPAI_GATE_SHARDED=0 runs the old single `bun test` instead.
# usage: run_tests <workspace> <root> <shards, empty = chosen from cores and memory>
run_tests() {
  local dir="$1" root="$2" shards="$3"
  if [ "${MAIPAI_GATE_SHARDED:-1}" = 0 ]; then
    # The same 20 s per-test timeout scripts/gate/shardTests.ts passes (#216).
    (cd "$dir" && ${CAPPED:+"$CAPPED" --} bun test --timeout 20000)
  else
    # GATE-SPEED-02: the watcher's ceilings and load floor (8). The sharder still caps workers by memory and the shared slot pool.
    # GATE-SPEED-07 (2027-01-01): a suite no longer waits for the one-at-a-time dev checkout lease or the six-job launch limit (a full
    # check sat 20 minutes in that queue with its tests not started). Like the watcher's suites it is bounded by the worker pool.
    # MAIPAI_GATE_SERIAL=1 puts the lease back.
    GATE_FAILURE_LOG="$GATE_FAILURE_LOG" GATE_DIFF_BASE="${GATE_DIFF_BASE:-}" MAIPAI_GATE_MIN_SHARDS="${MAIPAI_GATE_MIN_SHARDS:-8}" \
      MAIPAI_GATE_SHARD_PEAKS_DIR="$GATE_HOME_ROOT/data-scratch/gate-stats/shard-peaks" \
      MAIPAI_GATE_WORKER_SLOTS_DIR="$GATE_HOME_ROOT/data-scratch/gate-stats/shard-workers" \
      MAIPAI_CHECKOUT="$([ "${MAIPAI_GATE_SERIAL:-0}" = 1 ] && echo on || echo off)" MAIPAI_JOBS_MAX_CONCURRENT="${MAIPAI_JOBS_MAX_CONCURRENT:-24}" \
      bun scripts/gate/shardTests.ts --dir "$dir" --root "$root" ${shards:+--shards "$shards"}
  fi
}

# GATE-SPEED-01 (b): the a11y capture (the slowest step outside the test
# suites, ~65 s) is skipped when every file it can read is byte-identical
# to the last green run (scripts/gate/stamp.ts; test files are not inputs
# because the capture never runs them). MAIPAI_GATE_NO_STAMPS=1 forces it.
run_a11y() {
  local specs=(frontend backend scripts ':!**/*.test.ts' ':!**/*.test.tsx' ':!backend/tests')
  if bun scripts/gate/stamp.ts check a11y -- "${specs[@]}"; then
    echo "   (a11y skipped: its inputs are unchanged since the last green run)" >&2
    return 0
  fi
  bun run a11y >/dev/null
  bun scripts/gate/stamp.ts mark a11y -- "${specs[@]}"
}

# GATE-SPEED-01 (c): a suite starts in the background while the lint,
# typecheck and build steps run beside it; its output is buffered and
# printed whole where it finishes. tests_start/tests_finish take a label.
# A failing step exits the gate, and tests_kill (EXIT trap) stops the suite.
TESTS_PIDS=""
tests_kill() { local p; for p in $TESTS_PIDS; do stop_tree "$p"; done; TESTS_PIDS=""; }
tests_start() {
  local label="$1"; shift
  local log; log="$(mktemp)"
  run_tests "$@" > "$log" 2>&1 &
  printf -v "TESTS_PID_$label" '%s' "$!"
  printf -v "TESTS_LOG_$label" '%s' "$log"
  TESTS_PIDS="$TESTS_PIDS $!"
}
tests_finish() {
  local label="$1" pidvar="TESTS_PID_$1" logvar="TESTS_LOG_$1" rc=0
  wait "${!pidvar}" || rc=$?
  cat "${!logvar}"
  if [ "$rc" -ne 0 ]; then
    record_failure "$rc"
    sed -n 's/.*(fail) /test\t(fail) /p' "${!logvar}" >> "$GATE_FAILURE_LOG"
  fi
  rm -f "${!logvar}"
  return "$rc"
}

run_backend_suite() {
  stage "scripts: bun test"
  # GATE-SPEED-12 (2027-01-01): the scripts and backend suites run side by side (the backend suite used to wait 7 to 14 minutes for
  # the scripts suite to finish first).
  tests_start scripts scripts . "${MAIPAI_GATE_SCRIPTS_SHARDS:-8}"
  tests_start backend backend tests "${MAIPAI_GATE_BACKEND_SHARDS:-10}"
  tests_finish scripts
  stage "backend: settings registry, regenerate and check for drift"
  # $SPEC_DIR is a per-tag worktree shared by every consumer pinning
  # spec-v0.1.2 (home, bot, and any other session's check.sh run) - a
  # review on this same item caught an earlier version of this step
  # writing gen:settings' own output straight into it, silently
  # reintroducing SHARED-PIN-01 inside its own fix. Generated into a
  # private scratch directory instead and compared there, never
  # touching the worktree's working tree at all.
  SETTINGS_SCRATCH="$(mktemp -d)"
  mkdir -p "$SETTINGS_SCRATCH/spec/settings"
  git -C "$SPEC_DIR" show HEAD:spec/settings/keys.json > "$SETTINGS_SCRATCH/spec/settings/keys.json"
  (cd backend && MAIPAI_COMMONS_DIR="$SETTINGS_SCRATCH" MAIPAI_DATA_DIR="$SETTINGS_SCRATCH/data" bun run gen:settings >/dev/null)
  if ! node - "$SPEC_DIR" "$SETTINGS_SCRATCH/spec/settings/keys.json" <<'NODE'
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const [specDir, outputPath] = process.argv.slice(2);
const spec = JSON.parse(execFileSync("git", ["-C", specDir, "show", "HEAD:spec/settings/keys.json"], { encoding: "utf8" }));
const generated = JSON.parse(fs.readFileSync(outputPath, "utf8"));
const byKey = new Map(spec.map((entry) => [entry.key, entry]));
const aheadOfSpec = new Set(JSON.parse(fs.readFileSync("scripts/settings-ahead-of-spec.json", "utf8")));
const missing = generated.filter((entry) => !entry.key.startsWith("engines.stack.") && !(aheadOfSpec.has(entry.key) && !byKey.has(entry.key)) && JSON.stringify(byKey.get(entry.key)) !== JSON.stringify(entry));
const required = ["engines.stack.where", "engines.stack.remote.host", "engines.stack.remote.ssh_port", "engines.stack.remote.local_port", "engines.stack.remote.allow_tailnet"];
const localPort = byKey.get("engines.stack.remote.local_port");
if (localPort?.level !== "advanced") missing.push({ key: "engines.stack.remote.local_port (expected advanced)" });
const missingRequired = required.filter((key) => !byKey.has(key));
if (missing.length || missingRequired.length) {
  console.error(`Home settings drift: ${missing.map((entry) => entry.key).join(", ")}; missing spec-owned keys: ${missingRequired.join(", ")}`);
  process.exit(1);
}
NODE
  then
    echo "Home settings declarations no longer match their entries in spec/settings/keys.json as pinned at $SPEC_TAG."
    diff -u <(git -C "$SPEC_DIR" show HEAD:spec/settings/keys.json) "$SETTINGS_SCRATCH/spec/settings/keys.json" || true
    rm -rf "$SETTINGS_SCRATCH"
    exit 1
  fi
  rm -rf "$SETTINGS_SCRATCH"

  stage "backend: API docs, regenerate and check for drift"
  (gen_data="$(mktemp -d)"; trap 'rm -rf "$gen_data"' EXIT; cd backend && MAIPAI_DATA_DIR="$gen_data/data" bun run gen:api-docs >/dev/null)
  if ! git diff --quiet -- docs/api; then
    echo "docs/api/ is out of date with the route registrations in backend/src/app.ts and its route files. Run 'bun run gen:api-docs' in backend/ and commit the result."
    git --no-pager diff --stat -- docs/api
    exit 1
  fi

  stage "backend: validate bundled media templates"
  (cd backend && bun run scripts/check-media-templates.ts)

  stage "backend: typecheck"
  (cd backend && bunx tsc --noEmit)

  stage "backend: test server hostname lint"
  bun scripts/gate/testServersLint.ts

  stage "backend: rule-budget lint (U0b, docs/plans/simple-turn-pipeline-2026-09-22.md)"
  (cd backend && bun run scripts/lint/rule-budget.ts)

  stage "scripts: typecheck"
  (cd backend && bunx tsc --noEmit -p ../scripts/tsconfig.json)

  stage "backend: bun test (started first, running beside the steps above)"
  tests_finish backend
}

if [ "$SCOPE" = "full" ] && [ -d backend/src ] && [ -d frontend/src ]; then
  # `bun install` above stays the one serial step before either leg
  # starts - it writes into the one shared node_modules both workspaces
  # resolve from, so two concurrent installs would race the same files.
  BACKEND_LOG="$(mktemp)"
  FRONTEND_LOG="$(mktemp)"
  GATE_LEG_DONE_DIR="$(mktemp -d)"
  BOTH_LEGS_START=$(date +%s)

  ( export GATE_CHILD_DONE="$GATE_LEG_DONE_DIR/backend.done"; trap child_exit EXIT; run_backend_suite; stage_end ) > "$BACKEND_LOG" 2>&1 &
  BACKEND_PID=$!
  ( export GATE_CHILD_DONE="$GATE_LEG_DONE_DIR/frontend.done"; trap child_exit EXIT
    tests_start frontend frontend . "${MAIPAI_GATE_FRONTEND_SHARDS:-12}"
    stage "frontend: ui rules (same script as the pre-commit hook; MAIPAI_SKIP_UI_RULES is ignored here)"
    (cd frontend && env -u MAIPAI_SKIP_UI_RULES bun run lint:ui-rules >/dev/null)

    stage "frontend: typecheck"
    (cd frontend && bunx tsc --noEmit)

    stage "frontend: eslint"
    (cd frontend && bunx eslint . --cache --cache-location .eslintcache)

    stage "frontend: build"
    (cd frontend && bunx vite build >/dev/null)

    stage "frontend: a11y"
    run_a11y

    stage "frontend: bun test (started first, ran beside the steps above)"
    tests_finish frontend
    stage_end
  ) > "$FRONTEND_LOG" 2>&1 &
  FRONTEND_PID=$!

  # Each leg's PID is cleared once it is reaped: nothing left for
  # on_exit() to stop, and a PID the OS may reuse is never signalled.
  BACKEND_RC=0
  FRONTEND_RC=0
  while [ ! -f "$GATE_LEG_DONE_DIR/backend.done" ] || [ ! -f "$GATE_LEG_DONE_DIR/frontend.done" ]; do
    # Only a "fail" line stops the other leg: the ledger's isolated rerun
    # writes a "flaky" line into the same log on a pass, and stopping the
    # other leg on it turned a green flaky rerun into rc=143 (2026-10-16).
    if grep -q '^fail' "$GATE_FAILURE_LOG" 2>/dev/null; then
      if [ -f "$GATE_LEG_DONE_DIR/backend.done" ] && [ ! -f "$GATE_LEG_DONE_DIR/frontend.done" ]; then
        stop_tree "$FRONTEND_PID"
        break
      elif [ -f "$GATE_LEG_DONE_DIR/frontend.done" ] && [ ! -f "$GATE_LEG_DONE_DIR/backend.done" ]; then
        stop_tree "$BACKEND_PID"
        break
      fi
    fi
    sleep 1
  done
  wait "$BACKEND_PID" || BACKEND_RC=$?
  BACKEND_PID=""
  wait "$FRONTEND_PID" || FRONTEND_RC=$?
  FRONTEND_PID=""

  echo "== backend leg =="
  cat "$BACKEND_LOG"
  echo "== frontend leg =="
  cat "$FRONTEND_LOG"
  rm -f "$BACKEND_LOG" "$FRONTEND_LOG"

  # The parallel workers have independent stage clocks. Measure their
  # shared wall time separately before the parent starts its next stage.
  now=$(date +%s)
  BOTH_LEGS_SECONDS=$((now-BOTH_LEGS_START))
  echo "   (both legs: ${BOTH_LEGS_SECONDS}s)" >&2
  printf 'both legs\t%s\n' "$BOTH_LEGS_SECONDS" >> "$GATE_STAGE_LOG"

  if [ "$BACKEND_RC" -ne 0 ] || [ "$FRONTEND_RC" -ne 0 ]; then
    FIRST_RED_EXIT="$(awk -F '\t' '$1 == "fail" { print $3; exit }' "$GATE_FAILURE_LOG")"
    if [ -n "$FIRST_RED_EXIT" ] && [ "$FIRST_RED_EXIT" -gt 0 ] 2>/dev/null; then
      exit "$FIRST_RED_EXIT"
    fi
    WORSE_RC=$BACKEND_RC
    [ "$FRONTEND_RC" -gt "$WORSE_RC" ] && WORSE_RC=$FRONTEND_RC
    exit "$WORSE_RC"
  fi
else
  if { [ "$SCOPE" = "backend" ] || [ "$SCOPE" = "full" ]; } && [ -d backend/src ]; then
    run_backend_suite
  fi

  if { [ "$SCOPE" = "frontend" ] || [ "$SCOPE" = "backend" ] || [ "$SCOPE" = "full" ]; } && [ -d frontend/src ]; then
    # Runs under backend scope too: the frontend imports typed backend
    # code (currently wire.ts and homeCardQuestions.ts - see the git grep
    # for @maipai/home-backend/src/... in compute_scope() above, which
    # feeds classifyScope() in scripts/gateScope.ts), so a backend-only
    # change can still break the frontend's own type surface even when it
    # doesn't touch one of those files directly enough to force a full
    # gate on its own. Cheap with tsc's incremental cache.
    stage "frontend: typecheck"
    (cd frontend && bunx tsc --noEmit)
  fi

  if { [ "$SCOPE" = "frontend" ] || [ "$SCOPE" = "full" ]; } && [ -d frontend/src ]; then
    tests_start frontend frontend . "${MAIPAI_GATE_FRONTEND_SHARDS:-12}"

    stage "frontend: eslint"
    (cd frontend && bunx eslint . --cache --cache-location .eslintcache)

    stage "frontend: build"
    (cd frontend && bunx vite build >/dev/null)

    # Left out while #43 (the chat contrast failure) was open; #43 closed
    # 2026-09-06 and the timestamp finding it left behind was resolved
    # 2026-09-12 (11e8afd) - back in the gate now that it passes clean
    # (getmaipai/home#55). `a11y` is a repo-root script (package.json),
    # not frontend/'s own - it drives scripts/screenshot.ts directly. It
    # only checks frontend/ - the pages it captures, their accessibility
    # tree and overflow - and never runs the backend's own test suite, so
    # it stays in frontend scope rather than forcing a full gate: it is
    # not the stage GATE-SCOPE-01 exists to route around (that is the
    # backend suite's own stub-engine flakiness and runtime).
    stage "frontend: a11y"
    run_a11y

    stage "frontend: bun test (started before eslint, ran beside it)"
    tests_finish frontend
  fi
fi

stage "stray root files"
bash scripts/stray-files-check.sh

stage "docs: reading-level lint"
[ -n "${GATE_INSTALL:-1}" ] && [ "$SCOPE" = "docs" ] && bun install --silent
bun run scripts/reading-level.ts

if [ "$(cat "$STANDARDS_DIR/standards/VERSION")" != "${STD_TAG#std-v}" ]; then
  echo "@maipai/standards at $STANDARDS_DIR is $(cat "$STANDARDS_DIR/standards/VERSION"), but the tag is $STD_TAG"
  exit 1
fi

# Runs in every scope, no exceptions (the secrets scan and PII
# wordlist are never skippable, per the scoped-gates rule).
stage "standards core ($STD_TAG)"
bash "$STANDARDS_DIR/standards/bin/check-core.sh" "$(pwd)"

stage "all checks passed (scope: $SCOPE)"
