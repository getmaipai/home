#!/usr/bin/env bash
# Fresh-install parity: what the live Stack runs that a clean GitHub install would not produce by itself.
# Lists every setting whose value in effect differs from its code default, and every engine whose installed tag
# differs from the newest catalogued tag. Household choices go in scripts/install-parity.allow (one key per line,
# `#` comments); anything else printed is a gap: commit it as a default or record why it is a person's choice.
# Read-only. Token: a file, never a command line. Usage: bash scripts/install-parity.sh
set -u
_sp="$(tr -dc 0-9 < /usr/local/maipai-home/stack/.port 2>/dev/null || true)"; URL="${MAIPAI_STACK_URL:-http://127.0.0.1:${_sp:-8770}}"
TOKEN_FILE="${MAIPAI_STACK_TOKEN_FILE:-/usr/local/maipai-home/stack/data/keys/home-view-token}"
ALLOW="$(dirname "$0")/install-parity.allow"
[ -r "$TOKEN_FILE" ] || { echo "parity: cannot read the Stack token file; set MAIPAI_STACK_TOKEN_FILE" >&2; exit 2; }
HDR="$(mktemp)"; trap 'rm -f "$HDR"' EXIT; chmod 600 "$HDR"
printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")" > "$HDR"
S="$(curl -sf -H @"$HDR" "$URL/stack/v1/settings")" || { echo "parity: the Stack at $URL did not answer; start it or set MAIPAI_STACK_URL" >&2; exit 2; }
E="$(curl -sf -H @"$HDR" "$URL/stack/v1/engines")" || { echo "parity: the engine list did not answer" >&2; exit 2; }
SJSON="$S" EJSON="$E" ALLOWF="$ALLOW" python3 - <<'PY'
import json, os
allow = set()
try:
    for l in open(os.environ["ALLOWF"]):
        l = l.split("#")[0].strip()
        if l: allow.add(l)
except FileNotFoundError: pass
gaps = 0
print("== settings whose value in effect differs from the code default")
for s in json.loads(os.environ["SJSON"])["settings"]:
    ie, df = s.get("in_effect"), s.get("default")
    if ie is not None and ie != df:
        tag = "person's choice (allowed)" if s["key"] in allow else "GAP"
        if tag == "GAP": gaps += 1
        shown = "set" if "token" in s["key"] or "key" in s["key"].split(".")[-1] else str(ie)[:60]
        print(f"  {tag:26} {s['key']} = {shown} (default {str(df)[:40]})")
print("== engines: installed tag against newest catalogued tag")
for e in json.loads(os.environ["EJSON"])["engines"]:
    if e.get("installed") and e.get("newestTag") and e.get("currentTag") != e.get("newestTag"):
        gaps += 1; print(f"  GAP {e['name']} runs {e['currentTag']}, catalog newest {e['newestTag']}")
print(f"gaps: {gaps}")
raise SystemExit(1 if gaps else 0)
PY
