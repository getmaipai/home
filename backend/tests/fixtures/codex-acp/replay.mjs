// Replays a recorded codex-acp conversation (an .ndjson made by scripts/bench/codexRealCheck.mjs) as a stand-in adapter process, so the suite runs
// the real adapter's own words with no login, no network and no quota.
//   node replay.mjs <fixture.ndjson> [--proc N]
// Each request the client sends is matched to the next unused recorded request with the same method; what the real adapter sent back after it is
// replayed, with ids rewritten. A recorded permission ask waits for the client's answer; a recorded cancel waits for the client's cancel.
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [, , file, flag, procArg] = process.argv;
const proc = flag === "--proc" ? Number(procArg) : 0;
const log = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => (e.proc ?? 0) === proc);
const used = new Set();
// REPLAY_LOG=<file>: this process writes its pid and every line the client sent, so a test can see what Home really asked for.
const seen = (o) => { if (process.env.REPLAY_LOG) appendFileSync(process.env.REPLAY_LOG, JSON.stringify(o) + "\n"); };
seen({ pid: process.pid, codex_home: process.env.CODEX_HOME ?? null, home: process.env.HOME ?? null, env_keys: Object.keys(process.env).sort() });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const pace = Number(process.env.REPLAY_PACE ?? 0);
let waiting = null; // { kind: "response" | "notify", method?, resume }
let nextAskId = 9000;

async function playFrom(index, actualId, recordedId) {
  for (let i = index + 1; i < log.length; i++) {
    const { dir, msg } = log[i];
    if (dir === "in") {
      if (msg.id !== undefined && !msg.method) { if (msg.id === recordedId) { out({ ...msg, id: actualId }); return; } continue; } // another request's answer
      if (msg.id !== undefined && msg.method) { const id = nextAskId++; out({ ...msg, id }); await new Promise((resume) => { waiting = { kind: "response", id, resume }; }); continue; }
      // REPLAY_PACE=<ms>: a pause before each update the adapter sends, so a test can act while a turn is still running.
      if (pace) await new Promise((r) => setTimeout(r, pace));
      out(msg); continue;
    }
    if (msg.method && msg.id === undefined) { await new Promise((resume) => { waiting = { kind: "notify", method: msg.method, resume }; }); continue; }
    // the client's recorded answer to an ask was consumed above; a later recorded request belongs to another exchange
  }
  out({ jsonrpc: "2.0", id: actualId, error: { code: -32603, message: "fixture ended before the answer" } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  seen(m);
  if (m.id !== undefined && !m.method) { if (waiting?.kind === "response" && waiting.id === m.id) { const w = waiting; waiting = null; w.resume(m.result); } return; }
  if (m.id === undefined) { if (waiting?.kind === "notify" && waiting.method === m.method) { const w = waiting; waiting = null; w.resume(); } return; }
  // REPLAY_HANG=<method>: never answered (a turn that hangs). REPLAY_FAIL=<method>:<code>:<message>: answered with that error (a login that ran out mid-turn).
  if (process.env.REPLAY_HANG === m.method) return;
  const fail = (process.env.REPLAY_FAIL ?? "").split(":");
  if (fail[0] === m.method) { out({ jsonrpc: "2.0", id: m.id, error: { code: Number(fail[1]), message: fail.slice(2).join(":") } }); return; }
  const index = log.findIndex((e, i) => !used.has(i) && e.dir === "out" && e.msg.method === m.method && e.msg.id !== undefined);
  // REPLAY_OK=<method,method>: methods answered with an empty result when the recording has none left (the recorder did not send them).
  if (index < 0 && (process.env.REPLAY_OK ?? "").split(",").includes(m.method)) { out({ jsonrpc: "2.0", id: m.id, result: {} }); return; }
  if (index < 0) { out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `the recorded conversation has no (more) ${m.method}` } }); return; }
  used.add(index);
  void playFrom(index, m.id, log[index].msg.id);
});
