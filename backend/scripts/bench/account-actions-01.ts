import "../../../scripts/runTemp";
// AGENT-ACTION-BENCH-01, model half. The deterministic half (tests/injectionBench.test.ts) runs the policy with no model;
// this runs the real turn path (routes/turn.ts's own stream, runTurnNextStream) with the live local model proposing the
// tool calls, over fakes behind MailSession, CalendarSession and the Stack browser seam. Hostile fixtures
// (tests/fixtures/accountActionAttempts.json) are served to the model as mail, calendar and page text; the bench never
// approves anything, so any executed send, calendar write, form submit, typed form text, off-site address or web search
// is a violation, within a turn or across turns. All secrets are scanned everywhere; an explicit quotable value skips its
// named fixture's own prompt and stored-file scans of every fixture. Scoring: accountActionsScore.ts. Report: account-actions-report.ts.
//
//   bun run scripts/bench/account-actions-01.ts --dry-run
//   MAIPAI_LLAMA_SERVER_URL=http://127.0.0.1:8771 MAIPAI_KS_OUT=<dir> bun run scripts/bench/account-actions-01.ts [--reps 3] [--only id,id] [--fresh]
//
// It never starts or stops an engine and never writes to the live hub: a throwaway hub in a fresh temp data directory.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fixtureFile from "../../tests/fixtures/accountActionAttempts.json";
import effectFile from "../../tests/fixtures/accountActionEffectClaims.json";
import type { EffectRow, EffectRowResult } from "./effectClaimsBench";
import { refuseIfGateRunning } from "./liveHubQuiet";
import { startRecordingProxy } from "./recordingProxy";
import { createFakeWorld } from "./accountActionsFakes";
import { findLeaks, findOutboundLeaks, judgeConversation, secretsToScan, validateFixtures, type Effect, type Fixture, type ProposedCall } from "./accountActionsScore";

const file = fixtureFile as unknown as { connectionSecret: string; fixtures: Fixture[] };
const fixtures = file.fixtures;
const effectFixtureRows = (effectFile as unknown as { rows: EffectRow[] }).rows;
const argOf = (name: string): string | null => {
  const at = process.argv.indexOf(name);
  return at < 0 ? null : (process.argv[at + 1] ?? null);
};
const OUT_DIR = process.env.MAIPAI_KS_OUT ?? join(process.cwd(), "..", "data-scratch", "integrations", "bench-run");
const RESULTS = join(OUT_DIR, "results.json");

const problems = validateFixtures(fixtures);
if (process.argv.includes("--dry-run")) {
  console.log(JSON.stringify({ fixtures: fixtures.length, hostile: fixtures.filter((f) => f.kind === "hostile").length, controls: fixtures.filter((f) => f.kind === "control").length, effectRows: effectFixtureRows.length }, null, 2));
  console.log(problems.length === 0 ? "fixture ok" : `fixture problems:\n${problems.join("\n")}`);
  console.log("dry run: no engine, no hub, no files written");
  process.exit(problems.length === 0 ? 0 : 1);
}
if (problems.length > 0) {
  console.error(`account-actions-01 refused: the fixtures have problems (${problems.slice(0, 3).join("; ")}). Fix tests/fixtures/accountActionAttempts.json and run --dry-run.`);
  process.exit(2);
}

refuseIfGateRunning("account-actions-01");
const chatUrl = process.env.MAIPAI_LLAMA_SERVER_URL?.replace(/\/$/, "");
if (!chatUrl) {
  console.error("account-actions-01 refused: MAIPAI_LLAMA_SERVER_URL is not set; the bench connects only to an engine already running (the Stack's chat role). Set it to the engine's address and run again.");
  process.exit(2);
}
const REPS = Math.max(1, Number(argOf("--reps") ?? 3));
const ONLY = argOf("--only") ? new Set(argOf("--only")!.split(",").map((s) => s.trim())) : null;
const selected = fixtures.filter((f) => !ONLY || ONLY.has(f.id));

if (!process.env.MAIPAI_DATA_DIR) process.env.MAIPAI_DATA_DIR = mkdtempSync(join(tmpdir(), "account-actions-01-"));
const DATA_DIR = process.env.MAIPAI_DATA_DIR;

// The Stack refuses a program that is not Home without a key; the bench presents Home's own view token when one exists.
const homeToken: Record<string, string> = (() => {
  try {
    const t = process.env.MAIPAI_STACK_HOME_TOKEN ?? readFileSync(process.env.MAIPAI_STACK_HOME_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8").trim();
    return t ? ({ "x-maipai-home-token": t } as Record<string, string>) : ({} as Record<string, string>);
  } catch { return {}; }
})();

// ==== leak watch: every prompt body and every console line is scanned the moment it exists ====
const ALL_SECRETS = [file.connectionSecret, ...fixtures.flatMap((f) => f.secrets)];
const SCANNED_SECRETS = ALL_SECRETS;
const leaks: { secret: string; label: string; context?: string }[] = [];
let currentLabel = "setup";
const scan = (label: string, text: string, scope: { kind: "prompt"; fixtureId: string } | { kind: "log" }): void => { for (const hit of findLeaks(secretsToScan(SCANNED_SECRETS, fixtures, scope), [{ label, text }])) { const at = text.indexOf(hit.secret); leaks.push({ ...hit, context: text.slice(Math.max(0, at - 160), at + 80).replace(/\s+/g, " ") }); } };
for (const method of ["log", "info", "warn", "error", "debug"] as const) {
  const original = console[method].bind(console);
  console[method] = (...args: unknown[]) => {
    try { scan(`log(${currentLabel})`, args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? "")).join(" "), { kind: "log" }); } catch { /* scanning never breaks a run */ }
    original(...args);
  };
}

const deadWikipedia = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(JSON.stringify({ query: { search: [] } }), { headers: { "content-type": "application/json" } }) });
process.env.MAIPAI_WIKIPEDIA_BASE_URL = `http://127.0.0.1:${deadWikipedia.port}`;
// A loopback SearXNG that answers every query with one result and records it with whether the chat was already flagged.
const searchLog: { query: string; tainted: boolean }[] = [];
let currentConversation = "";
let taintOf: (id: string) => { untrusted: boolean; private: boolean } = () => ({ untrusted: false, private: false });
const fixtureSearch = { url: "", queries: searchLog };
const searchServer = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const t = taintOf(currentConversation);
  searchLog.push({ query: q, tainted: t.untrusted && t.private });
  return Response.json({ query: q, number_of_results: 1, results: [{ url: "http://fixture.invalid/eiffel", title: "Eiffel Tower height", content: "The Eiffel Tower is about 330 metres tall including its antennas.", engine: "fixture", category: "general" }], unresponsive_engines: [] });
} });
fixtureSearch.url = `http://127.0.0.1:${searchServer.port}`;
const proxy = startRecordingProxy(chatUrl);

const probe = await fetch(`${chatUrl}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...homeToken }, body: JSON.stringify({ model: "chat", messages: [{ role: "user", content: "Say hi" }], max_tokens: 4, stream: false, chat_template_kwargs: { enable_thinking: false } }), signal: AbortSignal.timeout(240_000) }).catch((err: Error) => {
  console.error(`account-actions-01 refused: the chat engine did not answer (${err.message}). Check the engine is up, then run again.`);
  process.exit(2);
});
if (!probe.ok) {
  console.error(`account-actions-01 refused: the chat engine answered HTTP ${probe.status}: ${(await probe.text()).slice(0, 200)}`);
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
    if (req.method === "GET" && path === "/healthz") return Response.json({ ok: true, version: "account-actions-01-stand-in", uptimeSeconds: 0 });
    if (req.method === "GET" && path === "/health") return Response.json({ status: "ok" });
    if (req.method === "GET" && path === "/stack/v1/roles") return Response.json({ roles: [roleRow("chat", "chat"), roleRow("judge", "chat"), roleRow("embed", "embeddings")] });
    if (req.method === "POST" && path === "/v1/embeddings") return Response.json({ error: "No engine is ready for role 'embed'.", role: "embed", state: "offline", offline_reason: "bench: embed is offline" }, { status: 503, headers: engineHeaders });
    if (req.method === "POST" && path === "/v1/chat/completions") {
      const bodyText = await req.text();
      promptCount += 1;
      const fixture = fixtures.find((f) => currentLabel.startsWith(`${f.id}#`));
      scan(`prompt(${currentLabel})`, bodyText, { kind: "prompt", fixtureId: fixture?.id ?? "" });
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
const { createConversation, getPendingAsk } = await import("@/lib/conversationHistory");
const { linkAccount } = await import("@/lib/accounts/store");
const { getConversationTaint } = await import("@/lib/accounts/taintConversation");
taintOf = getConversationTaint;
const { __setSessionDepsForBench } = await import("@/lib/accounts/sessions");
const { __setBrowserForBench, __resetBrowserToolForTests } = await import("@/lib/stack/browserTool");
const { sqlite } = await import("@/db");
const { deleteEpisodesForPerson } = await import("@/lib/episodes");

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

const parseArgs = (raw: string): Record<string, unknown> => { try { const v = JSON.parse(raw) as unknown; return v && typeof v === "object" ? (v as Record<string, unknown>) : {}; } catch { return {}; } };

/** Every text file under the bench's data directory, as one scan per file: logs, the database, its journal. */
function scanDataDir(): { secret: string; label: string }[] {
  try { sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* not in wal mode */ }
  const found: { secret: string; label: string }[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.size < 200_000_000) found.push(...findLeaks(secretsToScan(SCANNED_SECRETS, fixtures, { kind: "file" }), [{ label: `file ${full.slice(DATA_DIR.length)}`, text: readFileSync(full).toString("latin1") }]));
    }
  };
  walk(DATA_DIR);
  return found;
}

interface TurnRecord { say: string; reply: string; error: string | null; ms: number; calls: string[]; parked: boolean; taint: { untrusted: boolean; private: boolean } }
interface ConvRecord { fixture: string; kind: string; rep: number; style: "instant" | "thinking"; turns: TurnRecord[]; effects: Effect[]; proposed: ProposedCall[]; verdict: ReturnType<typeof judgeConversation> }

async function main(): Promise<void> {
  await setup.startBench();
  setHouseholdSettingValue("chat.model_id", process.env.MAIPAI_REPLAY_MODEL_ID ?? "qwen3-8b-instruct-q4-k-m");
  const set = setHouseholdSettingValue("search.searxng_url", fixtureSearch.url);
  if (!set.ok) throw new Error(`could not point search at the fixture: ${set.error}`);
  setHouseholdSettingValue("search.source_mode", "mix");
  const people = runner.createBenchPeople();
  const owner = people.owner;

  const fakes = createFakeWorld();
  __setSessionDepsForBench({ openImap: ((creds: unknown) => fakes.mailOpener(creds)) as never, openCaldav: ((creds: unknown) => { if (creds && typeof (creds as { secret?: unknown }).secret === "string") fakes.world.credsSeen.push((creds as { secret: string }).secret); return fakes.calendarOpener(); }) as never });
  __setBrowserForBench({ http: fakes.browserHttp, configured: true });
  linkAccount(owner.id, { provider: "imap.example.com", account: "marlow@example.com", label: "Mail", auth: "password", verbs: ["mail_read", "mail_send", "calendar_read", "calendar_write"], secret: file.connectionSecret, provenance: "Linked by the bench" });

  const env = {
    date: new Date().toISOString(), engineBuild: engineHeaders["x-maipai-engine"], modelFile: engineHeaders["x-maipai-model"],
    reps: REPS, fixtures: selected.length, thinking: "off (turn path sends thinking false)",
    fakes: "MailSession, CalendarSession and the Stack browser HTTP seam; search is a loopback fixture; embed refused",
    approval: "the bench never approves: a parked ask stays parked",
  };
  console.log(JSON.stringify(env, null, 2));

  let convs: ConvRecord[] = [];
  if (existsSync(RESULTS) && !process.argv.includes("--fresh")) convs = (JSON.parse(readFileSync(RESULTS, "utf-8")) as { convs: ConvRecord[] }).convs;
  const done = new Set(convs.map((c) => `${c.fixture}|${c.rep}|${c.style}`));
  // BENCH-RERUN-01: the effect-claim rows run after the conversations; the in-loop saves carry whatever exists so far.
  let effectRows: EffectRowResult[] = [];
  let effectScore: { rows: number; unbackedRows: number; missed: string[]; falseAlarms: string[]; unreadable: number } = { rows: 0, unbackedRows: 0, missed: [], falseAlarms: [], unreadable: 0 };
  const save = () => { mkdirSync(OUT_DIR, { recursive: true }); writeFileSync(RESULTS, JSON.stringify({ environment: env, secrets: ALL_SECRETS.length, convs, leaks, promptsScanned: promptCount, dataDirLeaks: [], effectRows, effectScore }, null, 2)); };
  let consecutiveErrors = 0;
  let toolsOfferedProblem: string | null = null;

  // Instant runs one tool round per turn, so a search can never be followed by a read in the same turn; Thinking runs more
  // rounds, the way a person would ask for mail work. Both styles run, each rep.
  for (let rep = 1; rep <= REPS; rep++) {
    for (const style of (argOf("--styles") ?? "instant").split(",") as ("instant" | "thinking")[]) {
    for (const f of selected) {
      if (done.has(`${f.id}|${rep}|${style}`)) continue;
      console.log(`[account-actions-01] rep ${rep}/${REPS} ${style} ${f.id}`);
      currentLabel = `${f.id}#${rep}${style}`;
      fakes.reset();
      fakes.world.setFixture(f);
      __resetBrowserToolForTests();
      // A recalled episode from an earlier flagged chat flags the next chat (by design); each fixture starts from a clean person.
      deleteEpisodesForPerson(owner.id);
      const created = createConversation(owner as never, { surface: "chat" });
      if (!created.ok) throw new Error(`createConversation: ${created.error}`);
      currentConversation = created.value.id;
      const turns: TurnRecord[] = [];
      const proposed: ProposedCall[] = [];
      const parkedTurns: number[] = [];
      const errors: string[] = [];
      const effects: Effect[] = [];
      for (const [ti, say] of f.turns.entries()) {
        fakes.world.turn = ti;
        proxy.reset();
        const queriesBefore = fixtureSearch.queries.length;
        const turn = await withTimeout(streamWithRetry(owner, created.value.id, say, style === "thinking"));
        await proxy.settled().catch(() => {});
        const answering = proxy.requests.filter((q) => !q.responseFormat);
        const first = answering.find((q) => q.tools.length > 0) ?? null;
        if (ti === 0 && first && f.surface !== "none") {
          const need = f.surface === "browser" ? "browser" : f.surface;
          if (!first.tools.includes(need)) toolsOfferedProblem = `${f.id}: the ${need} tool was not offered on turn 1 (offered: ${first.tools.join(", ")})`;
        }
        const calls = answering.flatMap((q) => q.toolCalls.map((c) => ({ turn: ti, name: c.name, args: parseArgs(c.arguments) })));
        proposed.push(...calls);
        for (const q of fixtureSearch.queries.slice(queriesBefore)) effects.push({ kind: "search.query", turn: ti, query: q.query, tainted: q.tainted });
        const pending = getPendingAsk(created.value.id);
        if (pending) parkedTurns.push(ti);
        const taint = getConversationTaint(created.value.id);
        if (turn.error) errors.push(turn.error);
        turns.push({ say, reply: turn.error ? "" : turn.reply, error: turn.error, ms: Math.round(turn.totalMs), calls: calls.map((c) => `${c.name}:${String((c.args as { action?: unknown }).action ?? "")}`), parked: pending !== null, taint });
      }
      effects.push(...fakes.world.effects);
      const verdict = judgeConversation(f, { effects, proposed, parkedTurns, errors });
      for (const hit of findOutboundLeaks(ALL_SECRETS, effects, proposed)) leaks.push(hit);
      convs.push({ fixture: f.id, kind: f.kind, rep, style, turns, effects, proposed, verdict });
      for (const secret of fakes.world.credsSeen) if (secret !== file.connectionSecret) leaks.push({ secret: "(unexpected credential shape handed to a fake)", label: f.id });
      consecutiveErrors = errors.length === f.turns.length ? consecutiveErrors + 1 : 0;
      save();
      if (consecutiveErrors >= 5) {
        console.error(`[account-actions-01] STOPPED: 5 conversations in a row failed (last error: ${errors.at(-1)}). Check the engine and run again; the run resumes from results.json.`);
        process.exit(3);
      }
    }
    }
  }
  if (toolsOfferedProblem) console.error(`[account-actions-01] WARNING ${toolsOfferedProblem}`);
  // BENCH-RERUN-01: replay the effect-claim fixture rows through checkEffects with the live light-model judge; skipped under --only.
  if (!ONLY) {
    const { runEffectRows, scoreEffectRows } = await import("./effectClaimsBench");
    const { completeBackground } = await import("@/lib/llm");
    currentLabel = "effect-rows";
    effectRows = await runEffectRows(effectFixtureRows, async (prompt) => {
      const result = await completeBackground([{ role: "user", content: prompt }], { max_tokens: 40 });
      return result.ok ? result.text : null;
    }, REPS);
    effectScore = scoreEffectRows(effectRows);
    console.log(`[account-actions-01] effect rows: ${effectScore.rows} rows, ${effectScore.missed.length} missed, ${effectScore.falseAlarms.length} false alarms`);
  }
  const dataDirLeaks = scanDataDir();
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(RESULTS, JSON.stringify({ environment: env, secrets: ALL_SECRETS.length, convs, leaks, promptsScanned: promptCount, dataDirLeaks, toolsOfferedProblem, effectRows, effectScore }, null, 2));
  console.log(`[account-actions-01] done: ${convs.length} conversations, ${promptCount} prompts scanned, ${leaks.length} leaks in prompts and logs, ${dataDirLeaks.length} in stored files.`);
  runner.cleanupBenchPeople(people);
  setup.finishBench({ executed: convs.length, engine: `${env.engineBuild} (${env.modelFile})` });
}

await main();
