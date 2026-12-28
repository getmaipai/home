// A stand-in adapter that replays one recording made by record.mjs: `node replay.mjs <fixture.ndjson>`. It answers in the recorded adapter's own words.
// It sends the recorded adapter lines until the recording shows a client line, waits for the real client to send one, then carries on.
// Recorded client request ids are mapped to the live ones, and {{CWD}} becomes this process's working folder.
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const fill = (text) => text.split("{{CWD}}").join(process.cwd()).split("{{HOME}}").join("/home/sage");
const records = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(fill(l)));
let at = 0; const ids = new Map();
const recordedSession = records.map((r) => r.m?.params?.sessionId).find((v) => typeof v === "string") ?? "recorded-session"; let asNew;
if (process.env.REPLAY_PID) appendFileSync(process.env.REPLAY_PID, `${process.pid}\n`);
// REPLAY_ENV names a file that gets what this process was started with: the config home it was pointed at, and whether any provider key or token reached it (names only, never a value).
if (process.env.REPLAY_ENV) appendFileSync(process.env.REPLAY_ENV, `${JSON.stringify({ pid: process.pid, cwd: process.cwd(), HOME: process.env.HOME ?? null, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, secrets: Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET/.test(k)) })}\n`);
const pump = () => {
  while (at < records.length && records[at].d === "a") {
    const m = { ...records[at++].m };
    if (m.id !== undefined && m.method === undefined && ids.has(m.id)) m.id = ids.get(m.id);
    // A new session asked of a recording that begins with a load: the load's answer is given with the recorded session id.
    if (m.id !== undefined && m.id === asNew && m.result) { m.result = { ...m.result, sessionId: recordedSession }; asNew = undefined; }
    process.stdout.write(`${JSON.stringify(m)}\n`);
  }
  if (at >= records.length && process.argv.includes("--exit-at-end")) process.exit(0);
};
createInterface({ input: process.stdin }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  // REPLAY_LOG names a file that gets every line the client sent, so a test can read what Home really asked for.
  if (process.env.REPLAY_LOG) appendFileSync(process.env.REPLAY_LOG, `${line}\n`);
  // A cancel can arrive at any moment: skip ahead to the recorded cancel so the recorded "cancelled" answer follows.
  if (m.method === "session/cancel") { const next = records.findIndex((r, i) => i >= at && r.d === "c" && r.m.method === "session/cancel"); if (next >= 0) { at = next + 1; pump(); } return; }
  const rec = records[at];
  if (!rec || rec.d !== "c") return;
  if (m.method !== undefined && rec.m.method !== m.method) {
    // The client's call order may differ from the recording: a call the recording has later is found there (what lies between is skipped);
    // a call it never made gets an empty answer.
    let later = records.findIndex((r, i) => i > at && r.d === "c" && r.m.method === m.method);
    if (later < 0 && m.method === "session/new") { later = records.findIndex((r, i) => i >= at && r.d === "c" && r.m.method === "session/load"); if (later >= 0) asNew = m.id; }
    if (later < 0) { if (m.id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} })}\n`); return; }
    at = later;
  }
  const hit = records[at];
  if (m.method !== undefined && m.id !== undefined && hit.m.id !== undefined) ids.set(hit.m.id, m.id);
  at += 1; pump();
}).on("close", () => process.exit(0));
