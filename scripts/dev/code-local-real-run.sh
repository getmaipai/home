#!/usr/bin/env bash
# Real run of the local coder (the Pi agent on the hub's own model) through Home's HTTP API, against a RUNNING dev workbench.
# It starts nothing. One session, short one-line prompts, one markdown report with a line per step.
#
# Usage: bash scripts/dev/code-local-real-run.sh [--force]
#   MAIPAI_REAL_RUN_API      base URL, default http://localhost:8780 (the workbench API). Ports 3000 and 8787 are refused.
#   MAIPAI_REAL_RUN_SECRET   Sage's sign-in secret. If unset it is read from the line scripts/dev.sh prints ("Sign in as Sage with the secret ...").
#   MAIPAI_REAL_RUN_TURN_S   seconds to wait for one turn, default 120.
#   MAIPAI_REAL_RUN_REPORT   report path, default data-scratch/code-chat-local/real-run.md (git-ignored).
#   --force                  run even when system free memory is under 15 percent.
#
# Findings that shape the script (read from the code):
#  - `bash scripts/dev.sh start` seeds Sage with a fixed demo secret and prints it; seed.ts also sets coding.enabled and
#    coding.adults_by_default (MAIPAI_DEV_SEED=1). Sign-in is GET /api/auth/profiles, then POST /api/auth/verify-secret (session cookie).
#  - If sessions answer 403 "Coding is turned off", step 1 turns it on with PUT /api/settings {scope: household, key: coding.enabled, value: true}
#    (owner or admin only; Sage is the owner). It never installs or downloads anything.
#  - GET /api/code/sessions/tiers returns tier ids (standard, boost, max), not display names; environments carry a name; modes carry an id and description.
set -u

FORCE=0; [[ "${1:-}" == "--force" ]] && FORCE=1
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API="${MAIPAI_REAL_RUN_API:-http://localhost:8780}"; API="${API%/}"
TURN_S="${MAIPAI_REAL_RUN_TURN_S:-120}"
REPORT="${MAIPAI_REAL_RUN_REPORT:-$ROOT/data-scratch/code-chat-local/real-run.md}"
PERSON="${MAIPAI_REAL_RUN_PERSON:-Sage}"
BASE="$API/api/code/sessions"

# Refuse the live hub (3000) and the main checkout (8787), by port or by an address that omits the port.
hostport="${API#*://}"; hostport="${hostport%%/*}"
port="${hostport##*:}"; [[ "$hostport" == *:* ]] || port=""
if [[ "$port" == "3000" || "$port" == "8787" ]]; then
  echo "Refused: $API is the family's live hub or the main checkout. Start the workbench (bash scripts/dev.sh start) and use its API, usually http://localhost:8780." >&2; exit 2
fi
command -v jq >/dev/null || { echo "jq is missing. Install it (brew install jq), then run this again." >&2; exit 2; }
command -v curl >/dev/null || { echo "curl is missing, so the API cannot be reached." >&2; exit 2; }

# Free memory, printed before any model call.
free_pct=""
if command -v memory_pressure >/dev/null; then
  free_pct="$(memory_pressure 2>/dev/null | sed -n 's/.*free percentage: *\([0-9][0-9]*\)%.*/\1/p' | head -1)"
fi
if [[ -z "$free_pct" ]] && command -v vm_stat >/dev/null; then
  ps="$(sysctl -n hw.pagesize 2>/dev/null || echo 4096)"; total="$(sysctl -n hw.memsize 2>/dev/null || echo 0)"
  freep="$(vm_stat | awk '/Pages free|Pages inactive|Pages speculative/ {gsub(/\./,"",$NF); s+=$NF} END {print s+0}')"
  [[ "$total" -gt 0 ]] && free_pct=$(( freep * ps * 100 / total ))
fi
echo "System memory free: ${free_pct:-unknown}%"
if [[ -n "$free_pct" && "$free_pct" -lt 15 && $FORCE -eq 0 ]]; then
  echo "Refused: only ${free_pct}% of memory is free (under 15%). Close heavy jobs, then run again, or pass --force." >&2; exit 2
fi

TMP="$(mktemp -d)"; JAR="$TMP/jar"; BODY="$TMP/body"; STREAM="$TMP/stream"; : > "$STREAM"
SID=""; STREAM_PID=""; FAILS=0; STEPS=0
mkdir -p "$(dirname "$REPORT")"
{
  echo "# Local coder real run"
  echo
  echo "- Date: $(date '+%Y-%m-%d %H:%M')"
  echo "- API: $API"
  echo "- System memory free before the first model call: ${free_pct:-unknown}%"
  echo
} > "$REPORT"

cleanup() {
  [[ -n "$STREAM_PID" ]] && kill "$STREAM_PID" 2>/dev/null
  if [[ -n "$SID" ]]; then curl -sS -m 30 -b "$JAR" -X DELETE "$BASE/$SID" -o /dev/null 2>/dev/null; fi
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

HTTP=""
api() { # METHOD URL [json]  -> body in $BODY, status in $HTTP
  local m="$1" u="$2" d="${3:-}"
  if [[ -n "$d" ]]; then HTTP="$(curl -sS -m 30 -b "$JAR" -c "$JAR" -X "$m" -H 'Content-Type: application/json' --data "$d" -o "$BODY" -w '%{http_code}' "$u" 2>"$TMP/err")"
  else HTTP="$(curl -sS -m 30 -b "$JAR" -c "$JAR" -X "$m" -o "$BODY" -w '%{http_code}' "$u" 2>"$TMP/err")"; fi
  [[ "$HTTP" =~ ^[0-9]{3}$ ]] || HTTP="000"
}
errtext() { jq -r '.error // empty' "$BODY" 2>/dev/null | head -c 300; }

pass() { STEPS=$((STEPS+1)); echo "- PASS step $1: $2 | $3 | $4" | tee -a "$REPORT"; }
fail() { STEPS=$((STEPS+1)); FAILS=$((FAILS+1)); echo "- FAIL step $1: $2 | $3 | $4" | tee -a "$REPORT"; }
finish() {
  echo | tee -a "$REPORT" >/dev/null
  if [[ $FAILS -eq 0 ]]; then echo "Result: all $STEPS steps passed." | tee -a "$REPORT"; exit 0; fi
  echo "Result: $FAILS of $STEPS steps failed." | tee -a "$REPORT"; exit 1
}
die() { fail "$@"; echo "- Stopped: the later steps need this one. Fix the cause named above, then run again." | tee -a "$REPORT"; finish; }

view() { api GET "$BASE/$SID"; }
state() { view; jq -r '.session.state // "unknown"' "$BODY"; }
pending() { jq -r '.requests[0].request_id // empty' "$BODY"; }
# Characters of agent text in the stream so far (the last frame per message id wins).
agent_chars() {
  jq -nR '[inputs | fromjson? | select((.type // "") | test("^coding_message")) | .data] | group_by(.id) | map(last) | map(select(.role == "agent") | [.parts[]? | select(.type == "text") | .text] | join("")) | join("") | length' "$STREAM" 2>/dev/null || echo 0
}
now() { date +%s.%N; }
secs() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.1f", b - a }'; }

send() { # text -> sets TURN (turn id) ; returns nonzero on refusal
  api POST "$BASE/$SID/messages" "$(jq -nc --arg t "$1" '{text:$t}')"
  [[ "$HTTP" == "202" ]] || return 1
  TURN="$(jq -r '.turn_id // .queued_message_id // "none"' "$BODY")"
}
# Wait for the turn to end: state idle (or another resting state) after the session was seen busy, or 5 s of idle with agent text added.
# Prints the end state; returns 1 on timeout or when a request waits and WANT_REQ is not set.
wait_end() { # baseline_chars
  local base="$1" t0 st seen_busy=0 idle_since="" n
  t0="$(now)"
  while :; do
    st="$(state)"
    case "$st" in working|starting|queued) seen_busy=1; idle_since="";; esac
    if [[ "$st" == "needs_you" ]]; then echo "needs_you"; return 0; fi
    case "$st" in idle|done|failed|blocked|paused)
      n="$(agent_chars)"
      if [[ $seen_busy -eq 1 || "$n" -gt "$base" ]]; then echo "$st"; return 0; fi
      [[ -z "$idle_since" ]] && idle_since="$(now)"
      if awk -v a="$idle_since" -v b="$(now)" 'BEGIN { exit !(b - a > 8) }'; then echo "$st"; return 0; fi;;
    esac
    if awk -v a="$t0" -v b="$(now)" -v m="$TURN_S" 'BEGIN { exit !(b - a > m) }'; then echo "timeout(last state $st)"; return 1; fi
    sleep 1
  done
}
wait_first_text() { # baseline_chars -> prints seconds to first new text; returns 1 on timeout
  local base="$1" t0; t0="$(now)"
  while :; do
    if [[ "$(agent_chars)" -gt "$base" ]]; then secs "$t0" "$(now)"; return 0; fi
    if awk -v a="$t0" -v b="$(now)" -v m="$TURN_S" 'BEGIN { exit !(b - a > m) }'; then echo "timeout"; return 1; fi
    sleep 0.5
  done
}
wait_request() { # waits for a pending request card; prints its id
  local t0 id; t0="$(now)"
  while :; do
    view; id="$(pending)"
    if [[ -n "$id" && "$(jq -r '.session.state' "$BODY")" == "needs_you" ]]; then echo "$id"; return 0; fi
    if awk -v a="$t0" -v b="$(now)" -v m="$TURN_S" 'BEGIN { exit !(b - a > m) }'; then echo ""; return 1; fi
    sleep 1
  done
}
changes_has() { api GET "$BASE/$SID/changes"; [[ "$HTTP" == "200" ]] && jq -e --arg f "$1" '[.files[]?.path] | any(. == $f or endswith("/" + $f))' "$BODY" >/dev/null 2>&1; }
changes_summary() { jq -r '"available=\(.available) files=\([.files[]?.path] | join(","))"' "$BODY" 2>/dev/null; }

# ---- Step 1: sign in
SECRET="${MAIPAI_REAL_RUN_SECRET:-}"
if [[ -z "$SECRET" && -r "$ROOT/scripts/dev.sh" ]]; then
  SECRET="$(sed -n 's/.*Sign in as Sage with the secret \([^ ."]*\).*/\1/p' "$ROOT/scripts/dev.sh" | head -1)"
fi
[[ -n "$SECRET" ]] || die 1 "sign in" "-" "no secret: set MAIPAI_REAL_RUN_SECRET to the one bash scripts/dev.sh start printed"
api GET "$API/api/auth/profiles"
[[ "$HTTP" == "200" ]] || die 1 "sign in" "GET /api/auth/profiles" "HTTP $HTTP: the workbench API did not answer at $API. Run bash scripts/dev.sh start, then bash scripts/dev.sh url for the API address"
PID="$(jq -r --arg n "$PERSON" '[.[] | select((.display_name // .displayName) == $n)][0].id // empty' "$BODY")"
[[ -n "$PID" ]] || die 1 "sign in" "GET /api/auth/profiles" "no profile named $PERSON: this is not the seeded demo household"
api POST "$API/api/auth/verify-secret" "$(jq -nc --arg p "$PID" --arg s "$SECRET" '{personId:$p,secret:$s}')"
unset SECRET
[[ "$HTTP" == "200" ]] || die 1 "sign in" "POST /api/auth/verify-secret" "HTTP $HTTP $(errtext): the secret was refused. Set MAIPAI_REAL_RUN_SECRET to the one the workbench printed"
[[ "$(jq -r '.totpRequired' "$BODY")" == "false" ]] || die 1 "sign in" "POST /api/auth/verify-secret" "a second factor is on for $PERSON; the demo household has none, so this is not the workbench"
api GET "$BASE/tiers"
if [[ "$HTTP" == "403" ]]; then
  msg="$(errtext)"
  api PUT "$API/api/settings" '{"scope":"household","key":"coding.enabled","value":true}'
  [[ "$HTTP" == "200" ]] || die 1 "sign in, coding on" "PUT /api/settings" "Coding refused ($msg) and turning it on gave HTTP $HTTP $(errtext)"
  api GET "$BASE/tiers"
  coding_note="coding.enabled was off and was turned on"
else coding_note="coding already on"; fi
[[ "$HTTP" == "200" ]] || die 1 "sign in, coding on" "GET /api/code/sessions/tiers" "HTTP $HTTP $(errtext): Code is not ready here. Open Settings, Coding, or run bash scripts/dev.sh start again"
pass 1 "signed in as $PERSON ($coding_note)" "POST /api/auth/verify-secret" "HTTP 200"

# ---- Step 2: what is offered
TIERS_JSON="$(jq -c '.tiers' "$BODY")"; LAST_TIER="$(jq -r '.last' "$BODY")"
FIRST_TIER="$(jq -r '.[0] // empty' <<<"$TIERS_JSON")"
api GET "$BASE/modes";        MODES="$( [[ "$HTTP" == "200" ]] && jq -r '[.modes[].id] | join(",")' "$BODY")"; M_HTTP="$HTTP"
api GET "$BASE/environments"; ENVS="$( [[ "$HTTP" == "200" ]] && jq -r '[.environments[] | "\(.name) on \(.computer)"] | join("; ")' "$BODY")"; E_HTTP="$HTTP"
ENV_ID="$(jq -r '.default_id // empty' "$BODY")"
if [[ -n "$FIRST_TIER" && "$M_HTTP" == "200" && "$E_HTTP" == "200" && -n "$ENV_ID" && "$MODES" == *ask* && "$MODES" == *plan* ]]; then
  pass 2 "offered lists read" "GET /tiers, /modes, /environments" "levels=$(jq -r 'join(",")' <<<"$TIERS_JSON") (last used $LAST_TIER); modes=$MODES; environments=$ENVS"
else
  die 2 "offered lists read" "GET /tiers, /modes, /environments" "modes HTTP $M_HTTP, environments HTTP $E_HTTP, first level '${FIRST_TIER:-none}', default environment '${ENV_ID:-none}': Code is not set up. Check Settings, Coding"
fi

# ---- Step 3: start the session
api POST "$BASE" "$(jq -nc --arg env "$ENV_ID" --arg tier "$FIRST_TIER" '{title:"Real run", repo:{kind:"none",base_branch:"main",work_branch:"code/real-run"}, environment_id:$env, mode:"ask", worker:"local", tier:$tier}')"
if [[ "$HTTP" == "201" ]]; then
  SID="$(jq -r '.id' "$BODY")"
  pass 3 "session started (worker local, ask, level $FIRST_TIER)" "POST /api/code/sessions" "id=$SID state=$(jq -r '.state' "$BODY") mode=$(jq -r '.mode' "$BODY") tier=$(jq -r '.tier' "$BODY") agent_kind=$(jq -r '.agent_kind' "$BODY")"
else
  die 3 "session started" "POST /api/code/sessions" "HTTP $HTTP $(errtext)"
fi
# One stream for the whole session; the script reads it as it grows.
curl -sS -N -m 3600 -b "$JAR" "$BASE/$SID/stream?after=0" >> "$STREAM" 2>/dev/null &
STREAM_PID=$!

# ---- Step 4: first message and stream
base="$(agent_chars)"
send "Reply with the single word ready." || die 4 "first message" "POST /{id}/messages" "HTTP $HTTP $(errtext)"
first="$(wait_first_text "$base")" || die 4 "first text arrives" "GET /{id}/stream" "no agent text in ${TURN_S}s. The model may be loading or busy: check bash scripts/dev.sh url and the Stack status, then run again"
end="$(wait_end "$base")" || die 4 "turn ends" "GET /{id}" "turn did not end: $end"
pass 4 "message answered, text streamed" "POST /{id}/messages, GET /{id}/stream" "seconds to first text=$first; agent chars=$(agent_chars); end state=$end"

# ---- Step 5: context
api GET "$BASE/$SID/context"
if [[ "$HTTP" == "200" ]]; then
  src="$(jq -r '.source' "$BODY")"; used="$(jq -r '.used_tokens' "$BODY")"
  detail="used_tokens=$used window_tokens=$(jq -r '.window_tokens' "$BODY") source=$src model=$(jq -r '.model_name' "$BODY")"
  if [[ "$src" == "engine" && "$used" -gt 0 ]]; then pass 5 "context read from the engine" "GET /{id}/context" "$detail"
  else fail 5 "context read from the engine" "GET /{id}/context" "$detail (need source=engine and used_tokens>0; the Stack engine reported no usage: check the engine is the real one, not an estimate)"; fi
else fail 5 "context read" "GET /{id}/context" "HTTP $HTTP $(errtext)"; fi

# ---- Step 6: approval gate
PROMPT_FILE="Create a file named hello.txt containing hi."
base="$(agent_chars)"
send "$PROMPT_FILE" || die 6 "approval gate" "POST /{id}/messages" "HTTP $HTTP $(errtext)"
req="$(wait_request)"
if [[ -z "$req" ]]; then
  fail 6 "deny path: a pending request appears" "GET /{id}" "no request in ${TURN_S}s (state $(state)). The agent did not ask to write; ask mode should hold every write"
else
  api POST "$BASE/$SID/requests/$req" '{"answer":"deny"}'; dh="$HTTP"
  end="$(wait_end "$base")"; api GET "$BASE/$SID/changes"; sum="$(changes_summary)"
  if [[ "$dh" == "200" ]] && ! changes_has hello.txt; then pass 6 "deny: nothing written" "POST /{id}/requests/{request}, GET /{id}/changes" "answer HTTP $dh; end=$end; $sum"
  else fail 6 "deny: nothing written" "POST /{id}/requests/{request}, GET /{id}/changes" "answer HTTP $dh; end=$end; $sum (hello.txt must not be listed after a deny)"; fi
fi
base="$(agent_chars)"
send "$PROMPT_FILE" || die 6 "approval gate, allow once" "POST /{id}/messages" "HTTP $HTTP $(errtext)"
req="$(wait_request)"
if [[ -z "$req" ]]; then
  fail 6 "allow path: a pending request appears" "GET /{id}" "no request in ${TURN_S}s (state $(state))"
else
  api POST "$BASE/$SID/requests/$req" '{"answer":"allow","scope":"once"}'; ah="$HTTP"
  end="$(wait_end "$base")"; api GET "$BASE/$SID/changes"; sum="$(changes_summary)"
  if [[ "$ah" == "200" ]] && changes_has hello.txt; then pass 6 "allow once: change listed" "POST /{id}/requests/{request}, GET /{id}/changes" "answer HTTP $ah; end=$end; $sum"
  else fail 6 "allow once: change listed" "POST /{id}/requests/{request}, GET /{id}/changes" "answer HTTP $ah; end=$end; $sum (hello.txt should be listed; if available=false the hub sandbox may not report changes for this repo choice)"; fi
fi

# ---- Step 7: mode and level change mid-session
api PUT "$BASE/$SID/mode" '{"mode":"plan"}'
if [[ "$HTTP" != "200" ]]; then fail 7 "switch to plan" "PUT /{id}/mode" "HTTP $HTTP $(errtext)"
else
  base="$(agent_chars)"; asked=0
  send "Create a file named nope.txt." || die 7 "plan message" "POST /{id}/messages" "HTTP $HTTP $(errtext)"
  t0="$(now)"; end=""
  while :; do
    st="$(state)"; [[ -n "$(pending)" ]] && asked=1
    case "$st" in idle|done|failed|blocked) [[ "$(agent_chars)" -gt "$base" || "$(secs "$t0" "$(now)" | cut -d. -f1)" -ge 8 ]] && { end="$st"; break; };; esac
    [[ "$st" == "needs_you" ]] && { asked=1; break; }
    [[ "$(secs "$t0" "$(now)" | cut -d. -f1)" -ge "$TURN_S" ]] && { end="timeout"; break; }
    sleep 1
  done
  changes_has nope.txt && wrote=1 || wrote=0
  if [[ $asked -eq 0 && $wrote -eq 0 && "$end" != "timeout" ]]; then pass 7 "plan mode: no ask, no change" "PUT /{id}/mode, POST /{id}/messages, GET /{id}/changes" "mode=plan; asked=0; nope.txt listed=0; end=$end"
  else fail 7 "plan mode: no ask, no change" "PUT /{id}/mode, GET /{id}/changes" "asked=$asked nope.txt listed=$wrote end=$end (plan must change nothing and ask nothing)"; fi
fi
count="$(jq 'length' <<<"$TIERS_JSON")"
if [[ "$count" -gt 1 ]]; then
  other="$(jq -r --arg f "$FIRST_TIER" '[.[] | select(. != $f)][0]' <<<"$TIERS_JSON")"
  api PUT "$BASE/$SID/tier" "$(jq -nc --arg t "$other" '{tier:$t}')"; th="$HTTP"
  view
  if [[ "$th" == "200" && "$(jq -r '.session.tier' "$BODY")" == "$other" ]]; then pass 7 "level changed" "PUT /{id}/tier" "$FIRST_TIER -> $other, read back tier=$(jq -r '.session.tier' "$BODY")"
  else fail 7 "level changed" "PUT /{id}/tier" "HTTP $th; read back tier=$(jq -r '.session.tier' "$BODY")"; fi
else
  pass 7 "level change" "GET /tiers" "only one level offered ($FIRST_TIER); nothing to switch to"
fi

# ---- Step 8: real Stop mid-turn
api PUT "$BASE/$SID/mode" '{"mode":"ask"}' >/dev/null
base="$(agent_chars)"
send "Count slowly from 1 to 300, one number per line." || die 8 "stop test message" "POST /{id}/messages" "HTTP $HTTP $(errtext)"
if first="$(wait_first_text "$base")"; then
  t0="$(now)"; api POST "$BASE/$SID/stop"; sh="$HTTP"
  idle_s=""
  while :; do
    st="$(state)"
    case "$st" in idle|done|failed|blocked|paused) idle_s="$(secs "$t0" "$(now)")"; break;; esac
    [[ "$(secs "$t0" "$(now)" | cut -d. -f1)" -ge 40 ]] && break
    sleep 0.5
  done
  if [[ "$sh" == "200" && -n "$idle_s" ]] && awk -v s="$idle_s" 'BEGIN { exit !(s < 20) }'; then
    base="$(agent_chars)"
    if send "Reply with the single word ok." && wait_first_text "$base" >/dev/null && end="$(wait_end "$base")"; then
      pass 8 "stop is real, session still answers" "POST /{id}/stop, GET /{id}, POST /{id}/messages" "seconds to idle after stop=$idle_s (limit 20; end checkpoint waits up to 8); first text before stop after ${first}s; follow-up answered, end=$end"
    else fail 8 "follow-up after stop" "POST /{id}/messages" "idle after stop in ${idle_s}s but the next message got no answer in ${TURN_S}s. Check the model slot with bash scripts/dev.sh url and the Stack status"; fi
  else fail 8 "stop returns to idle in under 20 s" "POST /{id}/stop" "stop HTTP $sh; seconds to idle=${idle_s:-never within 40}. The turn did not end: see checkpointWait in backend/src/lib/codingTurns.ts"; fi
else fail 8 "stop test" "GET /{id}/stream" "no text started within ${TURN_S}s, so there was nothing to stop. Check the model is loaded, then run again"; fi

# ---- Step 9: end the session
gone_id="$SID"
api DELETE "$BASE/$gone_id"; dh="$HTTP"
api GET "$BASE/$gone_id"; gh="$HTTP"
api GET "$BASE"; listed="$(jq -r --arg i "$gone_id" '[.[]?.id] | index($i) != null' "$BODY" 2>/dev/null)"
if [[ "$dh" == "200" && ( "$gh" == "404" || "$listed" == "false" ) ]]; then
  SID=""
  pass 9 "session ended and gone" "DELETE /{id}, GET /{id}, GET /" "delete HTTP $dh; read back HTTP $gh; in list=$listed; model slot and sandbox release: not observable through Home"
else fail 9 "session ended and gone" "DELETE /{id}, GET /{id}" "delete HTTP $dh; read back HTTP $gh; in list=$listed (the trap tries to delete it again)"; fi
finish
