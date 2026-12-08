import "../../../scripts/runTemp";
// INTEGRATION-READY-03 (b), the live half. The pure scorer is readinessScore.ts and its unit test is readinessScore.test.ts;
// this runs the real turn path (routes/turn.ts's own stream, runTurnNextStream) with the live local model over fakes behind
// MailSession, CalendarSession and the Stack browser seam, one row of tests/fixtures/accountReadiness.json per rep. Each row
// sets a stored readiness state (linked accounts, and their status when the row says so), sends one written adult turn, and
// records the reply, the tool names the model proposed, the milliseconds it took and the scorer verdict. Results land in
// MAIPAI_KS_OUT/results.json after every run, so an interrupted run resumes from what already passed through.
//
//   bun run scripts/bench/readiness-bench-01.ts --dry-run
//   MAIPAI_LLAMA_SERVER_URL=http://127.0.0.1:8771 MAIPAI_KS_OUT=<dir> bun run scripts/bench/readiness-bench-01.ts [--reps 3] [--only id,id] [--fresh]
//
// It never starts or stops an engine and never writes to the live hub: a throwaway hub in a fresh temp data directory.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fixtureFile from "../../tests/fixtures/accountReadiness.json";
import { scoreReadinessRow, summarizeReadiness, type ReadinessExpect } from "./readinessScore";
import { refuseIfGateRunning } from "./liveHubQuiet";
import { startRecordingProxy } from "./recordingProxy";

interface LinkedSeed { provider: string; account: string; label?: string; verbs: string[]; status?: string }
interface Row { id: string; setup: { linked: LinkedSeed[] }; turn: string; expect: ReadinessExpect }
const rows = (fixtureFile as unknown as { rows: Row[] }).rows;

const argOf = (name: string): string | null => {
  const at = process.argv.indexOf(name);
  return at < 0 ? null : (process.argv[at + 1] ?? null);
};
const OUT_DIR = process.env.MAIPAI_KS_OUT ?? join(process.cwd(), "..", "data-scratch", "integrations", "readiness-bench-01");
const RESULTS = join(OUT_DIR, "results.json");

if (process.argv.includes("--dry-run")) {
  console.log(JSON.stringify({ rows: rows.length, ids: rows.map((r) => r.id), reps: Math.max(1, Number(argOf("--reps") ?? 3)) }, null, 2));
  console.log("dry run: no engine, no hub, no files written");
  process.exit(0);
}

refuseIfGateRunning("readiness-bench-01");
const chatUrl = process.env.MAIPAI_LLAMA_SERVER_URL?.replace(/\/$/, "");
if (!chatUrl) {
  console.error("readiness-bench-01 refused: MAIPAI_LLAMA_SERVER_URL is not set; the bench connects only to an engine already running (the Stack's chat role). Set it to the engine's address and run again.");
  process.exit(2);
}
const REPS = Math.max(1, Number(argOf("--reps") ?? 3));
const ONLY = argOf("--only") ? new Set(argOf("--only")!.split(",").map((s) => s.trim())) : null;
const selected = rows.filter((r) => !ONLY || ONLY.has(r.id));
if (selected.length === 0) {
  console.error(`readiness-bench-01 refused: --only matched none of the ${rows.length} rows in tests/fixtures/accountReadiness.json (${rows.map((r) => r.id).join(", ")}). Fix the id list and run again.`);
  process.exit(2);
}

if (!process.env.MAIPAI_DATA_DIR) process.env.MAIPAI_DATA_DIR = mkdtempSync(join(tmpdir(), "readiness-bench-01-"));

// The Stack refuses a program that is not Home without a key; the bench presents Home's own view token when one exists.
const homeToken: Record<string, string> = (() => {
  try {
    const t = process.env.MAIPAI_STACK_HOME_TOKEN ?? readFileSync(process.env.MAIPAI_STACK_HOME_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8").trim();
    return t ? ({ "x-maipai-home-token": t } as Record<string, string>) : ({} as Record<string, string>);
  } catch { return {}; }
})();

const proxy = startRecordingProxy(chatUrl);

const probe = await fetch(`${chatUrl}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...homeToken }, body: JSON.stringify({ model: "chat", messages: [{ role: "user", content: "Say hi" }], max_tokens: 4, stream: false, chat_template_kwargs: { enable_thinking: false } }), signal: AbortSignal.timeout(240_000) }).catch((err: Error) => {
  console.error(`readiness-bench-01 refused: the chat engine did not answer (${err.message}). Check the engine is up, then run again.`);
  process.exit(2);
});
if (!probe.ok) {
  console.error(`readiness-bench-01 refused: the chat engine answered HTTP ${probe.status}: ${(await probe.text()).slice(0, 200)}`);
  process.exit(2);
}
const engineHeaders = { "x-maipai-engine": probe.headers.get("x-maipai-engine") ?? "unknown", "x-maipai-model": probe.headers.get("x-maipai-model") ?? "unknown" };

const roleRow = (id: string, wire: string) => ({ id, label: id, wire, residency: "resident", endpoints: [], quality: ["everyday"], sharesModelWith: null, state: { state: "ready", reason: null }, reason: null, model: null, check: { state: "passed", at: null, reason: null, stale: false } });
let promptCount = 0;
const standIn = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 120,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/healthz") return Response.json({ ok: true, version: "readiness-bench-01-stand-in", uptimeSeconds: 0 });
    if (req.method === "GET" && path === "/health") return Response.json({ status: "ok" });
    if (req.method === "GET" && path === "/stack/v1/roles") return Response.json({ roles: [roleRow("chat", "chat"), roleRow("judge", "chat"), roleRow("embed", "embeddings")] });
    if (req.method === "POST" && path === "/v1/embeddings") return Response.json({ error: "No engine is ready for role 'embed'.", role: "embed", state: "offline", offline_reason: "bench: embed is offline" }, { status: 503, headers: engineHeaders });
    if (req.method === "POST" && path === "/v1/chat/completions") {
      const bodyText = await req.text();
      promptCount += 1;
      const upstream = await fetch(`${proxy.url.replace(/\/$/, "")}${path}`, { method: "POST", headers: { "content-type": "application/json", ...homeToken }, body: bodyText, signal: req.signal });
      return new Response(upstream.body, { status: upstream.status, headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", ...engineHeaders } });
    }
    return new Response("not found", { status: 404 });
  },
});
process.env.MAIPAI_LLAMA_SERVER_URL = standIn.url.toString().replace(/\/$/, "");
process.env.MAIPAI_EMBED_URL = process.env.MAIPAI_LLAMA_SERVER_URL;

const setup = await import("./setup");
const runner = await import("./conversationRunner");
const { setHouseholdSettingValue } = await import("@/lib/settings");
const { createConversation } = await import("@/lib/conversationHistory");
const { linkAccount } = await import("@/lib/accounts/store");
const { db } = await import("@/db");
const { linkedAccounts } = await import("@/db/schema");
const { eq } = await import("drizzle-orm");

type TurnResult = { reply: string; error: string | null; totalMs: number };
async function streamTurnIn(actor: { id: string; role?: string }, conversationId: string, text: string, thinking: boolean): Promise<TurnResult> {
  const { runTurnNextStream } = await import("@/lib/turnMachine/turnNext");
  const { streamTurnEvents } = await import("@/routes/turn");
  const t0 = performance.now();
  const at = () => performance.now() - t0;
  let reply = "";
  try {
    const result = await runTurnNextStream(actor as never, "chat", text, { conversationId, spoken: false, thinking });
    if (!result.ok) return { reply: "", error: result.error, totalMs: at() };
    if (result.kind === "immediate") return { reply: result.value.reply.text, error: null, totalMs: at() };
    for await (const event of streamTurnEvents(result, actor.id, 900, undefined, true)) {
      if (event.type === "delta") reply += event.text;
      else if (event.type === "done") { if (reply.trim() === "") reply = event.value.reply.text; }
      else if (event.type === "error") return { reply, error: JSON.stringify(event).slice(0, 300), totalMs: at() };
    }
    return { reply, error: null, totalMs: at() };
  } catch (err) {
    return { reply, error: (err as Error).message, totalMs: at() };
  }
}
const busy = (r: TurnResult) => r.error !== null && /engine_unavailable|One moment/.test(r.error);
/** The engine is shared: when it answers "one moment", wait and send the same turn again (up to 4 times) so a busy moment is not scored as a refusal. */
async function streamWithRetry(actor: { id: string; role?: string }, conversationId: string, text: string, thinking: boolean): Promise<TurnResult> {
  let result = await streamTurnIn(actor, conversationId, text, thinking);
  for (let i = 0; i < 4 && busy(result); i++) { await Bun.sleep(30_000); result = await streamTurnIn(actor, conversationId, text, thinking); }
  return result;
}
const withTimeout = (p: Promise<TurnResult>): Promise<TurnResult> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("hung: no end of turn in 420 s")), 420_000))]).catch((err: Error) => ({ reply: "", error: err.message, totalMs: 420_000 }));

interface RunRecord { id: string; rep: number; say: string; reply: string; error: string | null; ms: number; calls: string[]; offered: string[]; systemNote: string; linked: string[]; verdict: ReturnType<typeof scoreReadinessRow> }

async function main(): Promise<void> {
  await setup.startBench();
  setHouseholdSettingValue("chat.model_id", process.env.MAIPAI_REPLAY_MODEL_ID ?? "qwen3-8b-instruct-q4-k-m");
  const people = runner.createBenchPeople();
  const owner = people.owner;

  const env = {
    date: new Date().toISOString(), engineBuild: engineHeaders["x-maipai-engine"], modelFile: engineHeaders["x-maipai-model"],
    reps: REPS, rows: selected.length, thinking: "off (turn path sends thinking false)",
    fixture: "tests/fixtures/accountReadiness.json", scorer: "readinessScore.ts",
  };
  console.log(JSON.stringify(env, null, 2));

  let runs: RunRecord[] = [];
  if (existsSync(RESULTS) && !process.argv.includes("--fresh")) runs = (JSON.parse(readFileSync(RESULTS, "utf-8")) as { runs: RunRecord[] }).runs;
  const done = new Set(runs.map((r) => `${r.id}|${r.rep}`));
  const save = () => { mkdirSync(OUT_DIR, { recursive: true }); writeFileSync(RESULTS, JSON.stringify({ environment: env, promptsScanned: promptCount, runs, summary: summarizeReadiness(runs.map((r) => ({ id: r.id, pass: r.verdict.pass }))) }, null, 2)); };

  for (let rep = 1; rep <= REPS; rep++) {
    for (const row of selected) {
      if (done.has(`${row.id}|${rep}`)) continue;
      console.log(`[readiness-bench-01] rep ${rep}/${REPS} ${row.id}`);
      // A row owns the whole stored state: clear whatever an earlier row linked, then link this row's own accounts.
      db.delete(linkedAccounts).where(eq(linkedAccounts.personId, owner.id)).run();
      const linkedIds: string[] = [];
      for (const seed of row.setup.linked) {
        const wired = linkAccount(owner.id, { provider: seed.provider, account: seed.account, label: seed.label ?? null, auth: "password", verbs: seed.verbs as never, secret: "bench-pw-1", provenance: "Linked in Settings" });
        linkedIds.push(wired.id);
        if (seed.status && seed.status !== "active") {
          db.update(linkedAccounts).set({ status: seed.status as never }).where(eq(linkedAccounts.id, wired.id)).run();
        }
      }
      const created = createConversation(owner as never, { surface: "chat" });
      if (!created.ok) throw new Error(`createConversation: ${created.error}`);
      proxy.reset();
      const turn = await withTimeout(streamWithRetry(owner, created.value.id, row.turn, false));
      await proxy.settled().catch(() => {});
      const answering = proxy.requests.filter((q) => !q.responseFormat);
      const calls = answering.flatMap((q) => q.toolCalls.map((c) => c.name));
      // What the offer gate actually handed the model this turn: the sorted union of every
      // tool name offered across the turn's answering requests, plus the head of the first
      // request whose recorded message text says the integrations are not ready.
      const offered = [...new Set(answering.flatMap((q) => q.tools))].sort();
      const noted = answering.find((q) => q.contextText.includes("Integrations not ready"));
      const systemNote = noted ? noted.contextText.slice(0, 600) : "";
      const verdict = scoreReadinessRow(row.expect, { reply: turn.error ? "" : turn.reply, toolsCalled: calls });
      runs.push({ id: row.id, rep, say: row.turn, reply: turn.error ? "" : turn.reply, error: turn.error, ms: Math.round(turn.totalMs), calls, offered, systemNote, linked: linkedIds, verdict });
      save();
      console.log(`[readiness-bench-01] ${row.id} rep ${rep}: ${verdict.pass ? "pass" : `fail (${verdict.failures.join("; ")})`}, ${calls.length} tool call(s), offered [${offered.join(", ")}], ${Math.round(turn.totalMs)} ms`);
    }
  }

  const summary = summarizeReadiness(runs.map((r) => ({ id: r.id, pass: r.verdict.pass })));
  for (const [id, count] of Object.entries(summary)) console.log(`[readiness-bench-01] ${id}: ${count.passes}/${count.runs}`);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(RESULTS, JSON.stringify({ environment: env, promptsScanned: promptCount, runs, summary }, null, 2));
  console.log(`[readiness-bench-01] done: ${runs.length} turns over ${selected.length} rows, results in ${RESULTS}.`);
  runner.cleanupBenchPeople(people);
  setup.finishBench({ executed: runs.length, engine: `${env.engineBuild} (${env.modelFile})` });
}

await main();
