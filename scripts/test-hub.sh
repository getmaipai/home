#!/usr/bin/env bash
# Intent: a private test hub with demo data that an outside client can connect to in one command, with a limited key that can be withdrawn.
# Wraps `dev.sh start --own` (demo household, loopback only, a leased 88xx port, never 8787 or the live hub). Contract: docs/dev/test-hub.md.
#   bash scripts/test-hub.sh start|stop|url|key|key --revoke <id>|--self-test
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
root="${MAIPAI_DEV_ROOT:-$(cd "$script_dir/.." && pwd -P)}"
state="$root/data/dev"
dev() { MAIPAI_DEV_ROOT="$root" bash "$script_dir/dev.sh" "$@"; }

running() {
  local pid
  pid="$(cat "$state/backend.pid" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}
port() {
  if ! running; then echo "The test hub is not running. Start it with: bash scripts/test-hub.sh start" >&2; exit 1; fi
  cat "$state/port"
}

# In the main checkout dev.sh would pick 8787, so name a free 88xx port there. A worktree already gets its own.
start() { # $1: start (keep the demo data) or reseed (a fresh demo household)
  local args=("$1" --own) p
  if ! running && [[ -d "$root/.git" ]]; then
    for ((p=8800; p<8900; p++)); do
      if ! nc -z 127.0.0.1 "$p" >/dev/null 2>&1 && ! nc -z 127.0.0.1 "$((p + 1000))" >/dev/null 2>&1; then args+=(--port "$p"); break; fi
    done
    ((${#args[@]} > 2)) || { echo "No free port in 8800-8899. Stop another development hub and try again." >&2; exit 1; }
  fi
  dev "${args[@]}"
}

# The client calls. Secrets stay inside this process: nothing goes on a command line. argv: make | revoke <id> | selftest
client() {
  local p
  p="$(port)" || exit 1
  MAIPAI_TEST_HUB_URL="http://127.0.0.1:$p" bun - "$@" <<'EOF'
const base = process.env.MAIPAI_TEST_HUB_URL!;
const [action, keyId] = process.argv.slice(2);

async function call(path: string, init: RequestInit = {}, ms = 30_000) {
  return fetch(base + path, { ...init, headers: { "Content-Type": "application/json", ...init.headers }, signal: AbortSignal.timeout(ms) });
}
function fail(message: string): never { console.error(message); process.exit(1); }

// The demo household's owner, with the demo secret scripts/seed.ts sets. A key is made and withdrawn from a signed-in session.
async function signIn(): Promise<string> {
  const profiles = (await (await call("/api/auth/profiles")).json()) as { id: string; displayName?: string; display_name?: string }[];
  const sage = profiles.find((p) => (p.displayName ?? p.display_name) === "Sage") ?? fail("The demo person Sage is missing. Run: bash scripts/dev.sh reseed --own");
  const res = await call("/api/auth/verify-secret", { method: "POST", body: JSON.stringify({ personId: sage.id, secret: "correcthorsebattery" }) });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  return res.ok && cookie ? cookie : fail(`Signing in to the test hub failed (${res.status}). Run: bash scripts/dev.sh reseed --own`);
}
async function makeKey(cookie: string) {
  const res = await call("/api/settings/api-keys", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ name: "test client", scopes: ["turn"], expires_in_days: 7 }) });
  if (!res.ok) fail(`Making the key failed (${res.status}): ${await res.text()}`);
  return (await res.json()) as { key: { id: string }; secret: string };
}
async function revoke(cookie: string, id: string) {
  const res = await call(`/api/settings/api-keys/${encodeURIComponent(id)}`, { method: "DELETE", headers: { Cookie: cookie } });
  if (!res.ok) fail(`Withdrawing key ${id} failed (${res.status}). Check the id that 'key' printed.`);
}
const turn = (secret: string, text: string) => call("/v1/chat/completions", {
  method: "POST", headers: { Authorization: `Bearer ${secret}` },
  body: JSON.stringify({ model: "maipai", stream: true, messages: [{ role: "user", content: text }] }),
}, 240_000);

const cookie = await signIn();
if (action === "revoke") {
  await revoke(cookie, keyId!);
  console.log(`Withdrew key ${keyId}.`);
} else if (action === "make") {
  const made = await makeKey(cookie);
  console.log(`Base URL: ${base}\nKey id: ${made.key.id}\nKey (shown once, demo hub only, 7 days): ${made.secret}`);
} else {
  const made = await makeKey(cookie);
  async function say(text: string): Promise<string> {
    const res = await turn(made.secret, text);
    if (!res.ok || !res.headers.get("content-type")?.startsWith("text/event-stream")) fail(`FAIL: the text turn was refused (${res.status}): ${await res.text()}`);
    const events = (await res.text()).split("\n\n").filter((e) => e.startsWith("data: ")).map((e) => e.slice(6));
    const answer = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0].delta.content ?? "").join("");
    if (!answer.trim() || events.at(-1) !== "[DONE]") fail("FAIL: no streamed answer arrived. Check that the Stack answers, then read data/dev/backend.log.");
    return answer;
  }
  console.log(`ok: streamed answer of ${(await say("Say hello in one short sentence.")).length} characters`);
  // The approval card: a reminder for another person is asked about first, and the next turn answers it. The reminder itself is read
  // back from the signed-in session, because the model words the answer differently from run to run.
  const hasReminder = async () => (await (await call("/api/scheduler/jobs", { headers: { Cookie: cookie } })).text()).includes("bins");
  const card = await say("Remind Marlow to take out the bins at 6 pm.");
  if (!card.includes("Set a reminder for Marlow?")) fail(`FAIL: no approval card arrived, got: ${card}`);
  if (await hasReminder()) fail("FAIL: the reminder was set before the card was answered.");
  const done = await say("yes");
  if (!(await hasReminder())) fail(`FAIL: answering the card did not set the reminder, got: ${done}`);
  console.log("ok: the approval card was asked and answered");
  await revoke(cookie, made.key.id);
  const after = await turn(made.secret, "hello");
  if (after.status !== 401) fail(`FAIL: the withdrawn key still got ${after.status}, expected 401.`);
  console.log("ok: the withdrawn key is refused (401)");
}
EOF
}

case "${1:-}" in
  start) start start; echo "Test hub ready. Next: bash scripts/test-hub.sh key" ;;
  stop) dev stop --own ;;
  url) p="$(port)" || exit 1; echo "http://127.0.0.1:$p" ;;
  key)
    case "${2:-}" in
      "") client make ;;
      --revoke) [[ -n "${3:-}" ]] || { echo "Name the key to withdraw: bash scripts/test-hub.sh key --revoke <id>" >&2; exit 2; }; client revoke "$3" ;;
      *) echo "Unknown option: $2. Use key, or key --revoke <id>." >&2; exit 2 ;;
    esac ;;
  --self-test)
    # A fresh demo household every time: an earlier turn in the same conversation changes how the model answers the card check.
    if running; then echo "Stop the test hub first: bash scripts/test-hub.sh stop. The self-test starts its own with fresh demo data." >&2; exit 1; fi
    trap 'dev stop --own >/dev/null 2>&1 || true' EXIT
    start reseed
    client selftest
    echo "PASS: test hub self-test" ;;
  *) echo "Usage: bash scripts/test-hub.sh <start|stop|url|key [--revoke <id>]|--self-test>" >&2; exit 2 ;;
esac
