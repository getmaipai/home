#!/usr/bin/env bash
# Intent: prove the Claude Code rows against the real program in one go, after one person signed in with the program in a terminal. Bench lane, never the gate.
# Usage: bash scripts/bench/claude-code-real-run.sh --data <Home data folder> --person <person id> [--acp <folder with node_modules/.bin/claude-agent-acp>] [--rows <list>]
#        bash scripts/bench/claude-code-real-run.sh --data <Home data folder> --person <person id> --command     (prints the one sign-in command and stops)
# What it does: asks the program whether that person is signed in (a yes or no only; nothing else of its answer is kept or shown), then runs
# backend/scripts/bench/claudeCodeRealCheck.ts in that person's own config home (<data>/coding-accounts/<person>/claude) and writes the row results to
# data-scratch/code-chat-claude/real.json, with what the adapter sent under data-scratch/code-chat-claude/rec-real/. A second, never signed-in person of the
# same data folder proves that nobody gets another person's or the computer's own sign-in.
# It spends the signed-in person's plan: about eight one-line turns on the smallest model; the last lines say how many tokens.
# It never signs in, and never reads, copies or prints a sign-in or the program's own files. Exit: 0 all rows pass, 1 a row failed, 2 wrong use, 3 not signed in.
set -u
TOP="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
say() { echo "claude-real-run: $*"; }
DATA=""; PERSON=""; ACP=""; ROWS=""; ONLY_COMMAND=0
while [ $# -gt 0 ]; do
  case "$1" in
    --data) DATA="${2:-}"; shift ;;
    --person) PERSON="${2:-}"; shift ;;
    --acp) ACP="${2:-}"; shift ;;
    --rows) ROWS="${2:-}"; shift ;;
    --command) ONLY_COMMAND=1 ;;
    *) say "unknown option $1. See the usage lines at the top of scripts/bench/claude-code-real-run.sh."; exit 2 ;;
  esac
  shift
done
[ -n "$DATA" ] && [ -n "$PERSON" ] || { say "name the data folder and the person: --data <folder> --person <id>."; exit 2; }
[ -d "$DATA" ] || { say "the data folder $DATA is not there. Start the dev workbench first (bash scripts/dev.sh start), then pass its data folder."; exit 2; }
case "$PERSON" in *[!A-Za-z0-9_-]*) say "the person id may hold letters, digits, - and _ only."; exit 2 ;; esac
DATA="$(cd "$DATA" && pwd -P)"
CONFIG="$DATA/coding-accounts/$PERSON/claude"
LOGIN="CLAUDE_CONFIG_DIR='$CONFIG' claude auth login"
if [ "$ONLY_COMMAND" = 1 ]; then echo "$LOGIN"; exit 0; fi
[ -n "$ACP" ] || ACP="${MAIPAI_ACP_DIR:-$DATA/acp}"
[ -x "$ACP/node_modules/.bin/claude-agent-acp" ] || { say "the Claude Code adapter is not installed in $ACP. Install the coding component there (or pass --acp), then run this again."; exit 2; }
command -v claude >/dev/null 2>&1 || { say "the claude program is not on this computer's PATH. Install it, then run this again."; exit 2; }

# Signed in or not: the program's own status, reduced to yes or no right here. Its output is never stored or printed.
mkdir -p "$CONFIG"; chmod 700 "$DATA/coding-accounts" "$DATA/coding-accounts/$PERSON" "$CONFIG" 2>/dev/null
PHOME="$DATA/coding-accounts/$PERSON/home"; mkdir -p "$PHOME"; chmod 700 "$PHOME" 2>/dev/null
# The same bare environment Home's own check uses: the person's folders and PATH, nothing of this terminal's own keys or settings.
if env -i PATH="$PATH" NO_COLOR=1 HOME="$PHOME" CLAUDE_CONFIG_DIR="$CONFIG" claude auth status 2>/dev/null | grep -q '"loggedIn"[[:space:]]*:[[:space:]]*true'; then
  say "person $PERSON is signed in to Claude Code in their own config home."
else
  say "person $PERSON is not signed in to Claude Code in their own config home. The person runs this once in a terminal on this computer, then run this script again:"
  echo "  $LOGIN"
  exit 3
fi

OUT="$TOP/data-scratch/code-chat-claude"; mkdir -p "$OUT/rec-real"
STAMP="$(date +%Y%m%d-%H%M%S)"
cd "$TOP/backend" || exit 2
say "running the rows (about eight one-line turns on the smallest model; a few minutes)."
MAIPAI_DATA_DIR="$DATA" MAIPAI_ACP_DIR="$ACP" bun scripts/bench/claudeCodeRealCheck.ts ${ROWS:+"$ROWS"} --person "$PERSON" \
  --record "$OUT/rec-real" --out "$OUT/real-run-$STAMP.json" --mcp "$TOP/backend/tests/fixtures/codex-acp/home-tool-echo.mjs" 2>&1 | tee "$OUT/real-run-$STAMP.log" | grep -E '^(PASS|FAIL|BLOCKED) '
RC=${PIPESTATUS[0]}
[ -s "$OUT/real-run-$STAMP.json" ] || { say "the check wrote no result (exit $RC). Read $OUT/real-run-$STAMP.log, fix what it names, then run this again."; exit 1; }
# A whole run replaces real.json; a run of chosen rows only adds its rows to it.
bun -e '
const fs = require("node:fs"); const [run, all, partial] = process.argv.slice(1);
const now = JSON.parse(fs.readFileSync(run, "utf8")); const before = partial && fs.existsSync(all) ? JSON.parse(fs.readFileSync(all, "utf8")) : {};
const merged = { ...before, ...now, spent: now.spent, notes: { ...(before.notes ?? {}), ...(now.notes ?? {}) } };
fs.writeFileSync(all, JSON.stringify(merged, null, 1));
const rows = Object.keys(merged).filter((k) => /^row\d\d$/.test(k)).sort();
console.log("claude-real-run: rows " + rows.map((k) => k.slice(3) + " " + merged[k]).join(", "));
console.log("claude-real-run: this run used " + now.spent.input + " input and " + now.spent.output + " output tokens in " + now.spent.turns + " turns (" + now.spent.cached + " read from cache).");
const week = (now.notes?.start?.usage?.limits ?? []).find((l) => l.window === "seven_day");
if (week) console.log("claude-real-run: weekly limit after the first turn: " + week.used_percent + " percent used.");
' "$OUT/real-run-$STAMP.json" "$OUT/real.json" "$ROWS"
say "results in data-scratch/code-chat-claude/real.json. Rows 14, 15, 17 and 18 are not run here (message queue, attachments, watchdog, a sign-in that runs out): the recorded tests cover them."
exit "$RC"
