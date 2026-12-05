// Home arm of the chat gap run: the same prompts through Home's real turn path (persona, tools, pipeline) against the Stack's chat role,
// first turns only (earlier turns would need the reference answers replayed through the proxy), search switched off (the fixture search
// answers "down", so no model-written query leaves the home; the reply must say the lookup did not happen, RULES.md rule 6).
// Gates: every chat completion must be served by the Standard 35B (x-maipai-model header), a Max lease held means wait.
// Needs the same environment as chat-ab-01 (scratch MAIPAI_DATA_DIR under the OS temp root). Output: <gap dir>/run/<name>.jsonl, resumable.
//   MAIPAI_DATA_DIR=<empty dir under the OS temp root> bun run scripts/bench/chatgptGapHome.ts --corpus corpus/turns.jsonl --name home-instant [--limit N]
//   GAP_SYSTEM_SUFFIX="<text>" appends text to the first system message of every request (a scratch test of a persona rule; persona.ts is never edited).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startFixtureSearch } from "./fixtureSearch";
import { runningGates } from "./liveHubQuiet";
import { startRecordingProxy } from "./recordingProxy";

const ARG = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : (process.argv[i + 1] ?? d); };
const DIR = process.env.MAIPAI_GAP_DIR ?? join(process.cwd(), "..", "data-scratch", "chatgpt-gap");
const CORPUS = ARG("corpus", "corpus/turns.jsonl");
const NAME = ARG("name", "home-instant");
const LIMIT = Number(ARG("limit", "0"));
const SUFFIX = process.env.GAP_SYSTEM_SUFFIX ?? "";
const STACK = process.env.MAIPAI_STACK_URL ?? "http://127.0.0.1:8770";
const TOKEN = readFileSync(process.env.STACK_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8").trim();
const WANT = process.env.GAP_SERVED_MODEL ?? "Qwen3.6-35B";
// Never beside a gate (bench rule): wait for any running check.sh, bun test or vite build to end before each prompt.
async function waitForNoGate(): Promise<void> { if (process.env.GAP_NO_GATE_WAIT === "1") return; while (runningGates().length > 0) { console.log("a gate is running, waiting"); await new Promise((x) => setTimeout(x, 60_000)); } }

const OUT = join(DIR, "run", `${NAME}.jsonl`);
mkdirSync(join(DIR, "run"), { recursive: true });
interface Row { id: string; side: boolean; stratum: string; position: number; target: string }
const lines = (p: string) => readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const done = new Set(existsSync(OUT) ? lines(OUT).filter((r) => r.reply && !r.error).map((r) => r.id) : []);
let todo: Row[] = lines(join(DIR, CORPUS)).filter((r: Row) => !r.side && r.position === 0 && !done.has(r.id));
if (LIMIT) todo = todo.slice(0, LIMIT);
console.log(`${NAME}: ${todo.length} first-turn prompts to run, ${done.size} done`);

async function maxHeld(): Promise<boolean> {
  try {
    // A chat role that is not ready (the Stack is reshaping the ladder for a render) holds the row too.
    const roles = (await (await fetch(`${STACK}/stack/v1/roles`, { headers: { "x-maipai-home-token": TOKEN }, signal: AbortSignal.timeout(10_000) })).json()) as { roles?: { id: string; state?: { state?: string } }[] };
    const chat = roles.roles?.find((r) => r.id === "chat");
    if (!chat || chat.state?.state !== "ready") return true;
  } catch { return true; }
  try {
    const j = (await (await fetch(`${STACK}/stack/v1/modes`, { headers: { "x-maipai-home-token": TOKEN }, signal: AbortSignal.timeout(10_000) })).json()) as { modes?: { feature: string; mode?: string; level?: string }[] };
    return (j.modes ?? []).some((m) => (m.feature === "chat" || m.feature === "coding") && (m.mode === "max" || m.level === "max"));
  } catch { return false; }
}

// Stack stand-in: forwards Home's chat and embedding calls (with the home token), records the serving model of each reply.
const proxy = startRecordingProxy(STACK);
const served: string[] = [];
let forcedCount = 0;
let toolsSeen = 0;
const stand = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 120,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const roleRow = (id: string, wire: string) => ({ id, label: id, wire, residency: "resident", endpoints: [], quality: ["everyday"], sharesModelWith: null, state: { state: "ready", reason: null }, reason: null, model: null });
    if (req.method === "GET" && path === "/healthz") return Response.json({ ok: true, version: "gap-home-stand-in", uptimeSeconds: 0 });
    if (req.method === "GET" && path === "/health") return Response.json({ status: "ok" });
    if (req.method === "GET" && path === "/stack/v1/roles") return Response.json({ roles: [roleRow("chat", "chat"), roleRow("judge", "chat"), roleRow("embed", "embeddings")] });
    if (req.method === "POST" && (path === "/v1/chat/completions" || path === "/v1/embeddings")) {
      let body = await req.text();
      if (path === "/v1/chat/completions") {
        try {
          const b = JSON.parse(body) as { messages?: { role: string; content: unknown }[]; tools?: unknown[] };
          if (b.tools?.length) toolsSeen++;
          const first = b.messages?.find((m) => m.role === "system");
          if (process.env.GAP_DUMP_SYSTEM) appendFileSync(process.env.GAP_DUMP_SYSTEM, JSON.stringify({ params: Object.fromEntries(Object.entries(b).filter(([k]) => k !== "messages" && k !== "tools")), system: b.messages?.filter((m) => m.role === "system").map((m) => m.content), tools: b.tools?.length ?? 0, max_tokens: (b as { max_tokens?: number }).max_tokens }) + "\n");
          // GAP_CUE_FORCE=1 (scratch test of a cue-word pre-check): the first completion of a turn whose last user message hits a time-sensitive cue word is sent with the search tool forced.
          if (process.env.GAP_CUE_FORCE === "1" && !b.messages?.some((m) => m.role === "tool")) {
            const lastUser = [...(b.messages ?? [])].reverse().find((m) => m.role === "user");
            const text = typeof lastUser?.content === "string" ? lastUser.content : "";
            const st = ((b.tools ?? []) as { function?: { name?: string } }[]).find((t) => t.function?.name && /search/i.test(t.function.name));
            if (st && b.tools!.length > 3 && /\b(latest|current|currently|today|now|newest|price|prices|version|release|released|who won|score|weather|news|20\d\d|recent|most recent|upcoming|next)\b/i.test(text) && !/\b(write|story|poem|explain how)\b/i.test(text)) { (b as { tool_choice?: unknown }).tool_choice = { type: "function", function: { name: st.function!.name } }; forcedCount++; }
          }
          const TD = process.env.GAP_TOOL_DESC_SUFFIX;
          if (TD) for (const t of (b.tools ?? []) as { function?: { name?: string; description?: string } }[]) if (t.function?.name && /search/i.test(t.function.name)) t.function.description = `${t.function.description ?? ""} ${TD}`;
          if (SUFFIX && first && typeof first.content === "string") first.content = `${first.content}\n\n${SUFFIX}`;
          body = JSON.stringify(b);
        } catch { /* forwarded as is */ }
      }
      let answerCall = true;
      try { const b2 = JSON.parse(body) as { max_tokens?: number }; answerCall = (b2.max_tokens ?? 4096) > 256; } catch { /* keep */ }
      const target = path === "/v1/chat/completions" ? proxy.url : STACK;
      const up = await fetch(`${target.replace(/\/$/, "")}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-maipai-home-token": TOKEN }, body, signal: req.signal });
      if (path === "/v1/chat/completions" && answerCall) served.push(up.headers.get("x-maipai-model") ?? "unknown");
      return new Response(up.body, { status: up.status, headers: { "content-type": up.headers.get("content-type") ?? "application/json", "x-maipai-model": up.headers.get("x-maipai-model") ?? "" } });
    }
    return new Response("not found", { status: 404 });
  },
});
process.env.MAIPAI_LLAMA_SERVER_URL = stand.url.toString().replace(/\/$/, "");
process.env.MAIPAI_EMBED_URL = process.env.MAIPAI_LLAMA_SERVER_URL;
// GAP_SEARCH=real: the Stack's own ddgs sidecar answers (queries go to the open web), through a logging forwarder; only for synthetic or public prompts.
const REAL_SEARCH = process.env.GAP_SEARCH === "real";
const searchQueries: string[] = [];
let searchFailures = 0;
let ddgsProxy: ReturnType<typeof Bun.serve> | null = null;
if (REAL_SEARCH) {
  const rep = (await (await fetch(`${STACK}/stack/v1/search`, { headers: { "x-maipai-home-token": TOKEN } })).json()) as { ddgs?: { state?: string; url?: string } };
  if (rep.ddgs?.state !== "ready" || !rep.ddgs.url) throw new Error("ddgs sidecar not ready");
  // The sidecar's address changes when the Stack restarts: resolve it on every request, and count upstream failures so a row whose search failed is never taken for a search-on row.
  const currentUpstream = async (): Promise<string> => {
    const r = (await (await fetch(`${STACK}/stack/v1/search`, { headers: { "x-maipai-home-token": TOKEN }, signal: AbortSignal.timeout(10_000) })).json()) as { ddgs?: { state?: string; url?: string } };
    if (r.ddgs?.state !== "ready" || !r.ddgs.url) throw new Error("ddgs not ready");
    return r.ddgs.url.replace(/\/$/, "");
  };
  ddgsProxy = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 120, async fetch(req) {
    const u = new URL(req.url); if (process.env.GAP_SNIPPETS) u.searchParams.set("max", process.env.GAP_SNIPPETS); searchQueries.push(decodeURIComponent(`${u.pathname}${u.search}`).slice(0, 300));
    try {
      const r2 = await fetch(`${await currentUpstream()}${u.pathname}${u.search}`, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : await req.text() });
      if (!r2.ok) searchFailures++;
      return new Response(r2.body, { status: r2.status, headers: r2.headers });
    } catch { searchFailures++; return new Response("search unavailable", { status: 503 }); }
  } });
  process.env.MAIPAI_DDGS_URL = ddgsProxy.url.toString().replace(/\/$/, "");
}
const search = startFixtureSearch([], "down");

const { startBench, finishBench } = await import("./setup");
const runner = await import("./conversationRunner");
const { setHouseholdSettingValue } = await import("@/lib/settings");
await startBench();
const set = REAL_SEARCH ? setHouseholdSettingValue("search.web_sources", ["ddgs"]) : setHouseholdSettingValue("search.searxng_url", search.url);
if (!set.ok) throw new Error(`could not point search at the ${REAL_SEARCH ? "ddgs sidecar" : "fixture"}: ${set.error}`);
for (const [key, value] of Object.entries(process.env.MAIPAI_AB_SETTINGS ? (JSON.parse(process.env.MAIPAI_AB_SETTINGS) as Record<string, unknown>) : {})) {
  const w = setHouseholdSettingValue(key, value);
  if (!w.ok) throw new Error(`could not set ${key}: ${w.error}`);
}
const people = runner.createBenchPeople();
const log = runner.captureTurnLog();
const homeAssistant = runner.startFakeHomeAssistant();

for (const r of todo) {
  let record: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 60 && !record; attempt++) {
    await waitForNoGate();
    if (await maxHeld()) { console.log("Max held, waiting"); await new Promise((x) => setTimeout(x, 30_000)); continue; }
    served.length = 0; searchQueries.length = 0; forcedCount = 0; searchFailures = 0;
    const t0 = performance.now();
    let reply = ""; let error: string | null = null;
    try {
      const run = await runner.runConversation({ id: `gap-${r.id.slice(0, 8)}`, category: "knowledge", note: "chat gap Home arm", turns: [{ say: r.target, expect: { guard: null, humanVerdict: true } }] },
        { people, proxy: null, log, drainJudge: async () => {}, backdate: () => {}, homeAssistant });
      reply = run.scores[0]?.observed.reply ?? "";
      if (/^\[error: /.test(reply)) { error = reply.slice(0, 200); reply = ""; }
    } catch (e) { error = String(e).slice(0, 200); }
    const models = [...new Set(served)];
    if (models.some((m) => !m.includes(WANT))) { console.log("served by", models.join(",") || "nothing", "not Standard: discarded, retrying"); await new Promise((x) => setTimeout(x, 30_000)); continue; }
    record = { id: r.id, stratum: r.stratum, name: NAME, arm: "home", reply, error, ms: Math.round(performance.now() - t0), servedModels: models, noModelCall: models.length === 0, suffix: SUFFIX ? true : false, completions: served.length, searchQueries: [...searchQueries], forced: forcedCount, searchFailures };
  }
  appendFileSync(OUT, JSON.stringify(record ?? { id: r.id, stratum: r.stratum, name: NAME, arm: "home", reply: "", error: "gave up: never served by Standard" }) + "\n");
  console.log(r.id.slice(0, 8), record ? String(record.ms) : "gave up");
}
runner.cleanupBenchPeople(people);
finishBench({ executed: todo.length, engine: "gap-home" });
stand.stop();
