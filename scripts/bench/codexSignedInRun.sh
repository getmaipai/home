#!/usr/bin/env bash
# Intent: the one real run of the Codex worker's signed-in rows through Home's own routes, for ONE test person whose own Codex home holds the sign-in. Bench lane, never the gate.
# Usage: bash scripts/bench/codexSignedInRun.sh status    says whether the test person is signed in (yes or no only)
#        bash scripts/bench/codexSignedInRun.sh signin    starts Codex's own device sign-in inside the test person's home; it prints a web address and a one-time code for the person
#        bash scripts/bench/codexSignedInRun.sh run       runs the signed-in rows in one go (start, stream, asks, stop, resume, usage, model change, context, waiting message, attachments, modes, time limit, fence)
# Needs MAIPAI_ACP_DIR: the folder the pinned adapter, the Codex program and the fence tool are installed in (node_modules/.bin/codex-acp, codex, srt).
# The test person's homes live outside the repo in MAIPAI_CODEX_PROOF_ROOT (default ~/.local/share/maipai-codex-proof/people), owner-only, and stay between runs,
# so one sign-in is enough. The computer user's own Codex login is never used: every command here runs with HOME and CODEX_HOME pointed at the test person's folders.
# This script never reads, copies or prints a login: `status` keeps only the program's exit code. `run` spends a little of that person's Codex quota
# (about twelve one-line turns) and writes each row's verdict to data-scratch/codex-worker/real-check.json.
# Exit: 0 done, 1 a test failed, 2 wrong use or something is missing, 3 the test person is not signed in.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
TOP="$(cd "$HERE/../.." && pwd -P)"
say() { echo "codex-signed-in: $*"; }
MODE="${1:-}"
case "$MODE" in status|signin|run) ;; *) say "say what to do: status, signin or run. Example: bash scripts/bench/codexSignedInRun.sh status"; exit 2 ;; esac
ACP="${MAIPAI_ACP_DIR:-}"
[ -n "$ACP" ] || { say "MAIPAI_ACP_DIR is not set. Set it to the folder where the pinned adapter is installed, then run this again."; exit 2; }
for bin in codex-acp codex srt; do
  [ -x "$ACP/node_modules/.bin/$bin" ] || { say "$bin is not in $ACP/node_modules/.bin. Install the coding component there, then run this again."; exit 2; }
done
ROOT="${MAIPAI_CODEX_PROOF_ROOT:-$HOME/.local/share/maipai-codex-proof/people}"
PERSON="${MAIPAI_CODEX_PROOF_PERSON:-person-codexproof}"
BASE="$ROOT/$PERSON"
mkdir -p "$BASE/home/.config" "$BASE/home/.local/share" "$BASE/home/.cache" "$BASE/codex" || { say "could not make $BASE. Check that the folder above it can be written, then run this again."; exit 2; }
chmod 700 "$ROOT" "$BASE" "$BASE/home" "$BASE/codex"
# The same environment Home gives a person's agent (lib/codingPersonHome.ts): nothing of the computer user's own home or provider variables is passed.
as_person() {
  env -i PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-en_US.UTF-8}" TERM="${TERM:-dumb}" \
    HOME="$BASE/home" XDG_CONFIG_HOME="$BASE/home/.config" XDG_DATA_HOME="$BASE/home/.local/share" XDG_CACHE_HOME="$BASE/home/.cache" \
    CODEX_HOME="$BASE/codex" "$@"
}
signed_in() { as_person "$ACP/node_modules/.bin/codex" login status >/dev/null 2>&1; }

case "$MODE" in
  status)
    if signed_in; then say "the test person is signed in to Codex. Next: bash scripts/bench/codexSignedInRun.sh run"; exit 0; fi
    say "the test person is not signed in to Codex. Next: bash scripts/bench/codexSignedInRun.sh signin"; exit 3 ;;
  signin)
    if signed_in; then say "the test person is already signed in. Nothing to do."; exit 0; fi
    say "starting Codex's own device sign-in inside the test person's home. Open the web address it prints, sign in there, and type the one-time code it shows."
    as_person "$ACP/node_modules/.bin/codex" login --device-auth || { say "the sign-in did not finish. Run this again to get a new code."; exit 3; }
    if signed_in; then say "signed in. Next: bash scripts/bench/codexSignedInRun.sh run"; exit 0; fi
    say "Codex still reports no sign-in. Run this again to get a new code."; exit 3 ;;
  run)
    signed_in || { say "the test person is not signed in to Codex, so the signed-in rows cannot run. First: bash scripts/bench/codexSignedInRun.sh signin"; exit 3; }
    LOG="$TOP/data-scratch/runs/codex-signed-in-$(date +%Y%m%d-%H%M%S).log"; mkdir -p "$(dirname "$LOG")"
    say "running the signed-in rows through Home's routes (about twelve one-line Codex turns). Log: $LOG"
    ( cd "$TOP/backend" && MAIPAI_CODEX_REAL=1 MAIPAI_ACP_DIR="$ACP" MAIPAI_CODEX_PERSON_ROOT="$ROOT" MAIPAI_CODEX_PERSON_ID="$PERSON" \
        perl -e 'alarm 2400; exec @ARGV' bun test tests/codexWorker/apiReal.test.ts ) >"$LOG" 2>&1
    code=$?
    grep -E "^\((pass|fail|skip)\)|^ *[0-9]+ (pass|fail|skip)" "$LOG" | cut -c1-200
    if command -v jq >/dev/null 2>&1 && [ -f "$TOP/data-scratch/codex-worker/real-check.json" ]; then
      say "rows proven through the routes: $(jq -r '[.rows | to_entries[] | select(.value.api == true) | .key | tonumber] | sort | map(tostring) | join(" ")' "$TOP/data-scratch/codex-worker/real-check.json")"
    fi
    [ "$code" -eq 0 ] && { say "done. Next: ~/.local/bin/promise verify code-chat-codex"; exit 0; }
    say "a test failed (exit $code). Read $LOG, fix what it names, then run this again."; exit 1 ;;
esac
