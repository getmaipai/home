#!/usr/bin/env bash
# Intent: run Home's demo hub (demo data, no model server) on the second machine and reach it from this one through an SSH tunnel, so looking at the UI does not take the dev checkout here.
# Usage: bash scripts/jobs/remote-workbench.sh start [commit]   (default origin/main; starts or refreshes it at that commit)
#        bash scripts/jobs/remote-workbench.sh tunnel           (opens http://localhost:9790 for Home and :9791 for its API, this machine only)
#        bash scripts/jobs/remote-workbench.sh status | stop | untunnel
# The remote is the one scripts/jobs/remote-test.sh uses (MAIPAI_REMOTE_TEST_HOST or ~/.config/maipai/remote-test.env). The hub listens on
# the remote's loopback only and is never put on the network; it runs on four cores (MAIPAI_REMOTE_WORKBENCH_CORES). There is one remote
# workbench: a start replaces what was there, and its demo data is reseeded only when the folder is new.
# The AI engine is absent there by design, so chat shows it as paused; use it to look at screens, not to test answers.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
TOP="$(cd "$HERE/../.." && pwd -P)"
say() { echo "remote-workbench: $*"; }
CONFIG="${MAIPAI_REMOTE_TEST_CONFIG:-$HOME/.config/maipai/remote-test.env}"
if [ -z "${MAIPAI_REMOTE_TEST_HOST:-}" ] && [ -f "$CONFIG" ]; then
  while IFS='=' read -r key value; do case "$key" in MAIPAI_REMOTE_TEST_HOST|MAIPAI_REMOTE_TEST_ROOT) [ -n "${!key:-}" ] || export "$key=$value" ;; esac; done < "$CONFIG"
fi
HOST="${MAIPAI_REMOTE_TEST_HOST:-}"
ACTION="${1:-}"
case "$ACTION" in start|tunnel|untunnel|status|stop) ;; *) say "pass start [commit], tunnel, untunnel, status or stop. Example: bash scripts/jobs/remote-workbench.sh start origin/main"; exit 2 ;; esac
[ -n "$HOST" ] || { say "no remote is set. Set MAIPAI_REMOTE_TEST_HOST to an SSH alias, or put MAIPAI_REMOTE_TEST_HOST=<alias> in $CONFIG (remote-test.env), then run this again."; exit 2; }
RROOT="${MAIPAI_REMOTE_TEST_ROOT:-maipai-remote-test}"
CORES="${MAIPAI_REMOTE_WORKBENCH_CORES:-0-3}"
HOME_PORT="${MAIPAI_REMOTE_WORKBENCH_PORT:-9790}"; API_PORT=$((HOME_PORT + 1)); REMOTE_API=$((HOME_PORT - 1000))
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30)
SOCK="${TMPDIR:-/tmp}/maipai-remote-workbench-$HOME_PORT.sock"
remote() { "${SSH[@]}" "$HOST" "RROOT=$(printf %q "$RROOT") CORES=$(printf %q "$CORES") PORT=$REMOTE_API bash -s" ; }
PRELUDE='R="$HOME/$RROOT"; T="$R/trees/workbench"; export PATH="$R/bin:$PATH" BUN_INSTALL_CACHE_DIR="$R/bun-cache" DENO_DIR="$R/deno-cache" MAIPAI_JOBS_OFF=1 MAIPAI_DEV_IDLE_MINUTES=480'

case "$ACTION" in
  tunnel)
    if [ -S "$SOCK" ] && ssh -S "$SOCK" -O check "$HOST" 2>/dev/null; then say "the tunnel is already open: http://localhost:$HOME_PORT (API http://localhost:$API_PORT)"; exit 0; fi
    rm -f "$SOCK"
    "${SSH[@]}" -fN -M -S "$SOCK" -o ExitOnForwardFailure=yes -L "127.0.0.1:$HOME_PORT:localhost:$HOME_PORT" -L "127.0.0.1:$API_PORT:localhost:$REMOTE_API" "$HOST" \
      || { say "could not open the tunnel. Check that nothing else uses ports $HOME_PORT and $API_PORT here (lsof -iTCP:$HOME_PORT), and that the remote answers over SSH."; exit 75; }
    code="$(curl -s -o /dev/null -w '%{http_code}' --retry 5 --retry-delay 3 --retry-all-errors --max-time 30 "http://localhost:$HOME_PORT/" || true)"
    [ "$code" = 200 ] || { say "the tunnel is open but Home did not answer (HTTP ${code:-none}). Start it first: bash scripts/jobs/remote-workbench.sh start"; exit 1; }
    say "open http://localhost:$HOME_PORT and sign in as Sage with the demo secret that dev.sh prints (API http://localhost:$API_PORT). Close with: bash scripts/jobs/remote-workbench.sh untunnel" ;;
  untunnel)
    [ -S "$SOCK" ] && ssh -S "$SOCK" -O exit "$HOST" 2>/dev/null; rm -f "$SOCK"; say "tunnel closed" ;;
  status)
    { echo "$PRELUDE"; cat <<'REMOTE'
cd "$T" 2>/dev/null || { echo "remote-workbench: not set up yet; run start"; exit 1; }
echo "remote-workbench: commit $(cat .workbench-commit 2>/dev/null || echo unknown)"; bash scripts/dev.sh status --own --port "$PORT" 2>&1 | tail -4
REMOTE
    } | remote ;;
  stop)
    { echo "$PRELUDE"; echo 'cd "$T" 2>/dev/null && bash scripts/dev.sh stop --own --port "$PORT" 2>&1 | tail -2; echo "remote-workbench: stopped"'; } | remote ;;
  start)
    REF="${2:-origin/main}"
    cd "$TOP" || exit 2
    SHA="$(git rev-parse --verify --quiet "$REF^{commit}")" || { say "no such commit: $REF. Fetch first, or pass a commit this checkout has."; exit 2; }
    for tag in $(git show "$SHA:backend/package.json" "$SHA:frontend/package.json" | grep -o 'file:\.\./\.\./commons-tags/[^/"]*' | sed 's|.*/||' | sort -u); do
      [ -d "$TOP/../commons-tags/$tag" ] || { say "the pinned package folder ../commons-tags/$tag is missing here; run bash scripts/check.sh --pre once at that commit to create it."; exit 2; }
      rsync -a --exclude .git --exclude data-scratch --exclude .runs --exclude node_modules "$TOP/../commons-tags/$tag" "$HOST:$RROOT/trees/commons-tags/" || { say "copying $tag to the remote failed; check that the remote answers over SSH."; exit 75; }
    done
    # The commit's tracked files only: no node_modules, no data folder, nothing from this worktree's uncommitted state.
    git archive "$SHA" | "${SSH[@]}" "$HOST" "rm -rf $(printf %q "$RROOT/trees/workbench.new") && mkdir -p $(printf %q "$RROOT/trees/workbench.new") && tar -x -C $(printf %q "$RROOT/trees/workbench.new")" \
      || { say "copying the commit to the remote failed; check that the remote answers over SSH."; exit 75; }
    { echo "$PRELUDE"; echo "SHA=$SHA"; cat <<'REMOTE'
[ -x "$R/bin/bun" ] || { echo "remote-workbench: the remote has no Bun; run bash scripts/jobs/remote-test.sh setup"; exit 96; }
mkdir -p "$T"; [ ! -f "$T/scripts/dev.sh" ] || (cd "$T" && bash scripts/dev.sh stop --own --port "$PORT" >/dev/null 2>&1)
rsync -a --delete --exclude node_modules --exclude /data --exclude .workbench-commit "$R/trees/workbench.new/" "$T/" && rm -rf "$R/trees/workbench.new"
cd "$T" || exit 97
timeout 600 nice bun install --frozen-lockfile >/dev/null 2>&1 || { echo "remote-workbench: bun install failed on the remote"; exit 96; }
echo "$SHA" > .workbench-commit
run=(nice); command -v taskset >/dev/null 2>&1 && run=(taskset -c "$CORES" nice)
MAIPAI_DEV_REPLAY=1 timeout 300 "${run[@]}" bash scripts/dev.sh start --own --no-stack --port "$PORT" 2>&1 | grep -v "^Data:\|log:" | tail -6
REMOTE
    } | remote; rc=$?
    [ "$rc" = 0 ] || { say "the demo hub did not start on the remote (exit $rc); the lines above say why."; exit 1; }
    say "running $(git rev-parse --short "$SHA") on the remote. Now: bash scripts/jobs/remote-workbench.sh tunnel" ;;
esac
