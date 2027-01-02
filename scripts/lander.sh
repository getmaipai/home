#!/usr/bin/env bash
set -euo pipefail
umask 077

error() { echo "lander.sh: $1" >&2; }
common="$(git rev-parse --git-common-dir 2>/dev/null)" || { error "not inside a git checkout; run this from the main checkout."; exit 1; }
[[ "$common" = /* ]] || common="$(cd "$(dirname "$common")" && pwd -P)/$(basename "$common")"
main="$(cd "$(dirname "$common")" && pwd -P)"
export GATE_HEAVY_HELD=1
bin="${MAIPAI_PIPELINE_BIN:-$main/data-scratch/pipeline-bin}"
data="${MAIPAI_LAND_DATA:-$main/data-scratch/land}"
checkout="${MAIPAI_LAND_CHECKOUT:-$(cd "$main/.." && pwd -P)/home-lander}"
mkdir -p "$data/queue" "$data/notes" "$data"
git_env="${MAIPAI_LAND_GIT_ENV-$main/data-scratch/bin/https-git.env}"
if [[ -n "$git_env" && -f "$git_env" ]]; then source "$git_env"; fi

# LIBS-REFRESH-01: every helper this script sources (scripts/lib/*.sh) is a snapshot taken from origin/main, like this script. They are all
# copied (temp file, then rename) BEFORE any of them is sourced, so a new script never runs against an older helper (2026-11-02: a new
# lander.sh called deps_ensure, added to lib/deps.sh, and failed at startup with "command not found"). When origin/main cannot be read,
# the copies already in $bin stay as they are.
refresh_libs() {
  local names name base tmp
  names="$(git -C "$main" ls-tree --name-only origin/main scripts/lib/ 2>/dev/null)" || return 0
  mkdir -p "$bin"
  while IFS= read -r name; do
    [[ "$name" == scripts/lib/*.sh ]] || continue
    base="${name##*/}"; tmp="$bin/$base.new.$$"
    if git -C "$main" show "origin/main:$name" >"$tmp" 2>/dev/null && [[ -s "$tmp" ]]; then
      if cmp -s "$tmp" "$bin/$base" 2>/dev/null; then rm -f "$tmp"; else mv -f "$tmp" "$bin/$base" || rm -f "$tmp"; fi
    else
      rm -f "$tmp"
    fi
  done <<<"$names"
}
libs_hash() {
  local f
  for f in "$bin"/*.sh; do
    case "${f##*/}" in lander.sh|watcher.sh|pipeline.sh) continue ;; esac
    [[ -f "$f" ]] && printf '%s %s\n' "${f##*/}" "$(git -C "$main" hash-object "$f" 2>/dev/null || true)"
  done | cksum
}
refresh_libs

# GITNET-01: every remote git operation and every long step is bounded (scripts/lib/gitnet.sh), so one hung connection cannot hold the queue.
# The lib is a snapshot taken from origin/main like this script; until it is present the plain, unbounded behaviour below applies.
gitnet_lib="$bin/gitnet.sh"
[[ -f "$gitnet_lib" ]] || gitnet_lib="$main/scripts/lib/gitnet.sh"
# OUTBOX-01: this script and the helper are separate snapshots taken from origin/main (the lander refreshes both, one after the other). A new
# script that finds an older helper takes the helper from origin/main itself before it sources it, so the two never run out of step.
if [[ "$gitnet_lib" == "$bin/gitnet.sh" && -f "$gitnet_lib" ]] && ! grep -q 'pipeline_main_sha()' "$gitnet_lib" 2>/dev/null; then
  helper_tmp="$gitnet_lib.new"
  if git -C "$main" show "origin/main:scripts/lib/gitnet.sh" >"$helper_tmp" 2>/dev/null && grep -q 'pipeline_main_sha()' "$helper_tmp"; then mv -f "$helper_tmp" "$gitnet_lib"; else rm -f "$helper_tmp"; fi
fi
if [[ -f "$gitnet_lib" ]]; then source "$gitnet_lib"
else
  gitnet_lib=""
  gitnet_env() { :; }
  bounded_run() { shift 2; "$@"; }
  gitnet() { git "$@"; }
  PIPELINE_MAIN_REF=refs/pipeline/main
  pipeline_main_sha() { git -C "${1:-.}" rev-parse --verify -q 'origin/main^{commit}'; }
  pipeline_main_state() { echo unknown; }
fi
if [[ -n "$gitnet_lib" ]] && ! declare -F pipeline_main_sha >/dev/null; then
  error "the network helper $gitnet_lib predates OUTBOX-01 and origin/main could not be read to refresh it; run bash scripts/pipeline.sh start once GitHub answers."
  exit 1
fi
mkdir -p "$data/ops"
GITNET_TIMED_OUT=0
export GITNET_OPS_DIR="$data/ops" GITNET_STUCK_LOG="$data/stuck.log"
gitnet_env "$main"

# DEPS-SELFHEAL-01: install_deps makes the pinned commons tag worktrees, installs, and deletes node_modules and retries once when an install fails or leaves a dangling link.
deps_lib="$bin/deps.sh"
[[ -f "$deps_lib" ]] || deps_lib="$main/scripts/lib/deps.sh"
if [[ -f "$deps_lib" ]]; then source "$deps_lib"
else
  DEPS_ERROR=""; DEPS_LAST_RC=0
  install_deps() { local dir="$1"; shift; bounded_run "${DEPS_INSTALL_SECONDS:-600}" "${DEPS_INSTALL_LABEL:-bun install}" bash -c 'cd "$1" && shift && bun install --frozen-lockfile "$@"' _ "$dir" "$@"; }
  deps_current() { return 1; }
  deps_ensure() { install_deps "$1" --force; }
fi

refresh_snapshot() {
  local script="$1" src="${2:-scripts/$1}" current="$bin/$1" tmp="$bin/$1.new"
  mkdir -p "$bin"
  local interval="${MAIPAI_REFRESH_FETCH_SECONDS:-1800}" now last_fetch ref fetch_rc
  [[ "$interval" =~ ^[0-9]+$ ]] || interval=1800
  now="$(date +%s)"
  last_fetch="$(cat "$bin/.last-refresh-fetch" 2>/dev/null || true)"
  if [[ -z "${REFRESH_SKIP_FETCH:-}" ]] && { [[ "${REFRESH_FETCH:-0}" == 1 ]] || [[ ! "$last_fetch" =~ ^[0-9]+$ ]] || (( now < last_fetch || now - last_fetch >= interval )); }; then
    GITNET_TRIES=1 GITNET_TIMEOUT=30 GITNET_LABEL="refresh fetch" gitnet -C "$main" fetch -q origin main >/dev/null 2>&1 && fetch_rc=0 || fetch_rc=$?
    printf '%s\n' "$now" > "$bin/.last-refresh-fetch"
  fi
  ref="$(pipeline_main_sha "$main" 2>/dev/null || true)"
  [[ -n "$ref" ]] || ref=origin/main
  if ! git -C "$main" show "$ref:$src" > "$tmp" 2>/dev/null || [[ ! -s "$tmp" ]]; then
    if ! git -C "$main" show "origin/main:$src" > "$tmp" 2>/dev/null || [[ ! -s "$tmp" ]]; then rm -f "$tmp"; return 1; fi
  fi
  if [[ ! -f "$current" ]] || ! cmp -s "$tmp" "$current"; then
    mv -f "$tmp" "$current" || { rm -f "$tmp"; return 1; }
    echo changed
  else
    rm -f "$tmp"
    echo unchanged
  fi
}

checkout_warm() {
  if [[ ! -e "$checkout/.git" ]]; then
    gitnet -C "$main" fetch origin || { error "could not fetch origin; check network and git credentials, then retry checkout."; return 1; }
    git -C "$main" worktree add --detach "$checkout" origin/main || { error "could not create warm checkout at $checkout; remove a stale path and retry."; return 1; }
  fi
  if [[ -z "${MAIPAI_LAND_SKIP_INSTALL:-}" ]]; then
    local d
    for d in backend frontend; do
      [[ -d "$checkout/$d" ]] || continue
      # INSTALL-STAMP-01: install only when node_modules was not installed from this tree's package.json and bun.lock (lib/deps.sh).
      DEPS_INSTALL_SECONDS="${MAIPAI_LAND_INSTALL_SECONDS:-600}" DEPS_INSTALL_LABEL="bun install $d (warm checkout)" deps_ensure "$checkout/$d" || { error "bun install failed or timed out in $d${DEPS_ERROR:+ ($DEPS_ERROR)}; repair dependencies in $checkout and retry."; return 1; }
    done
  fi
}

# QUEUE-TIME-01 (2026-11-12): a landing record keeps the time it waited in the queue apart from the time the lander spent on it, and the
# seconds of each phase, so "slow landing" can be split into "waited" and "ran", and the run into fetch, rebase, generate, check, push.
# Read from the entry's globals (set in run_one); printed as one JSON object that both the note and landings.jsonl merge.
entry_extra_json() {
  python3 - "${entry_requested_at:-}" "${entry_started:-0}" "${phase_times:-}" "${entry_express:-0}" "${entry_label:-}" "${entry_github:-}" "${entry_generated:-}" "${entry_check_reused:-}" <<'PY'
import datetime, json, sys, time
requested, started, phases, express, label, github, generated, reused = sys.argv[1:]
now = int(time.time()); started = int(started or 0) or now
def iso(t): return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
out = dict(started_at=iso(started), finished_at=iso(now), run_seconds=now - started, express=express == '1')
try:
    req = int(datetime.datetime.fromisoformat(requested.replace('Z', '+00:00')).timestamp())
    out.update(requested_at=requested, queue_seconds=max(0, started - req))
except Exception:
    out.update(requested_at=None, queue_seconds=None)
p = {}
for line in phases.splitlines():
    if '\t' in line:
        k, v = line.rsplit('\t', 1)
        try: p[k] = p.get(k, 0) + int(v)
        except ValueError: pass
out['phases'] = p
if label: out['label'] = label
if github: out['github'] = github
out['generated_files'] = [g for g in generated.split(',') if g]
if reused: out['static_check_reused_from'] = reused
print(json.dumps(out))
PY
}

atomic_json_note() {
  local branch="$1" sha="$2" status="$3" reason="$4" main_sha="$5" tail_file="$6" seconds="$7" landing_note="${8:-}"
  local slug="${branch//\//-}" json_tmp md_tmp finished check_tail extra
  local json="$data/notes/$slug.json" md="$data/notes/$slug.md"
  finished="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  check_tail="$(tail -n 40 "$tail_file" 2>/dev/null || true)"
  extra="$(entry_extra_json 2>/dev/null || echo '{}')"
  json_tmp="$(mktemp "$data/notes/.note.XXXXXX")"
  md_tmp="$(mktemp "$data/notes/.note.XXXXXX")"
python3 - "$json_tmp" "$branch" "$sha" "$status" "$reason" "$main_sha" "$check_tail" "$seconds" "$finished" "$landing_note" "$extra" <<'PY'
import json, sys
with open(sys.argv[1], 'w') as f:
    note = dict(branch=sys.argv[2], sha=sys.argv[3], status=sys.argv[4], reason=sys.argv[5], main_sha=sys.argv[6], check_tail=sys.argv[7], seconds=int(sys.argv[8]), finished_at=sys.argv[9], note=sys.argv[10])
    try: extra = json.loads(sys.argv[11])
    except Exception: extra = {}
    extra.pop('finished_at', None)
    note.update(extra)
    json.dump(note, f)
    f.write('\n')
PY
  {
    printf '# %s: %s\n\n' "$status" "$branch"
    printf -- '- Branch: `%s`\n- SHA: `%s`\n- Main SHA: `%s`\n- Reason: %s\n' "$branch" "$sha" "$main_sha" "$reason"
    [[ -z "${entry_label:-}" || "$status" != landed ]] || printf -- '- What was checked: %s\n' "$entry_label"
    [[ -z "${entry_github:-}" ]] || printf -- '- GitHub main: %s\n' "$entry_github"
    printf '%s' "$extra" | python3 -c 'import json,sys
try: x=json.load(sys.stdin)
except Exception: sys.exit(0)
q=x.get("queue_seconds"); r=x.get("run_seconds")
print("- Waited in the queue: %ss; ran: %ss" % ("unknown" if q is None else q, r))
p=x.get("phases") or {}
if p: print("- Phases: " + ", ".join("%s %ss" % (k, v) for k, v in p.items()))' 2>/dev/null || true
    [[ -z "$landing_note" ]] || printf -- '- Note: %s\n' "$landing_note"
    printf '\n'
    printf '## Last 40 lines of check output\n\n```text\n%s\n```\n' "$check_tail"
  } > "$md_tmp"
  mv -f "$json_tmp" "$json"
  mv -f "$md_tmp" "$md"
  ring_waiters || true
}

log_line() {
  local extra
  extra="$(entry_extra_json 2>/dev/null || echo '{}')"
  python3 - "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$extra" <<'PY'
import json, sys
with open(sys.argv[1], 'a') as f:
    row = dict(ts=sys.argv[2], branch=sys.argv[3], sha=sys.argv[4], main_sha=sys.argv[5], status=sys.argv[6], seconds=int(sys.argv[7]), reason=sys.argv[8])
    try: row.update(json.loads(sys.argv[9]))
    except Exception: pass
    f.write(json.dumps(row) + '\n')
PY
}

# DISK-WAIT-01: wake every blocked waiter whose condition now holds. Waiters (land.sh wait, pipeline.sh wait) leave <pid>.want and <pid>.fifo in $data/waiters.
# The write opens the FIFO non-blocking, so a waiter that went away never blocks the lander; files of dead pids are removed.
ring_waiters() {
  local wdir="$data/waiters"
  [[ -d "$wdir" ]] || return 0
  ls "$wdir"/*.want >/dev/null 2>&1 || return 0
  python3 - "$wdir" "$data" "${MAIPAI_WATCH_DATA:-$main/data-scratch/watch}" <<'PY' || true
import glob, json, os, sys
wdir, data, watch = sys.argv[1:]
def notes():
    for f in glob.glob(os.path.join(data, 'notes', '*.json')):
        try: yield json.load(open(f))
        except Exception: pass
def rd(p):
    try: return open(p).read().strip()
    except OSError: return ''
def holds(kind, a):
    if kind == 'sha':
        for n in notes():
            if n.get('sha') == a[0] and n.get('status') == 'landed': return 'landed ' + a[0]
        try:
            for line in open(os.path.join(data, 'landings.jsonl')):
                try: r = json.loads(line)
                except Exception: continue
                if r.get('sha') == a[0] and r.get('status') == 'landed': return 'landed ' + a[0]
        except OSError: pass
    elif kind == 'note':
        for n in notes():
            if n.get('branch') == a[0] and n.get('sha') == a[1]: return n.get('status', '')
    elif kind == 'branch':
        for n in notes():
            if n.get('branch') == a[0]: return n.get('status', '')
    elif kind == 'queue-empty':
        if not glob.glob(os.path.join(data, 'queue', '*.json')): return 'queue empty'
    elif kind == 'main-green':
        run = rd(os.path.join(watch, 'last-run'))
        if run and run == rd(os.path.join(watch, 'last-green')): return 'main green at ' + run[:7]
    return ''
for want in glob.glob(os.path.join(wdir, '*.want')):
    base = want[:-5]; fifo = base + '.fifo'
    try: pid = int(os.path.basename(base))
    except ValueError: continue
    alive = True
    try: os.kill(pid, 0)
    except ProcessLookupError: alive = False
    except PermissionError: pass
    if not alive:
        for f in (want, fifo):
            try: os.unlink(f)
            except OSError: pass
        continue
    parts = rd(want).split('\t')
    if not parts[0]: continue
    if parts[0] == 'github':
        continue
    msg = holds(parts[0], parts[1:])
    if not msg: continue
    try:
        fd = os.open(fifo, os.O_WRONLY | os.O_NONBLOCK)
    except OSError:
        continue
    try: os.write(fd, (msg + '\n').encode())
    except OSError: pass
    finally: os.close(fd)
PY
}

# GEN-DATADIR-01: a landing's generate step runs with a private MAIPAI_DATA_DIR (see run_one). A killed lander can leave its scratch
# directory behind; anything older than a day is removed at the start of each landing.
sweep_gen_scratch() {
  find "$data" -maxdepth 1 -type d -name '.gen-settings.*' -mtime +0 -exec rm -rf {} + 2>/dev/null || true
  return 0
}

# DISK-REMOVE-01: remove finished worktrees after a landing. Best effort: errors are logged, a landing never fails because of it.
sweep_worktrees() {
  [[ -f "$main/scripts/pipeline.sh" ]] || return 0
  bounded_run "${MAIPAI_LAND_SWEEP_SECONDS:-600}" "worktree sweep" bash -c 'cd "$1" && nice -n 10 bash scripts/pipeline.sh sweep' _ "$main" >>"$data/lander.log" 2>&1 || echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) worktree sweep failed or timed out; see above" >> "$data/lander.log"
  return 0
}

# After the fast-forward, reinstall in backend and frontend when node_modules was not installed from the package files now on main (INSTALL-STAMP-01, lib/deps.sh), so
# scripts in the main checkout keep working across a pin bump even after an earlier failed install. Never fails the landing: it is already on main.
reinstall_main_dependencies() {
  local d done_dirs=()
  [[ -z "${MAIPAI_LAND_SKIP_INSTALL:-}" ]] || return 0
  for d in backend frontend; do
    [[ -d "$main/$d" ]] || continue
    deps_current "$main/$d" && continue
    # --force: a pinned commons package is a file: dependency, and a plain install keeps the old snapshot when only the pin path changed (docs/PINNING.md).
    if DEPS_INSTALL_SECONDS="${MAIPAI_LAND_INSTALL_SECONDS:-600}" DEPS_INSTALL_LABEL="bun install $d (main checkout)" install_deps "$main/$d" --force >/dev/null 2>&1; then done_dirs+=("$d")
    else echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) main checkout install failed in $d${DEPS_ERROR:+ ($DEPS_ERROR)}; run bun install there" >> "$data/lander.log"; fi
  done
  [[ ${#done_dirs[@]} -eq 0 ]] || echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) main checkout dependencies reinstalled (${done_dirs[*]})" >> "$data/lander.log"
}

update_main_checkout() {
  [[ "${MAIPAI_LAND_UPDATE_MAIN:-1}" == 0 ]] && return 0
  local branch head origin_main lock_path reason
  branch="$(git -C "$main" symbolic-ref --short -q HEAD 2>/dev/null || true)"
  head="$(git -C "$main" rev-parse HEAD 2>/dev/null || true)"
  if [[ -n "$branch" && "$branch" != main ]]; then reason="diverged (checked out $branch)"
  elif [[ -n "$(git -C "$main" status --porcelain --untracked-files=no 2>/dev/null)" ]]; then reason="dirty tracked tree"
  else
    lock_path="$(git -C "$main" rev-parse --git-path index.lock 2>/dev/null || true)"
    [[ "$lock_path" = /* ]] || lock_path="$main/$lock_path"
    if [[ -e "$lock_path" ]]; then reason="index is locked"
    else
      # OUTBOX-01: the main checkout follows the pipeline's main, so a landing shows here even while GitHub lags (the outbox does the fetching).
      origin_main="$(pipeline_main_sha "$main" 2>/dev/null || true)"
      if [[ -z "$branch" ]] && { [[ -z "$head" || -z "$origin_main" ]] || ! git -C "$main" merge-base --is-ancestor "$head" "$origin_main"; }; then reason="diverged (detached HEAD is not an ancestor of the landed main)"
      elif [[ -n "$origin_main" ]] && git -C "$main" merge --ff-only "$origin_main" >/dev/null 2>&1; then
        echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) main checkout fast-forwarded to $(git -C "$main" rev-parse --short HEAD)" >> "$data/lander.log"
        reinstall_main_dependencies
        return 0
      else reason="fast-forward failed"; fi
    fi
  fi
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) main checkout update skipped: $reason" >> "$data/lander.log"
}

# MODE-01: the operating mode (scripts/lib/mode.sh); unset (the pipeline as before the switch) when the helper or the file is missing.
lander_mode() {
  local lib="$main/scripts/lib/mode.sh"
  [[ -f "$lib" ]] || lib="$checkout/scripts/lib/mode.sh"
  [[ -f "$lib" ]] || { echo unset; return 0; }
  ( export MAIPAI_MODE_FILE="${MAIPAI_MODE_FILE:-$main/data-scratch/mode}"; source "$lib"; mode_get )
}

safety_surface_files() {
  local changed="$1" glob regex file matches=""
  local globs
  globs="$(git -C "$checkout" show "$(pipeline_main_sha "$checkout" 2>/dev/null || echo origin/main):scripts/wt.sh" 2>/dev/null | sed -n 's/^export WT_T2_GLOBS="\(.*\)"$/\1/p' | head -n 1)"
  if [[ -z "$globs" ]]; then
    echo "lander: T2 globs not found in scripts/wt.sh; treating every change as T2" >> "$data/lander.log"
    printf '%s' "$changed"
    return 0
  fi
  local -a t2globs
  set -f; read -r -a t2globs <<< "$globs"; set +f
  for file in $changed; do
    for glob in "${t2globs[@]}"; do
      regex="$(printf '%s' "$glob" | sed -E 's/[][(){}.+?^$|\\]/\\&/g; s/\*/.*/g')"
      if printf '%s\n' "$file" | grep -Eq "^${regex}$"; then
        matches="${matches:+$matches
}$file"
        break
      fi
    done
  done
  printf '%s' "$matches"
}

# GITNET-01: a long step runs in its own process group under a wall clock. On timeout only that group is signalled, the output
# says so on its last line, and the step fails like any other failure, so the entry bounces with the cause and the queue moves on.
bounded_step() {
  local secs="$1" label="$2" out="$3" rc=0
  shift 3
  # GUARD-STRAY-01: a sampler writes the three busiest processes just before the limit, so a timeout names its cause.
  local sampler="" top="$out.top" jobsh="${main:-.}/scripts/jobs/job.sh"
  [[ -f "$jobsh" ]] || jobsh="${checkout:-.}/scripts/jobs/job.sh"
  rm -f "$top"
  if (( secs > 20 )) && [[ -f "$jobsh" ]]; then
    ( sleep $(( secs - 10 )); bash "$jobsh" top-cpu 3 >"$top" 2>/dev/null ) >/dev/null 2>&1 &
    sampler=$!
  fi
  bounded_run "$secs" "$label" "$@" >"$out" 2>&1 || rc=$?
  [[ -z "$sampler" ]] || { kill "$sampler" 2>/dev/null || true; wait "$sampler" 2>/dev/null || true; }
  if (( rc == 124 )); then
    [[ ! -s "$top" ]] || cat "$top" >>"$out"
    echo "timed out after ${secs}s: $label" >>"$out"
  fi
  rm -f "$top"
  return "$rc"
}

timeout_note() { tail -n 1 "$1" 2>/dev/null | grep -E '^timed out after ' || true; }
# The busiest-process lines bounded_step captured before a timeout, as one "; busiest: ..." tail for the bounce text (empty otherwise).
culprit_note() { [[ -n "$(timeout_note "$1")" ]] || return 0; grep -E '^busiest: ' "$1" 2>/dev/null | sed 's/^busiest: //' | paste -sd '|' - | sed 's/|/ ; /g; s/^/; busiest at timeout: /' || true; }

# GUARD-STRAY-01: unmanaged test runs (raw `bun test` in a wt/ worktree or warm checkout, older than MAIPAI_STRAY_TEST_MINUTES) are dev
# leftovers; stop them before the safety tests start and write one line per pid into the entry's output.
stop_stray_tests() {
  local out="$1" jobsh="${main:-.}/scripts/jobs/job.sh"
  [[ -f "$jobsh" ]] || jobsh="${checkout:-.}/scripts/jobs/job.sh"
  [[ -f "$jobsh" ]] || return 0
  bash "$jobsh" strays --stop 2>&1 | grep -v '^no stray test runs' | sed 's/^/stray test run: /' >>"$out" || true
}

run_t2_tests() {
  local output="$1" command="${MAIPAI_LAND_T2_CMD:-bun scripts/gate/shardTests.ts --dir backend --root tests && bun scripts/gate/shardTests.ts --dir frontend --root .}"
  bounded_step "${MAIPAI_LAND_T2_SECONDS:-5400}" "safety-surface tests" "$output" env MAIPAI_GATE_MIN_SHARDS=8 MAIPAI_GATE_SHARD_PEAKS_DIR="$main/data-scratch/gate-stats/shard-peaks" bash -c 'cd "$1" && eval "$2"' _ "$checkout" "$command"
}

run_static_check() {
  local output="$1" cap="${MAIPAI_LAND_CHECK_SECONDS:-900}" command="${MAIPAI_LAND_CHECK_CMD:-}"
  # DUP-CHECK-01 (2026-11-12): the check judges the change against the main it was rebased on (not GitHub's main, which lags by up to a
  # batch), does not fetch again (the landing just did), and does not regenerate what this landing generated a moment ago.
  local -a check_env=(MAIPAI_GATE_NO_FETCH=1 MAIPAI_PRE_GENERATED=1)
  [[ -z "${LAND_DIFF_BASE:-}" ]] || check_env+=(MAIPAI_GATE_DIFF_BASE="$LAND_DIFF_BASE")
  [[ -z "${LAND_GEN_SETTINGS:-}" ]] || check_env+=(MAIPAI_PRE_SETTINGS_FILE="$LAND_GEN_SETTINGS")
  if [[ -n "$command" ]]; then
    bounded_step "$cap" "static check" "$output" env "${check_env[@]}" bash -c 'cd "$1" && eval "$2"' _ "$checkout" "$command"
  else
    MAIPAI_COMMONS_DIR="$(cd "$main/.." && pwd -P)/commons" MAIPAI_STANDARDS_DIR="$(cd "$main/.." && pwd -P)/.github" \
      bounded_step "$cap" "static check" "$output" env "${check_env[@]}" bash -c 'cd "$1" && bash scripts/check.sh --pre && (cd frontend && bunx eslint . --cache --cache-location .eslintcache)' _ "$checkout"
  fi
}

# CHECK-REUSE-01 (2026-11-12): a passing static check is remembered by the tree it checked and the tree of the main it was scoped
# against (the scope depends on both). The same pair again (a requeue after the landed main moved, a repeat request) reuses the pass
# instead of re-running the checks. Only a pass is remembered; a failed or unfinished check always runs again.
static_check_key_file() {
  local t b; t="$(git -C "$checkout" rev-parse 'HEAD^{tree}' 2>/dev/null)" || return 1; b="$(git -C "$checkout" rev-parse "$1^{tree}" 2>/dev/null)" || return 1
  printf '%s/check-ok/%s-%s' "$data" "$t" "$b"
}
static_check_cached() { local f; f="$(static_check_key_file "$1")" || return 1; [[ "${MAIPAI_LAND_CHECK_REUSE:-1}" == 1 && -s "$f" ]]; }
static_check_remember() {
  local f; f="$(static_check_key_file "$1")" || return 0
  mkdir -p "$data/check-ok"; git -C "$checkout" rev-parse HEAD >"$f" 2>/dev/null || true
  find "$data/check-ok" -type f -mtime +7 -delete 2>/dev/null || true
}

# RETENTION-GATE-01 (2026-12-23): the express landings run no test suite, and a change under backend/src/lib/ or backend/src/db/ once
# broke the retention proof (backend/tests/retentionProof.test.ts) hours before anyone saw main go red. So the express and checked lanes run the cheap proof
# files (the retention proof, the stray-script check and tests/bootGraph.test.ts, the fresh-process import-order check) before the ref moves (about 3 s, under the memory cap of scripts/lib/capped.sh). A real test failure blocks; only infrastructure trouble
# (no bun, a timeout, the memory cap stopping the run) lets the landing through, with a note. DIRECT landings are never blocked (section 26): they only log a warning. MAIPAI_LAND_RETENTION_CMD replaces the command (tests).
retention_gate_needed() { printf '%s\n' "$1" | grep -qE '^backend/src/(lib|db)/'; }
run_retention_gate() {
  local output="$1" command="${MAIPAI_LAND_RETENTION_CMD:-}"
  if [[ -z "$command" ]]; then
    command='files=(); for f in tests/retentionProof.test.ts tests/noStrayScripts.test.ts tests/bootGraph.test.ts; do [[ -f "backend/$f" ]] && files+=("$f"); done; (( ${#files[@]} )) || { echo "retention gate: no proof file in this tree"; exit 0; }; cd backend && bash ../scripts/lib/capped.sh -- bun test --bail --timeout 30000 "${files[@]}"'
    command -v bun >/dev/null 2>&1 || { echo "retention gate: bun is not installed here; skipped" >"$output"; return 0; }
  fi
  bounded_step "${MAIPAI_LAND_RETENTION_SECONDS:-90}" "retention gate" "$output" bash -c 'cd "$1" && eval "$2"' _ "$checkout" "$command"
}

# API-DOCS-GATE-01: the same lanes and conditions as the retention gate, for a diff under backend/src/: the API document generator imports the whole app, so an import-order crash
# (a value read from a module that is still loading) shows up here in about 2 s. The generator writes docs/api/openapi.json, so the command puts the file back afterwards: the checkout is left as it was.
# A real non-zero exit bounces; no bun, a timeout or the memory cap lets it through with a note; DIRECT only writes one line to lander.log. MAIPAI_LAND_GENDOCS_CMD replaces the command (tests).
gen_docs_gate_needed() { printf '%s\n' "$1" | grep -qE '^backend/src/'; }
run_gen_docs_gate() {
  local output="$1" command="${MAIPAI_LAND_GENDOCS_CMD:-}"
  if [[ -z "$command" ]]; then
    command -v bun >/dev/null 2>&1 || { echo "api docs gate: bun is not installed here; skipped" >"$output"; return 0; }
    command='[[ -f backend/scripts/gen-api-docs.ts ]] || { echo "api docs gate: no generator in this tree"; exit 0; }; T=$(mktemp -d); cp docs/api/openapi.json "$T/orig" 2>/dev/null; (cd backend && MAIPAI_DATA_DIR="$T/data" bun run scripts/gen-api-docs.ts); rc=$?; if [[ -f "$T/orig" ]]; then cp "$T/orig" docs/api/openapi.json; fi; rm -rf "$T"; exit $rc'
  fi
  bounded_step "${MAIPAI_LAND_GENDOCS_SECONDS:-90}" "api docs gate" "$output" bash -c 'cd "$1" && eval "$2"' _ "$checkout" "$command"
}

# SRC-TESTS-GATE-01: the lander's suites cover backend/tests only, so a co-located test under backend/src could go red unseen. For a diff under backend/src/ the
# express and checked lanes run the tests beside the changed files: a changed test file as it is, the same-stem .test.ts(x) of a changed source file, and, when
# backend/src/lib/failureCopy.ts changes, the pictures and videos folders plus backend/tests/noResourceWordsInUserCopy.test.ts (the same picks as scripts/test-changed.map).
# Tests listed in scripts/gate/known-red-src.json are left out. Bounded (MAIPAI_LAND_SRCTESTS_SECONDS, 90) under the memory cap. A real test failure bounces with the first failing
# line; no bun, a timeout or the memory cap lets the landing through with a note; DIRECT only logs a line. MAIPAI_LAND_SRCTESTS_CMD replaces the command (tests).
src_tests_gate_needed() { printf '%s\n' "$1" | grep -qE '^backend/src/'; }
src_tests_for() {
  local changed="$1" f stem t
  while IFS= read -r f; do
    [[ "$f" == backend/src/* ]] || continue
    case "$f" in *.d.ts) continue ;; esac
    if [[ "$f" == *.test.ts || "$f" == *.test.tsx ]]; then [[ -f "$checkout/$f" ]] && echo "${f#backend/}"; continue; fi
    stem="${f%.*}"
    for t in "$stem.test.ts" "$stem.test.tsx"; do [[ -f "$checkout/$t" ]] && echo "${t#backend/}"; done
    if [[ "$f" == backend/src/lib/failureCopy.ts ]]; then
      (cd "$checkout/backend" && find src/lib/pictures src/lib/videos \( -name '*.test.ts' -o -name '*.test.tsx' \) -type f 2>/dev/null)
      [[ -f "$checkout/backend/tests/noResourceWordsInUserCopy.test.ts" ]] && echo "tests/noResourceWordsInUserCopy.test.ts"
    fi
  done <<< "$changed" | sort -u | while IFS= read -r t; do
    grep -qF "\"file\": \"$t\"" "$checkout/scripts/gate/known-red-src.json" 2>/dev/null || echo "$t"
  done
}
run_src_tests_gate() {
  local output="$1" changed="$2" command="${MAIPAI_LAND_SRCTESTS_CMD:-}" files
  # bun 1.4 treats a bare path as a filter (and backend/bunfig.toml roots discovery at tests/), so the command gets ./-prefixed paths; known-red-src.json stays on the bare path.
  files="$(src_tests_for "$changed" | sed 's#^#./#' | tr '\n' ' ')"
  if [[ -z "$command" ]]; then
    if [[ -z "${files// /}" ]]; then echo "src tests gate: no co-located test for this change" >"$output"; return 0; fi
    command -v bun >/dev/null 2>&1 || { echo "src tests gate: bun is not installed here; skipped" >"$output"; return 0; }
    command='cd backend && MAIPAI_TEST_NO_PORTS=1 bash ../scripts/lib/capped.sh -- bun test --timeout 30000 $LAND_SRC_TESTS'
  fi
  LAND_SRC_TESTS="$files" bounded_step "${MAIPAI_LAND_SRCTESTS_SECONDS:-90}" "src tests gate" "$output" bash -c 'cd "$1" && eval "$2"' _ "$checkout" "$command"
}

# Express only: start the rebased commit's real entry on a scratch hub (scripts/boot-check.sh, about 30 s cold, 1 to 3 s warm). Bounded like
# every step; a timeout is a failure, never a pass. A tree without the script says so on the last line and is labelled accordingly.
run_boot_check() {
  local output="$1" command="${MAIPAI_LAND_BOOT_CMD:-}"
  if [[ -z "$command" ]]; then
    if [[ ! -f "$checkout/scripts/boot-check.sh" ]]; then echo "boot check: none in this tree" >"$output"; return 0; fi
    command="bash scripts/boot-check.sh"
  fi
  bounded_step "${MAIPAI_LAND_BOOT_SECONDS:-180}" "boot check" "$output" bash -c 'cd "$1" && eval "$2"' _ "$checkout" "$command"
}

# What an express landing may not carry (the rules rush-ship.sh enforced before SINGLE-WRITER-01): docs/design/RULES.md never (only the
# owner changes a rule), and a safety, auth or credential file (the T2 globs minus the pipeline scripts) only with the owner's word in that
# turn (MAIPAI_RUSH_SAFETY_OK=1 when land.sh --express queued it). Prints the refusal, or nothing.
express_refusal() {
  local changed="$1" ok="$2" f
  if printf '%s\n' "$changed" | grep -qx 'docs/design/RULES.md'; then
    echo "express refused: this change edits docs/design/RULES.md; only the owner changes a rule. Use the normal landing (bash scripts/land.sh)."; return 0
  fi
  [[ "$ok" == 1 ]] && return 0
  f="$(safety_surface_files "$changed" | grep -vE '^(scripts/|docs/design/RULES\.md$)' | head -n 1 || true)"
  [[ -z "$f" ]] || echo "express refused: $f is a safety, auth or credential file; those need the owner's word in that turn (MAIPAI_RUSH_SAFETY_OK=1) or land it with bash scripts/land.sh --checked (the normal lane with every check, in any mode). If you did set the variable: it must be on that land.sh call, and a later land.sh call for the branch replaces the request and drops it."
}


static_check_reason() {
  local output="$1" last_line note
  note="$(timeout_note "$output")"
  if [[ -n "$note" ]]; then printf 'static check %s%s' "$note" "$(culprit_note "$output")"; return; fi
  last_line="$(sed -n '/^== /p' "$output" | tail -n 1 | sed 's/^== //')"
  printf 'static check failed%s' "${last_line:+ at $last_line}"
}

# A network failure (timeout after the bounded retries) does not bounce the entry at once: it goes to the back of the queue for a
# growing pause, so one stalled connection never blocks the entries behind it, and after MAIPAI_LAND_DEFER_MAX tries it bounces with the cause.
defer_dir() { printf '%s/deferred' "$data"; }
net_fail() {
  local request="$1" branch="$2" sha="$3" what="$4" started="$5" output="$6" base n reason
  base="$(basename "$request")"; mkdir -p "$(defer_dir)"
  if (( GITNET_TIMED_OUT )); then reason="git $what timed out; GitHub did not answer in time"; else reason="could not $what origin; check network and git credentials"; fi
  n="$(cat "$(defer_dir)/$base.n" 2>/dev/null || echo 0)"; n=$(( n + 1 ))
  if (( n >= ${MAIPAI_LAND_DEFER_MAX:-3} )); then
    bounce "$request" "$branch" "$sha" "$reason (gave up after $n tries); run land.sh again when the network is back" "$started" "$output"
    return 0
  fi
  printf '%s\n' "$n" >"$(defer_dir)/$base.n"
  printf '%s\n' $(( $(date +%s) + ${MAIPAI_LAND_DEFER_SECONDS:-120} * n )) >"$(defer_dir)/$base.until"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) deferred $branch (try $n): $reason" >> "$data/lander.log"
  echo "deferred: $branch (try $n): $reason"
}

# An entry that cannot land until a person acts (GitHub's main and the landed main diverged) waits without being bounced; the
# status page prints the reason next to it. The pause repeats, so it lands by itself once the cause is cleared.
hold_entry() {
  local request="$1" branch="$2" reason="$3" base
  base="$(basename "$request")"; mkdir -p "$(defer_dir)"
  printf '%s\n' $(( $(date +%s) + ${MAIPAI_LAND_HOLD_SECONDS:-300} )) >"$(defer_dir)/$base.until"
  printf '%s\n' "$reason" >"$(defer_dir)/$base.reason"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) held $branch: $reason" >> "$data/lander.log"
  echo "held: $branch: $reason"
}

# FAIR-LANE-01 (2026-11-12): which request runs next. Oldest first among requests not waiting out a pause, with two lanes:
#   - an express request (queue file 0-<ms>-<branch>.json, only from land.sh --express, the owner's explicit flag) goes ahead of normal ones,
#   - but at most MAIPAI_LAND_EXPRESS_MAX_RUN (2) express landings in a row while a normal one waits, and
#   - a normal request that has waited MAIPAI_LAND_NORMAL_MAX_WAIT seconds (600) goes next regardless.
# The choice is made only BETWEEN landing transactions: one entry's fetch, rebase, generate, check, ref move and push run to the end (or to a
# clean bounce or an "unfinished" time cap) before the next entry is chosen, so nothing else moves the landed main or the rebased candidate
# while it is being validated. An express entry therefore waits for the running transaction, a T2 one included. Requests for one branch
# coalesce to the newest (land.sh replaces, run_once takes the newest).
queue_ms() { local b="${1##*/}"; b="${b#0-}"; b="${b%%-*}"; [[ "$b" =~ ^[0-9]+$ ]] && echo "$b" || echo 0; }
express_streak() { local n; n="$(cat "$data/express-streak" 2>/dev/null || echo 0)"; [[ "$n" =~ ^[0-9]+$ ]] && echo "$n" || echo 0; }
next_request() {
  local f now until first_express="" first_normal="" waited
  now="$(date +%s)"
  while IFS= read -r f; do
    until="$(cat "$(defer_dir)/$(basename "$f").until" 2>/dev/null || echo 0)"
    [[ "$until" =~ ^[0-9]+$ ]] || until=0
    (( until <= now )) || continue
    if [[ "${f##*/}" == 0-* ]]; then [[ -n "$first_express" ]] || first_express="$f"
    else [[ -n "$first_normal" ]] || first_normal="$f"; fi
  done < <(find "$data/queue" -maxdepth 1 -type f -name '*.json' -print | sort)
  if [[ -n "$first_normal" ]]; then
    waited=$(( now - $(queue_ms "$first_normal") / 1000 ))
    if [[ -z "$first_express" ]] || (( waited >= ${MAIPAI_LAND_NORMAL_MAX_WAIT:-600} )) || (( $(express_streak) >= ${MAIPAI_LAND_EXPRESS_MAX_RUN:-2} )); then printf '%s' "$first_normal"; return 0; fi
  fi
  printf '%s' "$first_express"
}

# One line the status page reads: branch, when the entry started, when the phase last changed, the phase.
# Each phase change also closes the previous phase's clock (QUEUE-TIME-01): phase_times holds "<phase>\t<seconds>" lines for the record.
phase() {
  local now; now="$(date +%s)"
  phase_close "$now"
  phase_name="$1"; phase_t0="$now"
  printf '%s\t%s\t%s\t%s\n' "${current_branch:-}" "${entry_started:-0}" "$now" "$1" >"$data/current-entry.tmp" && mv -f "$data/current-entry.tmp" "$data/current-entry"
}
phase_close() {
  local now="${1:-$(date +%s)}"
  if [[ -n "${phase_name:-}" ]]; then phase_times="${phase_times:+$phase_times
}${phase_name}	$(( now - ${phase_t0:-$now} ))"; fi
  phase_name=""
}

bounce() {
  local request="$1" branch="$2" sha="$3" reason="$4" started="$5" output="$6" main_sha seconds slug landing_note
  landing_note="$(python3 - "$request" <<'PY'
import json, sys
try: print(json.load(open(sys.argv[1])).get('note', ''))
except Exception: print('')
PY
)"
  main_sha="$(pipeline_main_sha "$checkout" 2>/dev/null || true)"; [[ -n "$main_sha" ]] || main_sha="$(git -C "$checkout" rev-parse HEAD 2>/dev/null || echo unknown)"
  seconds=$(( $(date +%s) - started )); slug="${branch//\//-}"
  phase_close; entry_label=""
  # UNFINISHED-01 (2026-11-12): a step that hit its time cap did not fail and did not pass: the record says "unfinished", and nothing
  # that reads it (land.sh, pipeline.sh wait, ship.sh) treats it as landed. It never switches the entry to another lane either.
  local verdict=bounced
  [[ -z "$(timeout_note "$output")" ]] || verdict=unfinished
  atomic_json_note "$branch" "$sha" "$verdict" "$reason" "$main_sha" "$output" "$seconds" "$landing_note"
  log_line "$data/landings.jsonl" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$branch" "$sha" "$main_sha" "$verdict" "$seconds" "$reason"
  rm -f "$request" "$(defer_dir)/$(basename "$request")".n "$(defer_dir)/$(basename "$request")".until "$(defer_dir)/$(basename "$request")".reason
  echo "$verdict: $branch at $sha: $reason"
}

# OUTBOX-01 (2026-11-01): a landing is complete when the change is on the pipeline's own main (refs/pipeline/main, see gitnet.sh),
# verified, and visible to the watcher, new worktrees and dev. Getting it to GitHub is the outbox's job: it pushes the tip in order
# (fast-forward only, never forced), retries with a growing pause, and never holds up the next landing. A slow or failed push only
# makes `pipeline.sh status` say how far main is ahead of GitHub.
outbox_dir="$data/outbox"
mkdir -p "$outbox_dir"
outbox_clear() { rm -f "$outbox_dir/pending-since" "$outbox_dir/tries" "$outbox_dir/next-try" "$outbox_dir/last-error" "$outbox_dir/diverged"; }
outbox_mark_pending() { [[ -s "$outbox_dir/pending-since" ]] || date +%s >"$outbox_dir/pending-since"; }
outbox_log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) outbox: $1" >> "$data/lander.log"; }

# After a successful push: branches that landed leave GitHub too (best effort; a branch that never reached GitHub is simply absent).
outbox_delete_branches() {
  local list="$outbox_dir/delete-branches" branch
  [[ -s "$list" ]] || return 0
  while IFS= read -r branch; do
    [[ "$branch" == wt/* ]] || continue
    GITNET_TRIES=1 GITNET_TIMEOUT=45 GITNET_LABEL="delete remote branch" gitnet -C "$checkout" push origin --delete "$branch" >/dev/null 2>&1 || true
  done <"$list"
  rm -f "$list"
}

outbox_flush() {
  local force="${1:-}" now next p o cur n delay errfile reason
  now="$(date +%s)"
  p="$(git -C "$checkout" rev-parse --verify -q "$PIPELINE_MAIN_REF^{commit}" 2>/dev/null || true)"
  if [[ -z "$p" ]]; then outbox_clear; return 0; fi
  if [[ "$force" != force ]]; then
    next="$(cat "$outbox_dir/next-try" 2>/dev/null || echo 0)"; [[ "$next" =~ ^[0-9]+$ ]] || next=0
    (( next <= now )) || return 0
  fi
  GITNET_TRIES=1 GITNET_TIMEOUT=30 GITNET_LABEL="outbox fetch" gitnet -C "$checkout" fetch -q origin main >/dev/null 2>&1 || true
  o="$(git -C "$checkout" rev-parse --verify -q 'origin/main^{commit}' 2>/dev/null || true)"
  if [[ -n "$o" ]]; then
    if [[ "$o" == "$p" ]] || git -C "$checkout" merge-base --is-ancestor "$p" "$o" 2>/dev/null; then
      # GitHub already has everything this flush started with (or more). A landing may have moved the ref meanwhile, so the ref only
      # follows GitHub when it still holds the value this flush read, and pending state is cleared only when nothing newer is waiting.
      [[ "$o" == "$p" ]] || git -C "$checkout" update-ref "$PIPELINE_MAIN_REF" "$o" "$p" 2>/dev/null || true
      cur="$(git -C "$checkout" rev-parse --verify -q "$PIPELINE_MAIN_REF^{commit}" 2>/dev/null || true)"
      if [[ "$cur" == "$p" || "$cur" == "$o" ]]; then outbox_clear; else date +%s >"$outbox_dir/pending-since"; fi
      outbox_delete_branches; return 0
    fi
    if ! git -C "$checkout" merge-base --is-ancestor "$o" "$p" 2>/dev/null; then
      outbox_mark_pending
      date +%s >"$outbox_dir/diverged"
      # Look again in five minutes (not every poll): the cause needs a person, and a reset-to-github clears this pause.
      printf '%s\n' $(( $(date +%s) + ${MAIPAI_LAND_HOLD_SECONDS:-300} )) >"$outbox_dir/next-try"
      outbox_log "STUCK: GitHub main (${o:0:7}) has commits the landed main (${p:0:7}) does not contain; nothing is force-pushed. See bash scripts/pipeline.sh outbox"
      return 1
    fi
  fi
  rm -f "$outbox_dir/diverged"
  outbox_mark_pending
  errfile="$(mktemp "$data/.outbox.XXXXXX")"
  # BATCH-BACKUP-01: the commons tags and the Stack commit this main pins go to GitHub first, so GitHub's main never names a pin GitHub lacks.
  if ! outbox_push_pins "$p" >"$errfile" 2>&1; then
    reason="$(grep -v '^[[:space:]]*$' "$errfile" | tail -n 1 | cut -c1-200)"
    cat "$errfile" >> "$data/lander.log" 2>/dev/null || true; rm -f "$errfile"
    outbox_fail "${reason:-a pinned commit is not on GitHub}"
    return 1
  fi
  if GITNET_TRIES=2 GITNET_LABEL="push main (outbox)" gitnet -C "$checkout" push origin "$p:refs/heads/main" >"$errfile" 2>&1; then
    date +%s >"$outbox_dir/last-push"
    cat "$errfile" >> "$data/lander.log" 2>/dev/null || true
    rm -f "$errfile" "$outbox_dir/tries" "$outbox_dir/next-try" "$outbox_dir/last-error"
    cur="$(git -C "$checkout" rev-parse --verify -q "$PIPELINE_MAIN_REF^{commit}" 2>/dev/null || true)"
    if [[ "$cur" == "$p" ]]; then outbox_clear; else date +%s >"$outbox_dir/pending-since"; fi
    outbox_log "pushed ${p:0:7} to GitHub"
    outbox_delete_branches
    # Worktrees whose branch just reached GitHub's main can go now (the sweep needs the branch tip on origin/main).
    if [[ "${serving:-0}" == 1 ]]; then : >"$outbox_dir/want-sweep"; fi
    return 0
  fi
  reason="$(grep -v '^[[:space:]]*$' "$errfile" | tail -n 1 | cut -c1-200)"
  cat "$errfile" >> "$data/lander.log" 2>/dev/null || true
  rm -f "$errfile"
  outbox_fail "${reason:-the push failed}"
  return 1
}

# A failed push (or pin push) waits 30 s, then 60, 120 and so on up to 15 minutes before the next try.
outbox_fail() {
  local reason="$1" n delay
  n="$(cat "$outbox_dir/tries" 2>/dev/null || echo 0)"; [[ "$n" =~ ^[0-9]+$ ]] || n=0; n=$(( n + 1 ))
  delay=$(( ${MAIPAI_LAND_OUTBOX_BASE_SECONDS:-30} * (1 << (n > 6 ? 5 : n - 1)) ))
  (( delay <= ${MAIPAI_LAND_OUTBOX_MAX_SECONDS:-900} )) || delay="${MAIPAI_LAND_OUTBOX_MAX_SECONDS:-900}"
  printf '%s\n' "$n" >"$outbox_dir/tries"
  printf '%s\n' $(( $(date +%s) + delay )) >"$outbox_dir/next-try"
  printf '%s\n' "$reason" >"$outbox_dir/last-error"
  outbox_log "push of ${p:0:7} failed (try $n, next in ${delay}s): $reason"
}

# BATCH-BACKUP-01 (2026-11-12): what Home's main pins must exist on GitHub before that main does, or an install from GitHub fails.
# Commons pins are tags (file:../../commons-tags/<workspace>-<tag>); the Stack pin is a commit (STACK_TAG in scripts/install.sh).
# Each pin is checked once (ls-remote) and remembered in outbox/pins-ok; a missing commons tag that exists locally is pushed as that tag,
# a Stack commit that no GitHub ref holds is pushed as the tag home-pin-<sha>. Never a branch, never forced. A sibling repo that is not
# cloned here is skipped with a log line (nothing to push from). Any other failure keeps Home's push back and is retried like one.
outbox_push_pins() {
  local tip="$1" parent commons stack ok="$outbox_dir/pins-ok" line kind name tag sha
  parent="$(cd "$main/.." && pwd -P)"
  commons="${MAIPAI_COMMONS_REPO:-$parent/commons}"; stack="${MAIPAI_STACK_REPO:-$parent/stack}"
  touch "$ok"
  while IFS=$'\t' read -r kind name; do
    [[ -n "$kind" && -n "$name" ]] || continue
    grep -qxF "$kind $name" "$ok" 2>/dev/null && continue
    case "$kind" in
      commons)
        tag="$name"
        [[ -e "$commons/.git" ]] || { outbox_log "pin check skipped: no commons clone at $commons for tag $tag"; continue; }
        if [[ -n "$(GITNET_TRIES=2 GITNET_TIMEOUT=30 GITNET_LABEL="ls-remote commons tag" gitnet -C "$commons" ls-remote origin "refs/tags/$tag")" ]]; then echo "$kind $name" >>"$ok"; continue; fi
        git -C "$commons" rev-parse --verify -q "refs/tags/$tag" >/dev/null || { echo "pinned commons tag $tag is on neither GitHub nor this Mac; push it from commons, then the outbox retries"; return 1; }
        GITNET_TRIES=2 GITNET_LABEL="push commons tag $tag" gitnet -C "$commons" push origin "refs/tags/$tag:refs/tags/$tag" || { echo "could not push the pinned commons tag $tag to GitHub"; return 1; }
        outbox_log "pushed pinned commons tag $tag to GitHub"; echo "$kind $name" >>"$ok" ;;
      stack)
        sha="$name"
        [[ -e "$stack/.git" ]] || { outbox_log "pin check skipped: no stack clone at $stack for ${sha:0:7}"; continue; }
        GITNET_TRIES=2 GITNET_TIMEOUT=60 GITNET_LABEL="fetch stack" gitnet -C "$stack" fetch -q origin >/dev/null 2>&1 || { echo "could not fetch the Stack repo to check its pinned commit ${sha:0:7}"; return 1; }
        if [[ -n "$(git -C "$stack" branch -r --contains "$sha" 2>/dev/null)" || -n "$(GITNET_TRIES=1 GITNET_TIMEOUT=30 gitnet -C "$stack" ls-remote origin "refs/tags/home-pin-$sha" 2>/dev/null)" ]]; then echo "$kind $name" >>"$ok"; continue; fi
        git -C "$stack" cat-file -e "$sha^{commit}" 2>/dev/null || { echo "pinned Stack commit ${sha:0:7} is on neither GitHub nor this Mac; push it from the Stack repo, then the outbox retries"; return 1; }
        GITNET_TRIES=2 GITNET_LABEL="push stack pin ${sha:0:7}" gitnet -C "$stack" push origin "$sha:refs/tags/home-pin-$sha" || { echo "could not push the pinned Stack commit ${sha:0:7} to GitHub"; return 1; }
        outbox_log "pushed pinned Stack commit ${sha:0:7} to GitHub as tag home-pin-$sha"; echo "$kind $name" >>"$ok" ;;
    esac
  done < <(outbox_pins_of "$tip")
  return 0
}

# Prints "commons<TAB><tag>" and "stack<TAB><sha>" for every pin in the commit's tree (nothing when the files are absent).
outbox_pins_of() {
  local tip="$1" f
  for f in backend/package.json frontend/package.json; do
    git -C "$checkout" show "$tip:$f" 2>/dev/null | sed -nE 's#.*"file:\.\./\.\./commons-tags/[^/"]+-v([0-9][^/"]*)/([a-z-]+)".*#commons	\2-v\1#p'
  done | sort -u
  git -C "$checkout" show "$tip:scripts/install.sh" 2>/dev/null | sed -nE 's/^STACK_TAG="([0-9a-f]{40})".*/stack	\1/p' | head -n 1
}

# One flush at a time. The lock records the pid of the process that started it ($$ is the lander even inside the background subshell,
# and macOS bash 3.2 has no BASHPID); a lock whose lander is gone, or that is older than ten minutes (the push is bounded to far less), is taken over.
outbox_flush_locked() {
  local lock="$outbox_dir/flush.lock" holder rc=0
  if ! mkdir "$lock" 2>/dev/null; then
    holder="$(cat "$lock/pid" 2>/dev/null || true)"
    if [[ "$holder" =~ ^[0-9]+$ ]] && kill -0 "$holder" 2>/dev/null && [[ -z "$(find "$lock" -maxdepth 0 -mmin +10 2>/dev/null)" ]]; then return 0; fi
    rm -rf "$lock"; mkdir "$lock" 2>/dev/null || return 0
  fi
  echo "$$" >"$lock/pid"
  outbox_flush "$@" || rc=$?
  rm -rf "$lock"
  # The sweep runs after the lock is gone, so a slow sweep never holds up the next push.
  if [[ -e "$outbox_dir/want-sweep" ]]; then rm -f "$outbox_dir/want-sweep"; sweep_worktrees; fi
  return "$rc"
}

# After a landing. BATCH-BACKUP-01 (2026-11-12): the daemon does not push per landing; landed commits wait for the next batch (outbox_tick),
# at most one push every MAIPAI_LAND_BACKUP_SECONDS (300), and none at all while nothing is pending. run-once (tests, by hand) still pushes
# in the foreground. An express landing pushes synchronously (outbox_flush_sync) because ship.sh installs what GitHub has.
outbox_kick() {
  if [[ "${serving:-0}" == 1 ]]; then return 0; fi
  # Not forced: after a failed push the pause the outbox set still applies, so a landing never starts a push while GitHub is known to be down.
  outbox_flush_locked || true
}

# Due when something is pending, the backoff after a failure has passed, and the last push is at least one batch interval old.
outbox_batch_due() {
  local now next last interval="${MAIPAI_LAND_BACKUP_SECONDS:-300}"
  [[ -s "$outbox_dir/pending-since" ]] || return 1
  [[ "$interval" =~ ^[0-9]+$ ]] || interval=300
  now="$(date +%s)"; next="$(cat "$outbox_dir/next-try" 2>/dev/null || echo 0)"; [[ "$next" =~ ^[0-9]+$ ]] || next=0
  (( next <= now )) || return 1
  last="$(cat "$outbox_dir/last-push" 2>/dev/null || echo 0)"; [[ "$last" =~ ^[0-9]+$ ]] || last=0
  (( now - last >= interval ))
}

outbox_tick() {
  outbox_batch_due || return 0
  ( outbox_flush_locked >/dev/null 2>&1 ) & disown 2>/dev/null || true
}

# Express: push now and wait for it. A background batch that holds the flush lock is waited out (bounded), then this push runs forced
# (the pause after an earlier failure does not apply: someone is waiting on this one). Prints one line for the note.
outbox_flush_sync() {
  local lock="$outbox_dir/flush.lock" waited=0 holder p o
  # SHIP-FAST-03: no worktree sweep inside this push (it took about 38 of its 40 s); run_once sweeps after the landing is reported.
  local serving=0
  while [[ -d "$lock" ]] && (( waited < ${MAIPAI_LAND_EXPRESS_PUSH_WAIT:-120} )); do
    holder="$(cat "$lock/pid" 2>/dev/null || true)"
    [[ "$holder" =~ ^[0-9]+$ ]] && kill -0 "$holder" 2>/dev/null || break
    sleep 1; waited=$(( waited + 1 ))
  done
  outbox_flush_locked force >/dev/null 2>&1 || true
  p="$(git -C "$checkout" rev-parse --verify -q "$PIPELINE_MAIN_REF^{commit}" 2>/dev/null || true)"
  o="$(git -C "$checkout" rev-parse --verify -q 'origin/main^{commit}' 2>/dev/null || true)"
  if [[ -n "$o" && -n "${1:-}" ]] && git -C "$checkout" merge-base --is-ancestor "$1" "$o" 2>/dev/null; then echo "pushed (${o:0:7})"
  else echo "NOT pushed yet: $(cat "$outbox_dir/last-error" 2>/dev/null || echo 'the push did not finish'); the outbox retries"; fi
}

# Landed commits that GitHub does not have, found again after a restart that lost the pending marker.
outbox_resume_check() {
  case "$(pipeline_main_state "$checkout")" in
    ahead*|diverged) outbox_mark_pending ;;
  esac
}

outbox_cmd() {
  case "${1:-status}" in
    flush) outbox_flush_locked force || true; echo "outbox: $(outbox_summary)" ;;
    batch) if outbox_batch_due; then outbox_flush_locked || true; else echo "outbox: no batch due"; fi; echo "outbox: $(outbox_summary)" ;;
    status) echo "outbox: $(outbox_summary)" ;;
    reset-to-github)
      # Diverged only: park the landed-but-unpushed commits on a branch so nothing is lost, then follow GitHub's main.
      local o p parked
      GITNET_TRIES=1 GITNET_TIMEOUT=30 gitnet -C "$checkout" fetch -q origin main >/dev/null 2>&1 || true
      o="$(git -C "$checkout" rev-parse --verify -q 'origin/main^{commit}')" || { error "no origin/main to follow; fetch and retry."; return 1; }
      p="$(git -C "$checkout" rev-parse --verify -q "$PIPELINE_MAIN_REF^{commit}" 2>/dev/null || true)"
      if [[ -n "$p" && "$p" != "$o" ]] && ! git -C "$checkout" merge-base --is-ancestor "$p" "$o"; then
        parked="wt/outbox-parked-$(date -u +%Y%m%d-%H%M%S)"
        git -C "$checkout" branch "$parked" "$p" || { error "could not park the landed commits; nothing changed."; return 1; }
        echo "parked the landed commits on $parked (land it again with land.sh from a worktree of that branch)"
      fi
      git -C "$checkout" update-ref "$PIPELINE_MAIN_REF" "$o"
      outbox_clear
      echo "outbox: the pipeline's main now follows GitHub main at ${o:0:7}" ;;
    *) error "usage: bash scripts/lander.sh outbox [status|flush|batch|reset-to-github]"; return 2 ;;
  esac
}

outbox_summary() {
  local state since now next tries err
  state="$(pipeline_main_state "$checkout")"; now="$(date +%s)"
  case "$state" in
    sync|unknown) echo "GitHub main is in sync" ;;
    diverged) echo "STUCK: GitHub main and the landed main diverged" ;;
    ahead*)
      since="$(cat "$outbox_dir/pending-since" 2>/dev/null || echo "$now")"; [[ "$since" =~ ^[0-9]+$ ]] || since="$now"
      tries="$(cat "$outbox_dir/tries" 2>/dev/null || echo 0)"; next="$(cat "$outbox_dir/next-try" 2>/dev/null || echo 0)"; err="$(cat "$outbox_dir/last-error" 2>/dev/null || true)"
      echo "main is ahead of GitHub by ${state#ahead } commits (oldest $(( (now - since) / 60 )) min), push retrying (try $tries${err:+, last error: $err})" ;;
  esac
}

run_one() {
  local request="$1" safety_ok=0 entry_checked=0 entry_express=0 boot_note="" gen_settings="" base base_state ref_before local_branch branch sha started output origin_branch conflict reason check_cmd main_sha seconds attempt changed before_rebase after_rebase intersect landing_note last_line changed_files changed_file generated_commit backlog_sha item line found safety_files t2_started t2_seconds
  local -a done_items=() generated_paths=("docs/api/" "frontend/src/dev/elements-adoption.json" "docs/dev/code-map.md" "frontend/src/lib/settingCopy.generated.ts")
  started="$(date +%s)"; output="$(mktemp "$data/.check.XXXXXX")"
  if ! python3 - "$request" >"$data/.request-values" <<'PY'
import json, sys
try:
    v=json.load(open(sys.argv[1]))
    assert all(isinstance(v.get(k), str) and v[k] for k in ('branch','sha','worktree','requested_at'))
    assert isinstance(v.get('session'), str)
    assert isinstance(v.get('done', []), list) and all(isinstance(x, str) for x in v.get('done', []))
    assert isinstance(v.get('note', ''), str) and '\n' not in v.get('note', '') and '\r' not in v.get('note', '')
    print(v['branch']); print(v['sha']); print(v.get('note', '')); print(v['requested_at'])
    print('1' if v.get('express') is True else '0'); print('1' if v.get('safety_ok') is True else '0'); print('1' if v.get('checked') is True else '0')
    for item in v.get('done', []): print(item)
except Exception:
    sys.exit(1)
PY
  then
    mkdir -p "$data/queue/bad"
    mv "$request" "$data/queue/bad/$(basename "$request")"
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) invalid request $(basename "$request") moved to queue/bad; repair or remove it" >> "$data/lander.log"
    echo "lander.sh: invalid request moved to queue/bad; repair or remove it and inspect $data/lander.log" >&2
    rm -f "$output" "$data/.request-values"
    return 0
  fi
  branch="$(sed -n '1p' "$data/.request-values")"; sha="$(sed -n '2p' "$data/.request-values")"; landing_note="$(sed -n '3p' "$data/.request-values")"
  entry_requested_at="$(sed -n '4p' "$data/.request-values")"; entry_express="$(sed -n '5p' "$data/.request-values")"; safety_ok="$(sed -n '6p' "$data/.request-values")"; entry_checked="$(sed -n '7p' "$data/.request-values")"
  current_branch="$branch"; entry_started="$started"; phase_times=""; phase_name=""; entry_label=""; entry_github=""; entry_generated=""; entry_check_reused=""
  while IFS= read -r item; do done_items+=("$item"); done < <(tail -n +8 "$data/.request-values"); rm -f "$data/.request-values"
  if [[ "$entry_express" == 1 ]]; then printf '%s\t%s\n' "$branch" "$started" >"$data/current-express"; else rm -f "$data/current-express"; fi
  if [[ ! "$branch" == wt/* || ! "$sha" =~ ^[0-9a-fA-F]{40,64}$ ]]; then
    mkdir -p "$data/queue/bad"; mv "$request" "$data/queue/bad/$(basename "$request")"
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) malformed request $(basename "$request") moved to queue/bad; repair or remove it" >> "$data/lander.log"
    echo "lander.sh: malformed branch or sha moved to queue/bad; repair or remove it and inspect $data/lander.log" >&2
    rm -f "$output"; return 0
  fi
  phase "fetching origin"
  # OUTBOX-01: GitHub being slow or down does not stop a landing. The fetch refreshes what GitHub has; when it fails the landing
  # goes on from the pipeline's own main and the outbox catches GitHub up later.
  if ! GITNET_LABEL="fetch origin" gitnet -C "$checkout" fetch origin; then echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) GitHub did not answer the fetch; landing on the pipeline's own main" >> "$data/lander.log"; fi
  base_state="$(pipeline_main_state "$checkout")"
  if [[ "$base_state" == diverged && "$entry_express" == 1 ]]; then
    # SINGLE-WRITER-01: an express landing is waited on, so it is refused at once (never pushed over GitHub), with the repair.
    bounce "$request" "$branch" "$sha" "GitHub main has commits the landed main does not contain; nothing was pushed. Repair: bash scripts/pipeline.sh outbox reset-to-github (it parks the landed-but-unpushed commits on a wt/outbox-parked-* branch), then land again" "$started" "$output"; rm -f "$output"; return 0
  fi
  if [[ "$base_state" == diverged ]]; then
    hold_entry "$request" "$branch" "GitHub main has commits the landed main does not contain (STUCK); an owner must run bash scripts/pipeline.sh outbox reset-to-github"; rm -f "$output"; return 0
  fi
  ref_before="$(git -C "$checkout" rev-parse --verify -q "$PIPELINE_MAIN_REF^{commit}" 2>/dev/null || true)"
  base="$(pipeline_main_sha "$checkout")"
  if [[ -z "$base" ]]; then bounce "$request" "$branch" "$sha" "the lander has no main to land on; run bash scripts/pipeline.sh checkout and land.sh again" "$started" "$output"; rm -f "$output"; return 0; fi
  if git -C "$checkout" merge-base --is-ancestor "$sha" "$base"; then
    main_sha="$base"
    phase_close; entry_label="already on main"
    seconds=$(( $(date +%s) - started ))
    atomic_json_note "$branch" "$sha" landed "already on main" "$main_sha" "$output" "$seconds" "$landing_note"
    log_line "$data/landings.jsonl" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$branch" "$sha" "$main_sha" landed "$seconds" "already on main"
    rm -f "$request" "$output"
    echo "landed: $branch at $sha (already on main)"
    sweep_worktrees
    return 0
  fi
  # The branch's commits live in this repository (every worktree shares one object store), so the landing needs no GitHub copy of the branch.
  if ! git -C "$checkout" cat-file -e "$sha^{commit}" 2>/dev/null; then bounce "$request" "$branch" "$sha" "commit $sha is not in this repository; run land.sh again from the worktree" "$started" "$output"; rm -f "$output"; return 0; fi
  local_branch="$(git -C "$checkout" rev-parse --verify -q "refs/heads/$branch" 2>/dev/null || true)"
  origin_branch="$(git -C "$checkout" rev-parse --verify -q "origin/$branch" 2>/dev/null || true)"
  if [[ "$local_branch" != "$sha" && "$origin_branch" != "$sha" ]]; then bounce "$request" "$branch" "$sha" "branch $branch is no longer at $sha; run land.sh again" "$started" "$output"; rm -f "$output"; return 0; fi
  # A failed earlier entry can leave a half-rebased or dirty tree (and HEAD on its unlanded commit); tracked files go back to HEAD first. Ignored files (node_modules) stay.
  git -C "$checkout" rebase --abort >/dev/null 2>&1 || true
  git -C "$checkout" reset --hard -q HEAD >/dev/null 2>&1 || true
  if ! git -C "$checkout" checkout --detach "$sha"; then bounce "$request" "$branch" "$sha" "could not check out $sha; inspect the warm checkout, then land.sh again" "$started" "$output"; rm -f "$output"; return 0; fi
  phase "rebasing"
  if ! git -C "$checkout" rebase "$base"; then
    conflict="$(git -C "$checkout" diff --name-only --diff-filter=U || true)"
    git -C "$checkout" rebase --abort || true
    reason="rebase conflict in: ${conflict:-unknown files}; rebase onto origin/main in your worktree (fetch first), then land.sh again"
    bounce "$request" "$branch" "$sha" "$reason" "$started" "$output"; rm -f "$output"; return 0
  fi
  if [[ "$entry_express" == 1 ]]; then
    reason="$(express_refusal "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)" "$safety_ok")"
    if [[ -n "$reason" ]]; then bounce "$request" "$branch" "$sha" "$reason" "$started" "$output"; rm -f "$output"; return 0; fi
  fi
  # INSTALL-STAMP-01 (2026-11-02): install when node_modules was not installed from the package.json and bun.lock now in the tree (a stamp inside
  # node_modules, lib/deps.sh), never by diffing HEAD history: a bounced landing leaves HEAD on the failed branch, so the retry's diff was empty and
  # the old packages stayed. --force: a pinned commons package is a file: dependency, and a plain install keeps the old snapshot when only the pin
  # path changed (docs/PINNING.md), which made the generated adoption file name the old kit and turned main red.
  if [[ -z "${MAIPAI_LAND_SKIP_INSTALL:-}" ]]; then
    local d
    for d in backend frontend; do
      [[ -d "$checkout/$d" ]] || continue
      deps_current "$checkout/$d" && continue
      phase "installing dependencies"
      install_rc=0
      DEPS_INSTALL_SECONDS="${MAIPAI_LAND_INSTALL_SECONDS:-600}" DEPS_INSTALL_LABEL="bun install $d" install_deps "$checkout/$d" --force >"$output" 2>&1 || install_rc=$?
      if (( install_rc != 0 )); then bounce "$request" "$branch" "$sha" "bun install failed or timed out in $d${DEPS_ERROR:+ ($DEPS_ERROR)}; repair dependencies and run land.sh again" "$started" "$output"; rm -f "$output"; return 0; fi
    done
  fi
  export MAIPAI_COMMONS_DIR="$(cd "$main/.." && pwd -P)/commons" MAIPAI_STANDARDS_DIR="$(cd "$main/.." && pwd -P)/.github"
  # gen:settings writes its registry into MAIPAI_COMMONS_DIR; the landing points it at a private scratch directory so the shared commons checkout is never written (2026-11-02).
  # The generators import backend code that opens <dataDir>/hub.db and refuses a schema newer than the build. With the default data
  # directory (the warm checkout's data/) a branch carrying a newer migration stamped that shared DB and bounced every later landing
  # (2026-11-02, schema 111 vs 110). So the generate step gets its own empty data directory, removed with the scratch directory.
  sweep_gen_scratch
  gen_scratch="$(mktemp -d "$data/.gen-settings.XXXXXX")"
  mkdir -p -m 0700 "$gen_scratch/data"
  if [[ -n "${MAIPAI_LAND_GENERATE_CMD:-}" ]]; then
    phase "generating files"
    if ! MAIPAI_DATA_DIR="$gen_scratch/data" bounded_step "${MAIPAI_LAND_GENERATE_SECONDS:-600}" "generate files" "$output" bash -c 'cd "$1" && eval "$2"' _ "$checkout" "$MAIPAI_LAND_GENERATE_CMD"; then
      last_line="$(tail -n 1 "$output" 2>/dev/null || true)"
      rm -rf "$gen_scratch"
      bounce "$request" "$branch" "$sha" "generated files failed: ${last_line:-generator exited nonzero}" "$started" "$output"; rm -f "$output"; return 0
    fi
  else
    phase "generating files"
    if ! MAIPAI_COMMONS_DIR="$gen_scratch" MAIPAI_DATA_DIR="$gen_scratch/data" bounded_step "${MAIPAI_LAND_GENERATE_SECONDS:-600}" "generate files" "$output" bash -c 'cd "$1" && (cd backend && bun run gen:settings) && (cd frontend && bun scripts/extract-setting-copy.ts) && (cd backend && bun run gen:api-docs) && bun run scripts/elementsAdoption.ts && { [[ ! -f scripts/code-map.py ]] || python3 scripts/code-map.py; }' _ "$checkout"; then
      last_line="$(tail -n 1 "$output" 2>/dev/null || true)"
      rm -rf "$gen_scratch"
      bounce "$request" "$branch" "$sha" "generated files failed: ${last_line:-generator exited nonzero}" "$started" "$output"; rm -f "$output"; return 0
    fi
  fi
  # The static check reuses this run's settings registry instead of generating it again (DUP-CHECK-01); the scratch goes after the check.
  [[ ! -f "$gen_scratch/spec/settings/keys.json" ]] || gen_settings="$gen_scratch/spec/settings/keys.json"
  phase "committing generated files"
  changed_files="$(git -C "$checkout" status --porcelain --untracked-files=all -- "${generated_paths[@]}" | sed -E 's/^...//')"
  entry_generated="$(printf '%s' "$changed_files" | paste -sd ',' -)"
  if [[ -n "$changed_files" ]]; then
    while IFS= read -r changed_file; do
      [[ -z "$changed_file" ]] || git -C "$checkout" add -- "$changed_file" || { bounce "$request" "$branch" "$sha" "generated files failed: could not stage generated files" "$started" "$output"; rm -f "$output"; return 0; }
    done <<EOF_CHANGED_FILES
$changed_files
EOF_CHANGED_FILES
    git -C "$checkout" -c user.name="MaiPai lander" -c user.email="lander@users.noreply.github.com" commit -m "Generated: $(printf '%s' "$changed_files" | paste -sd ', ' -) (lander, for $branch)" >>"$output" 2>&1 || { last_line="$(tail -n 1 "$output" 2>/dev/null || true)"; bounce "$request" "$branch" "$sha" "generated files failed: ${last_line:-could not commit generated files}" "$started" "$output"; rm -f "$output"; return 0; }
  fi
  if ((${#done_items[@]})); then
    backlog_sha="$(git -C "$checkout" rev-parse --short=7 HEAD)"
    item="$(python3 - "$checkout/docs/BACKLOG.md" "$backlog_sha" "$(date -u +%F)" "${done_items[@]}" <<'PY'
import sys
from pathlib import Path
path=Path(sys.argv[1]); sha=sys.argv[2]; date=sys.argv[3]; items=sys.argv[4:]
if not path.exists():
    print(items[0] if items else 'unknown'); sys.exit(1)
lines=path.read_text().splitlines()
for item in items:
    prefix=f'- [ ] **{item}:'
    matches=[i for i, line in enumerate(lines) if line.startswith(prefix)]
    if not matches:
        print(item); sys.exit(1)
    i=matches[0]
    lines[i]=lines[i].replace('- [ ]', '- [x]', 1) + f' Landed {date} ({sha}).'
path.write_text('\n'.join(lines) + '\n')
PY
)" || { item="${item:-${done_items[0]}}"; bounce "$request" "$branch" "$sha" "backlog item $item not found as an open item; check the id or drop --done" "$started" "$output"; rm -f "$output"; return 0; }
    git -C "$checkout" add -- docs/BACKLOG.md
    git -C "$checkout" -c user.name="MaiPai lander" -c user.email="lander@users.noreply.github.com" commit -m "Backlog: ${done_items[*]} done (landed by the lander)" >>"$output" 2>&1 || { last_line="$(tail -n 1 "$output" 2>/dev/null || true)"; bounce "$request" "$branch" "$sha" "backlog item update failed: ${last_line:-could not commit backlog}" "$started" "$output"; rm -f "$output"; return 0; }
  fi
  check_cmd="${MAIPAI_LAND_CHECK_CMD:-}"
  local direct_landing=0
  # LAND-FIRST-01 (2026-11-12, owner's word relayed by the FAST SPEECH session): in DIRECT mode nothing blocks a landing but a rebase
  # conflict. The typecheck, the boot check and the tests run after the landing (the watcher's post-landing check, section 28.2), report
  # red or green on the status rows, and a red never holds the next landing. GATED and unset modes keep every check before landing.
  [[ "$(lander_mode)" == direct && "${entry_checked:-0}" != 1 ]] && direct_landing=1
  if (( direct_landing )) && retention_gate_needed "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)"; then
    # Section 26: nothing blocks a DIRECT landing. Say so once instead of running the proof.
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $branch: DIRECT landing touches lib/db: retentionProof was not run; run it before relying on this" >> "$data/lander.log"
  elif [[ "$entry_express" == 1 || "${entry_checked:-0}" == 1 ]] && retention_gate_needed "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)"; then
    phase "retention gate"
    local gate_rc=0
    run_retention_gate "$output" || gate_rc=$?
    if (( gate_rc == 124 || gate_rc == 137 )); then
      landing_note="${landing_note:+$landing_note; }retention gate skipped: $(tail -n 1 "$output" | cut -c1-120) (infrastructure, not a test failure)"
    elif (( gate_rc != 0 )); then
      rm -rf "$gen_scratch"
      bounce "$request" "$branch" "$sha" "the retention proof failed: your change touches backend/src/lib or backend/src/db and breaks backend/tests/retentionProof.test.ts (or noStrayScripts.test.ts). Run it alone from the worktree (cd backend; bun test tests/retentionProof.test.ts), fix what it names (usually a new persistence point that must go through mayRetain), then land again; nothing was pushed" "$started" "$output"; rm -f "$output"; return 0
    fi
  fi
  if (( direct_landing )) && gen_docs_gate_needed "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)"; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $branch: DIRECT landing touches backend/src: the API docs generator was not run; run it before relying on this" >> "$data/lander.log"
  elif [[ "$entry_express" == 1 || "${entry_checked:-0}" == 1 ]] && gen_docs_gate_needed "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)"; then
    phase "api docs gate"
    local docs_rc=0
    run_gen_docs_gate "$output" || docs_rc=$?
    if (( docs_rc == 124 || docs_rc == 137 )); then
      landing_note="${landing_note:+$landing_note; }api docs gate skipped: $(tail -n 1 "$output" | cut -c1-120) (infrastructure, not a failure of the change)"
    elif (( docs_rc != 0 )); then
      local first_err; first_err="$(grep -m1 -iE 'error' "$output" | cut -c1-200)"; [[ -n "$first_err" ]] || first_err="$(tail -n 1 "$output" | cut -c1-200)"
      rm -rf "$gen_scratch"
      bounce "$request" "$branch" "$sha" "the API docs generator crashed (${first_err}): the app does not import cleanly (often a circular import reading a value at load time). Run it from the worktree (cd backend; MAIPAI_DATA_DIR=\$(mktemp -d) bun run scripts/gen-api-docs.ts), fix the first error, then land again; nothing was pushed" "$started" "$output"; rm -f "$output"; return 0
    fi
  fi
  # RATCHET-WARN-01: these lanes run no ratchet check, so a count that rose showed up only when main went red. Say so on the landing;
  # it never blocks and never changes a limit. MAIPAI_LAND_RATCHET_CMD replaces the command (tests).
  if [[ "$direct_landing" == 1 || "$entry_express" == 1 ]] && [[ -f "$checkout/scripts/ratchets.sh" || -n "${MAIPAI_LAND_RATCHET_CMD:-}" ]]; then
    phase "ratchet warning"
    if ! bounded_step "${MAIPAI_LAND_RATCHET_SECONDS:-60}" "ratchet warning" "$output" bash -c 'cd "$1" && export LAND_DIFF_BASE="$2" && eval "$3"' _ "$checkout" "$base" "${MAIPAI_LAND_RATCHET_CMD:-bash scripts/ratchets.sh --no-write}"; then
      local rose; rose="$(grep -m3 -oE 'ratchets: [a-z_]+ rose from [0-9]+ to [0-9]+' "$output" | sed 's/^ratchets: //' | paste -sd, - || true)"
      if [[ -n "$rose" ]]; then
        landing_note="${landing_note:+$landing_note; }WARNING ratchet: $rose; main will go red (docs/dev/ratchets.md)"
        echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $branch: WARNING ratchet: $rose" >> "$data/lander.log"
      fi
    fi
  fi
  if (( direct_landing )) && src_tests_gate_needed "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)"; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $branch: DIRECT landing touches backend/src: the co-located tests were not run; run them before relying on this" >> "$data/lander.log"
  elif [[ "$entry_express" == 1 || "${entry_checked:-0}" == 1 ]] && src_tests_gate_needed "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)"; then
    phase "src tests gate"
    local src_rc=0
    run_src_tests_gate "$output" "$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)" || src_rc=$?
    if (( src_rc == 124 || src_rc == 137 )); then
      landing_note="${landing_note:+$landing_note; }src tests gate skipped: $(tail -n 1 "$output" | cut -c1-120) (infrastructure, not a test failure)"
    elif (( src_rc != 0 )); then
      local first_fail; first_fail="$(grep -m1 -E '^\(fail\)' "$output" | cut -c1-160)"; [[ -n "$first_fail" ]] || first_fail="$(grep -m1 -E '^error:' "$output" | cut -c1-160)"; [[ -n "$first_fail" ]] || first_fail="$(tail -n 1 "$output" | cut -c1-160)"
      rm -rf "$gen_scratch"
      bounce "$request" "$branch" "$sha" "a test beside a changed file under backend/src failed (${first_fail}). Run it alone from the worktree (cd backend; bun test ./src/<path>.test.ts), fix it, then land again; nothing was pushed" "$started" "$output"; rm -f "$output"; return 0
    fi
  fi
  if (( direct_landing )); then
    rm -rf "$gen_scratch"
    safety_files=""; boot_note="boot check: after landing"
    entry_label="landed; checks run after (DIRECT mode: typecheck, boot check and tests follow)"
    landing_note="${landing_note:+$landing_note; }landed; checks run after (DIRECT mode)"
  else
    phase "static check"
    if static_check_cached "$base"; then entry_check_reused="$(cat "$(static_check_key_file "$base")" 2>/dev/null || echo cached)"; echo "static check: reused, this exact tree passed against this exact base" >"$output"
    elif ! LAND_DIFF_BASE="$base" LAND_GEN_SETTINGS="$gen_settings" run_static_check "$output"; then rm -rf "$gen_scratch"; bounce "$request" "$branch" "$sha" "$(static_check_reason "$output")" "$started" "$output"; rm -f "$output"; return 0; fi
    rm -rf "$gen_scratch"
    [[ -n "$entry_check_reused" ]] || static_check_remember "$base"

    changed_files="$(git -C "$checkout" diff --name-only "$base"...HEAD 2>/dev/null || true)"
    safety_files="$(safety_surface_files "$changed_files")"
    # A safety change made only of docs (RULES.md, design notes, any .md) cannot break the running app: in DIRECT mode it carries no test obligation.
    if [[ -n "$safety_files" && "$(lander_mode)" == direct ]] && [[ -z "$(printf '%s\n' "$safety_files" | grep -vE '^(docs/|.*\.md$)' || true)" ]]; then
      landing_note="${landing_note:+$landing_note; }tier: T2 files are docs only; no safety suite owed (DIRECT mode)"
      safety_files=""
    fi
    if [[ "$entry_express" == 1 ]]; then
      # The express lane runs no test suite (SINGLE-WRITER-01): typecheck of the changed workspaces on top of main, then the boot check.
      safety_files=""
      phase "boot check"
      if ! run_boot_check "$output"; then bounce "$request" "$branch" "$sha" "boot check failed$(timeout_note "$output" | sed 's/^/ (/; s/$/)/'): the rebased commit does not start; nothing was pushed" "$started" "$output"; rm -f "$output"; return 0; fi
      boot_note="$(tail -n 1 "$output" 2>/dev/null || true)"
      entry_label="starts and typechecks on top of main (express: no tests run)"
      [[ "$boot_note" != "boot check: none in this tree" ]] || entry_label="typechecks on top of main (express: no boot check in this tree, no tests run)"
    fi
    if [[ -n "$safety_files" && "$(lander_mode)" == direct && "${entry_checked:-0}" != 1 ]]; then
      # MODE-01: in DIRECT mode a safety-surface change is not held for its tests; the nightly run covers it (and a red nightly blocks `stable`).
      landing_note="${landing_note:+$landing_note; }tier: T2; safety-surface tests skipped (DIRECT mode: the nightly runs them)"
      safety_files=""
    fi
    if [[ -n "$safety_files" && "$entry_checked" == 1 && "$(lander_mode)" == direct ]]; then
      landing_note="${landing_note:+$landing_note; }tier: T2; safety-surface tests run in the watcher after landing"
      entry_label="static and boot checks on top of main; safety-surface tests after landing"
    elif [[ -n "$safety_files" ]]; then
      # HOST-GUARD-09: under memory pressure, or while the host guard paused heavy work, the safety tests do not start; the entry is held
      # and retried (2026-11-12: two landings paused 2,400 s at pressure 2 and died "unfinished"). The sharder itself exits 75 ("deferred
      # (memory)") when pressure arrives mid-run; that is held the same way, never a pass and never a failure of the branch.
      local hostmem_lib="$main/scripts/lib/hostmem.sh" t2_rc=0 gate_line=""
      [[ -f "$hostmem_lib" ]] || hostmem_lib="$checkout/scripts/lib/hostmem.sh"
      if [[ -f "$hostmem_lib" ]]; then
        # shellcheck source=lib/hostmem.sh
        source "$hostmem_lib"
        if ! gate_line="$(hostmem_gate "Safety-surface tests" 2>&1)"; then
          hold_entry "$request" "$branch" "deferred (memory): $gate_line"; rm -f "$output"; return 0
        fi
      fi
      t2_started="$(date +%s)"
      phase "safety-surface tests"
      stop_stray_tests "$output.stray"
      run_t2_tests "$output" || t2_rc=$?
      if [[ -s "$output.stray" ]]; then cat "$output" >>"$output.stray" && mv "$output.stray" "$output"; fi
      rm -f "$output.stray"
      if (( t2_rc == 75 )); then
        hold_entry "$request" "$branch" "deferred (memory): $(grep -E '^shard: deferred' "$output" | tail -n 1 | sed 's/^shard: deferred (memory): //')"; rm -f "$output"; return 0
      fi
      if (( t2_rc != 0 )); then
        reason="safety-surface tests failed$(timeout_note "$output" | sed 's/^/ (/; s/$/)/'): $(printf '%s' "$safety_files" | paste -sd ', ' -)$(culprit_note "$output")"
        bounce "$request" "$branch" "$sha" "$reason" "$started" "$output"; rm -f "$output"; return 0
      fi
      t2_seconds=$(( $(date +%s) - t2_started ))
      landing_note="${landing_note:+$landing_note; }tier: T2; safety-surface tests took ${t2_seconds}s"
      entry_label="static check and safety-surface tests on top of main"
    fi
  fi
  [[ -n "$entry_label" ]] || entry_label="static check on top of main"

  # OUTBOX-01: land on the pipeline's own main. Only the lander moves this ref and the rebase above started from it, so the move is a
  # plain fast-forward; GitHub gets it from the outbox right after (in the foreground for run-once, in the background in the daemon).
  phase "landing on main"
  main_sha="$(git -C "$checkout" rev-parse HEAD)"
  if ! git -C "$checkout" merge-base --is-ancestor "$base" "$main_sha"; then
    bounce "$request" "$branch" "$sha" "the landed main moved while this entry ran; run land.sh again" "$started" "$output"; rm -f "$output"; return 0
  fi
  # Compare-and-swap: the ref still holds what this entry started from, or the move is not made (a background flush may have moved it forward).
  if ! git -C "$checkout" update-ref "$PIPELINE_MAIN_REF" "$main_sha" "${ref_before:-0000000000000000000000000000000000000000}" 2>/dev/null; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) landed main moved while $branch was being checked; the entry stays queued and starts again" >> "$data/lander.log"
    echo "requeued: $branch (the landed main moved while it was checked)"
    rm -f "$output"; return 0
  fi
  outbox_mark_pending
  printf '%s\n' "$branch" >>"$outbox_dir/delete-branches"
  # The boot check ran on exactly this commit: ship.sh accepts it instead of booting it again.
  if [[ "$entry_express" == 1 && "$direct_landing" == 0 && "$boot_note" != "boot check: none in this tree" ]]; then mkdir -p "$data/boot-ok"; : >"$data/boot-ok/$main_sha"; fi
  if [[ "$entry_express" == 1 ]]; then
    phase "pushing to GitHub"
    entry_github="$(outbox_flush_sync "$main_sha")"
  fi
  if [[ -n "$safety_files" && "$entry_checked" == 1 && "$(lander_mode)" == direct ]]; then
    local watch_dir="${MAIPAI_WATCH_DATA:-$main/data-scratch/watch}"
    mkdir -p "$watch_dir/t2-wanted"
    printf '%s\n' "$branch" >"$watch_dir/t2-wanted/$main_sha"
    printf '%s\n' "$safety_files" >>"$watch_dir/t2-wanted/$main_sha"
    printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$watch_dir/t2-wanted/$main_sha"
    landing_note="${landing_note:+$landing_note; }landed; safety-surface tests run in the watcher, ship waits for them"
  fi
  phase_close
  seconds=$(( $(date +%s) - started ))
  atomic_json_note "$branch" "$sha" landed "landed" "$main_sha" "$output" "$seconds" "$landing_note"
  python3 - "$data/notes/${branch//\//-}.json" "$entry_express" <<'PY'
import json,sys
try: d=json.load(open(sys.argv[1]))
except Exception: d={}
d['express']=sys.argv[2]=='1'
with open(sys.argv[1],'w') as f: json.dump(d,f); f.write('\n')
PY
  log_line "$data/landings.jsonl" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$branch" "$sha" "$main_sha" landed "$seconds" "landed"
  rm -f "$request" "$output"
  echo "landed: $branch at $sha${entry_github:+ (GitHub main: $entry_github)}"
  [[ "$entry_express" == 1 ]] || outbox_kick
  bounded_run "${MAIPAI_LAND_MAP_SECONDS:-120}" "worktree map" bash "$main/scripts/worktree-map.sh" build >>"$data/lander.log" 2>&1 || true
  update_main_checkout
  sweep_worktrees
  return 0
}

run_once() {
  local request
  request="$(next_request)"
  if [[ -z "$request" ]]; then ring_waiters || true; return 0; fi
  local oldest_branch oldest_slug newer newer_branch newest
  oldest_branch="$(python3 - "$request" <<'PY'
import json,sys
try: print(json.load(open(sys.argv[1])).get('branch',''))
except Exception: pass
PY
)"
  oldest_slug="${oldest_branch//\//-}"
  newest="$request"
  while IFS= read -r newer; do
    [[ "$newer" == "$request" ]] && continue
    newer_branch="$(python3 - "$newer" <<'PY'
import json,sys
try: print(json.load(open(sys.argv[1])).get('branch',''))
except Exception: pass
PY
)"
    if [[ "$newer_branch" == "$oldest_branch" ]]; then
      newest="$newer"
    fi
  done < <(find "$data/queue" -maxdepth 1 -type f -name '*.json' -print | sort)
  if [[ "$newest" != "$request" ]]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) superseded request $(basename "$request") by $(basename "$newest")" >> "$data/lander.log"
    request="$newest"
  fi
  for newer in "$data/queue"/*-"$oldest_slug".json; do
    [[ -f "$newer" && "$newer" != "$request" ]] || continue
    newer_branch="$(python3 - "$newer" <<'PY'
import json,sys
try: print(json.load(open(sys.argv[1])).get('branch',''))
except Exception: pass
PY
)"
    if [[ "$newer_branch" == "$oldest_branch" ]]; then rm -f "$newer" "$(defer_dir)/$(basename "$newer")".n "$(defer_dir)/$(basename "$newer")".until "$(defer_dir)/$(basename "$newer")".reason; fi
  done
  run_one "$request"
  rm -f "$data/current-entry" "$data/current-express"
  # Count express landings in a row (a normal entry that finished resets it; one that was requeued counts for nothing).
  if [[ ! -f "$request" ]]; then
    if [[ "${request##*/}" == 0-* ]]; then echo $(( $(express_streak) + 1 )) >"$data/express-streak"; else echo 0 >"$data/express-streak"; fi
  fi
  [[ -f "$request" ]] || rm -f "$(defer_dir)/$(basename "$request")".n "$(defer_dir)/$(basename "$request")".until "$(defer_dir)/$(basename "$request")".reason
  ring_waiters || true
}

serve() {
  local pidfile="$data/lander.pid" poll="${MAIPAI_LAND_POLL_SECONDS:-2}" old
  local refresh_seconds="${MAIPAI_PIPELINE_REFRESH_SECONDS:-60}" last_refresh=0 now refresh_result running_hash snapshot_hash
  running_hash="$(git -C "$main" hash-object "$0" 2>/dev/null || true)"
  local lib_hash
  lib_hash="$(libs_hash)"
  [[ "$refresh_seconds" =~ ^[0-9]+$ ]] || refresh_seconds=60
  (( refresh_seconds > 0 )) || refresh_seconds=1
  # LOCK-LANDING-01: a second daemon is refused even when the pid file is gone (forks of this very process, same command line, are not a second daemon: the first version missed that and stopped the lander on its own restart) (2026-11-12: two daemons ran for 50 minutes, so their
  # steps overlapped in one checkout and the per-checkout check lock bounced three express landings; the pid file named only the newer one).
  local other
  other="$(ps -axo pid=,ppid=,command= 2>/dev/null | awk -v me="$$" -v bin="$bin/lander.sh" '$1 != me && $2 != me && $0 ~ bin " serve" { print $1 }' | head -n 1)"
  if [[ -n "$other" ]]; then error "another lander daemon is running as pid $other; stop it with bash scripts/pipeline.sh stop (or kill that pid) before starting a second one."; return 1; fi
  if [[ -f "$pidfile" ]]; then
    old="$(cat "$pidfile" 2>/dev/null || true)"
    if [[ "$old" =~ ^[0-9]+$ && "$old" != "$$" ]] && kill -0 "$old" 2>/dev/null && ps -p "$old" -o command= 2>/dev/null | grep -Eq 'lander\.sh'; then error "already running as pid $old; stop it with bash scripts/pipeline.sh stop."; return 1; fi
  fi
  echo "$$" > "$pidfile"
  local stop_requested=0 sleep_pid=""
  trap 'stop_requested=1; if [[ -n "$sleep_pid" ]]; then kill "$sleep_pid" 2>/dev/null || true; fi' TERM INT HUP
  trap 'rm -f "$data/lander.pid"' EXIT
  if ! checkout_warm; then rm -f "$pidfile"; trap - EXIT; return 1; fi
  serving=1
  outbox_resume_check
  set +e
  while :; do
    now="$(date +%s)"
    if (( now - last_refresh >= refresh_seconds )); then
      last_refresh="$now"
      refresh_result="$(refresh_snapshot lander.sh)"
      snapshot_hash="$(git -C "$main" hash-object "$bin/lander.sh" 2>/dev/null || true)"
      if [[ "$refresh_result" == changed || ( -n "$running_hash" && "$snapshot_hash" != "$running_hash" ) ]]; then
        echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) code refreshed from origin/main; restarting lander" >> "$data/lander.log"
        exec bash "$bin/lander.sh" "$@"
      fi
      outbox_resume_check
      refresh_libs
      snapshot_hash="$(libs_hash)"
      if [[ "$snapshot_hash" != "$lib_hash" ]]; then
        echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) helper libraries refreshed from origin/main; restarting lander" >> "$data/lander.log"
        exec bash "$bin/lander.sh" "$@"
      fi
    fi
    ring_waiters || true
    run_once || echo "lander.sh: run-once failed; inspect the request and lander.log, then restart with bash scripts/pipeline.sh start." >&2
    outbox_tick
    if (( stop_requested )); then break; fi
    sleep "$poll" & sleep_pid=$!
    wait "$sleep_pid" || true
    sleep_pid=""
    if (( stop_requested )); then break; fi
  done
  # A graceful stop sends what is pending now instead of leaving it for the next batch (still never forced, still after any backoff).
  if [[ -s "$outbox_dir/pending-since" ]]; then serving=0; outbox_flush_locked >/dev/null 2>&1 || true; fi
  rm -f "$pidfile"
  trap - EXIT
  exit 0
}

case "${1:-}" in
  refresh) refresh_snapshot lander.sh || exit 1 ;;
  checkout) checkout_warm ;;
  run-once) checkout_warm && run_once ;;
  serve) serve "$@" ;;
  outbox) shift; outbox_cmd "$@" ;;
  *) error "usage: bash scripts/lander.sh refresh | run-once | serve | checkout | outbox [status|flush|reset-to-github]"; exit 2 ;;
esac
