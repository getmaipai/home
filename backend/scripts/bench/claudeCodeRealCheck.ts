// Bench lane, never the gate: runs the Claude Code capability rows against the REAL `claude` program through the pinned claude-agent-acp adapter,
// using Home's own ACP agent (lib/codingAcp.ts) and the Claude Code hooks (lib/codingWorkers/claudeCode.ts).
// The program runs in ONE person's own config home under the data folder, never the computer's own login (see --person below).
// It spends the signed-in person's plan: every prompt is one line, in a throwaway folder, on the smallest model. It prints how many tokens it used.
//
//   cd backend && MAIPAI_DATA_DIR=$(mktemp -d) MAIPAI_ACP_DIR=<folder with node_modules/.bin/claude-agent-acp> bun scripts/bench/claudeCodeRealCheck.ts [rows] [--record <dir>] [--out <file>]
//   rows: a comma list of turn names (start,deny,resume,cancel,helper,signedout,network,missing); default all.
// It never reads, copies or prints a login. If the program reports signed out, it says so and stops.
import { mkdtempSync, writeFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { acpLaunchFor, acpInstalled, createAcpAgent, type AcpMcpServer } from "@/lib/codingAcp";
import { acpChoicesOf, contextMeterOf } from "@/lib/codingOutside";
import { claudeCodeHooks } from "@/lib/codingWorkers/claudeCode";
import { CodingTurnError } from "@/lib/codingTurns";
import type { AgentEvent, CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";

const argv = process.argv.slice(2);
const flag = (name: string): string | null => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? null : null; };
const want = new Set((argv[0] && !argv[0].startsWith("--") ? argv[0] : "start,deny,resume,cancel,helper,signedout,network,missing").split(","));
const recordDir = flag("--record"); const outFile = flag("--out");
if (recordDir) mkdirSync(recordDir, { recursive: true });
if (!acpInstalled("claude-code")) { console.error("The claude-agent-acp adapter is not installed where MAIPAI_ACP_DIR points. Install the pinned version there, then run this again."); process.exit(2); }

const RECORD = join(import.meta.dir, "..", "..", "tests", "fixtures", "acp-claude", "record.mjs");
const MCP_ECHO = flag("--mcp");
const cwd = mkdtempSync(join(tmpdir(), "claude-real-")); writeFileSync(join(cwd, "hello.txt"), "hello from the check\n");
// The person whose own config home the program runs in (<data folder>/coding-accounts/<person>/claude). With a fresh data folder nobody is signed in there,
// so every model turn reads "not signed in": that is the real proof that the computer's own login is never used. For the model rows, point
// MAIPAI_DATA_DIR at the dev workbench's data folder and pass --person <id> of a person who signed in there with the program in a terminal.
const SESSION = "csess-real-check"; const PERSON = flag("--person") ?? "person-real-check";
const state = { model: "haiku" as string | null, effort: "low" as string | null, mode: "ask" };
const memory = new Map<string, string>();
const rows: Record<string, string> = {}; const notes: Record<string, unknown> = {}; const spent = { input: 0, output: 0, cached: 0, turns: 0 };
let turnNo = 0; let recordFile: string | null = null;

function agentFor(opts: { env?: NodeJS.ProcessEnv; launch?: () => { cmd: string; args: string[] }; name: string }) {
  const real = acpLaunchFor("claude-code");
  recordFile = recordDir ? join(recordDir, `${opts.name}.ndjson`) : join(cwd, `..`, `claude-real-${process.pid}-${opts.name}.ndjson`);
  const file = recordFile;
  return createAcpAgent({
    worker: "claude-code",
    launch: opts.launch ?? (() => ({ cmd: process.execPath, args: [RECORD, file, real.cmd] })),
    workspaceOf: () => cwd, personOf: () => PERSON, mayUseOutside: () => true,
    store: { get: (_p, s) => memory.get(s) ?? null, set: (_p, s, id) => { memory.set(s, id); } },
    ...(opts.env ? { env: opts.env } : {}),
    choices: () => ({ ...(state.effort ? { effort: state.effort } : {}) }),
    hooks: claudeCodeHooks({ modelOf: () => state.model, modeOf: () => state.mode }),
    ...(MCP_ECHO ? { mcpServers: (): AcpMcpServer[] => [{ name: "home", command: process.execPath, args: [MCP_ECHO], env: [] }] } : {}),
  });
}

interface Seen { events: CodingStreamEvent[]; emitted: AgentEvent[]; asks: PermissionRequest[]; text: string; error: string | null; ms: number; pids: number[] }
async function turn(name: string, message: string, opts: { answer?: (r: PermissionRequest, n: number) => "allow" | "deny"; abortAfterMs?: number; abortOnAsk?: boolean; env?: NodeJS.ProcessEnv; launch?: () => { cmd: string; args: string[] } } = {}): Promise<Seen> {
  const seen: Seen = { events: [], emitted: [], asks: [], text: "", error: null, ms: 0, pids: [] };
  const control = new AbortController();
  const host: CodingHost = {
    emit: (e) => { seen.emitted.push(e); },
    stream: (e) => { seen.events.push(e); if (e.kind === "text_delta" && e.detail.channel === "answer") seen.text += String(e.detail.text); },
    permit: async (r) => { seen.asks.push(r); const a = opts.answer ? opts.answer(r, seen.asks.length) : "allow"; if (opts.abortOnAsk) setTimeout(() => control.abort(), 4000); return a; },
  };
  const agent = agentFor({ name, ...(opts.env ? { env: opts.env } : {}), ...(opts.launch ? { launch: opts.launch } : {}) });
  const started = Date.now();
  const timer = opts.abortAfterMs ? setTimeout(() => control.abort(), opts.abortAfterMs) : null;
  const watch = setInterval(() => { for (const pid of descendants()) if (!seen.pids.includes(pid)) seen.pids.push(pid); }, 500);
  try {
    await agent.runTurn({ sessionId: SESSION, turnId: `turn-${++turnNo}`, tier: "standard" as never, message, signal: control.signal, host });
  } catch (error) { seen.error = error instanceof CodingTurnError ? error.reason : `other:${error instanceof Error ? error.message.slice(0, 80) : "unknown"}`; }
  if (timer) clearTimeout(timer); clearInterval(watch);
  seen.ms = Date.now() - started;
  for (const e of seen.events) if (e.kind === "usage") { spent.input += Number(e.detail.input_tokens ?? 0); spent.output += Number(e.detail.output_tokens ?? 0); spent.cached += Number(e.detail.cached_tokens ?? 0); spent.turns += 1; }
  return seen;
}
/** Every process under the recorder of the current turn (the adapter and the `claude` program it starts). */
function descendants(): number[] {
  if (!recordFile || !existsSync(`${recordFile}.pid`)) return [];
  const roots = readFileSync(`${recordFile}.pid`, "utf8").split("\n").filter(Boolean).map(Number);
  const table = execFileSync("ps", ["-axo", "pid=,ppid="]).toString().split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((p) => p.length === 2);
  const found = new Set<number>(roots); let grew = true;
  while (grew) { grew = false; for (const [pid, ppid] of table) if (found.has(ppid!) && !found.has(pid!)) { found.add(pid!); grew = true; } }
  return [...found];
}
const alive = (pids: number[]): number[] => pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
const kinds = (s: Seen): string[] => [...new Set(s.events.map((e) => e.kind))];
const pass = (row: string, ok: boolean, why: string): void => { rows[row] = rows[row] === "fail" ? "fail" : ok ? "pass" : "fail"; console.log(`${ok ? "PASS" : "FAIL"} ${row}: ${why}`); };
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

if (want.has("start")) {
  const s = await turn("start", "Run the shell command `cat hello.txt` with the Bash tool, then write a file named out.txt containing the word done, then reply in five words or fewer.", { answer: () => "allow" });
  if (s.error === "outside_login") { console.error("BLOCKED: the claude program on this computer reports it is signed out. The owner signs in with `claude auth login`; this check never does."); process.exit(3); }
  const choices = acpChoicesOf(SESSION); const meter = contextMeterOf(SESSION);
  const usage = s.events.find((e) => e.kind === "usage")?.detail as any;
  notes.start = { error: s.error, kinds: kinds(s), asks: s.asks, text: s.text.slice(0, 200), usage, choices, meter, emitted: s.emitted, tools: s.events.filter((e) => e.kind === "tool_start").map((e) => ({ name: e.detail.name, title: e.detail.title })), ms: s.ms };
  pass("row01", !s.error && existsSync(join(cwd, "out.txt")) && !!choices?.models.some((m) => m.id === "haiku"), `session ran in the chosen folder ${existsSync(join(cwd, "out.txt")) ? "(out.txt written there)" : "(out.txt missing)"} with model haiku and effort low set at start`);
  pass("row02", s.text.length > 0 && kinds(s).includes("tool_start") && kinds(s).includes("tool_end") && s.emitted.some((e) => e.kind === "file_write"), `text, tool calls and a file change streamed (${kinds(s).join(", ")}; file_write ${s.emitted.filter((e) => e.kind === "file_write").length})`);
  pass("row03", s.asks.length >= 1, `permission asks arrived in default mode: ${s.asks.map((a) => a.effect).join(", ") || "none"}`);
  pass("row06", !!usage && usage.input_tokens + usage.output_tokens > 0 && Array.isArray(usage.limits) && usage.limits.some((l: any) => l.window === "seven_day" && typeof l.resets_at === "string") && !usage.limits.some((l: any) => l.window === "five_hour") && usage.cost_usd === undefined, `turn tokens in ${usage?.input_tokens} out ${usage?.output_tokens}; limits ${JSON.stringify(usage?.limits)}; no cost field`);
  pass("row07", !!choices && choices.models.length > 3 && (choices.efforts[0]?.values.length ?? 0) > 2, `adapter offered ${choices?.models.length} models and efforts ${choices?.efforts[0]?.values.join("/")}`);
  pass("row08", !!meter && meter.size > 0 && meter.used > 0, `context meter ${meter?.used} of ${meter?.size}`);
  if (MCP_ECHO) { /* asked in the deny turn below */ }
}
if (want.has("deny")) {
  const s = await turn("deny", MCP_ECHO ? "First call the home_ping tool from the home MCP server and tell me its result. Then write a file named deny.txt containing no. Reply in five words or fewer." : "Write a file named deny.txt containing no. Reply in five words or fewer.", { answer: (r) => (r.effect === "file_write" ? "deny" : "allow") });
  notes.deny = { error: s.error, asks: s.asks, text: s.text.slice(0, 200), tools: s.events.filter((e) => e.kind === "tool_start").map((e) => ({ name: e.detail.name, title: e.detail.title })), ends: s.events.filter((e) => e.kind === "tool_end").map((e) => e.detail.status) };
  pass("row03", s.asks.some((a) => a.effect === "file_write") && !existsSync(join(cwd, "deny.txt")), `deny honored: deny.txt ${existsSync(join(cwd, "deny.txt")) ? "was written (wrong)" : "not written"}`);
  if (MCP_ECHO) pass("row09", /PONG/i.test(s.text) || s.events.some((e) => e.kind === "tool_end" && /PONG/.test(String(e.detail.output ?? ""))), "the passed-through Home tool was called and answered");
}
if (want.has("resume")) {
  state.model = "sonnet"; state.effort = "medium";
  const s = await turn("resume", "What single word did you write into out.txt earlier? Reply with that word only.");
  const choices = acpChoicesOf(SESSION);
  notes.resume = { error: s.error, text: s.text.slice(0, 100), ms: s.ms };
  pass("row05", !s.error && /done/i.test(s.text), `a fresh adapter process loaded the stored session and kept the conversation (answer: ${s.text.trim().slice(0, 30)})`);
  const raw = recordFile && existsSync(recordFile) ? readFileSync(recordFile, "utf8") : "";
  pass("row07", /"_claude\/model":"claude-sonnet/.test(raw) && /"configId":"effort","value":"medium"/.test(raw), `model changed to sonnet and effort to medium mid-session (the adapter's usage lines name ${(raw.match(/"_claude\/model":"([^"]+)"/) ?? [])[1] ?? "no model"}); offered list still ${choices?.models.length}`);
  state.model = "haiku"; state.effort = "low";
}
if (want.has("cancel")) {
  const s = await turn("cancel", "Run the shell command `sleep 120` with the Bash tool and then reply done.", { answer: () => "allow", abortOnAsk: true, abortAfterMs: 60_000 });
  await pause(6000);
  const left = alive(s.pids);
  notes.cancel = { error: s.error, ms: s.ms, pidsSeen: s.pids.length, alive: left.length };
  pass("row04", !s.error && s.ms < 60_000 && s.pids.length >= 2 && left.length === 0, `cancel ended the turn in ${Math.round(s.ms / 1000)} s; ${s.pids.length} processes seen during the turn, ${left.length} alive after`);
}
if (want.has("helper")) {
  const s = await turn("helper", "Use the Agent tool to launch one sub-agent that reads hello.txt and reports its content, then tell me what it said in five words or fewer.", { answer: () => "allow" });
  const starts = s.events.filter((e) => e.kind === "helper_start"); const ends = s.events.filter((e) => e.kind === "helper_end");
  const nested = s.events.filter((e) => e.kind === "tool_start" && e.detail.helper_id);
  notes.helper = { error: s.error, starts: starts.map((e) => e.detail), ends: ends.map((e) => ({ ...e.detail, summary: String(e.detail.summary ?? "").slice(0, 120) })), nested: nested.map((e) => e.detail.name), text: s.text.slice(0, 120) };
  pass("row09", starts.length >= 1 && ends.length >= 1 && nested.length >= 1, `native helper: ${starts.length} start, ${ends.length} end, ${nested.length} of its own tool calls nested under it`);
}
if (want.has("signedout")) {
  // A different, empty config folder: the program finds no login there. Nothing is read from or written to the real one.
  const empty = mkdtempSync(join(tmpdir(), "claude-empty-config-"));
  memory.delete(SESSION);
  const s = await turn("signedout", "Reply with the single word ok.", { env: { ...process.env, CLAUDE_CONFIG_DIR: empty } });
  notes.signedout = { error: s.error, text: s.text.slice(0, 80) };
  pass("row10", s.error === "outside_login", `not signed in reads as ${s.error ?? "no failure (the program still found a login)"}`);
}
if (want.has("network")) {
  memory.delete(SESSION);
  const s = await turn("network", "Reply with the single word ok.", { env: { ...process.env, HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "" }, abortAfterMs: 150_000 });
  notes.network = { error: s.error, ms: s.ms, text: s.text.slice(0, 80) };
  pass("row10", s.error === "outside_network", `network down reads as ${s.error ?? "no failure"}`);
}
if (want.has("missing")) {
  memory.delete(SESSION);
  const s = await turn("missing", "Reply with the single word ok.", { launch: () => ({ cmd: join(cwd, "no-such-adapter"), args: [] }) });
  notes.missing = { error: s.error };
  pass("row10", s.error === "outside_version", `program missing reads as ${s.error ?? "no failure"}`);
}
const report = { when: new Date().toISOString(), adapter: "claude-agent-acp 0.119.2", ...rows, spent, notes };
console.log(JSON.stringify({ rows, spent }, null, 1));
if (outFile) writeFileSync(outFile, JSON.stringify(report, null, 1));
process.exit(Object.values(rows).every((v) => v === "pass") ? 0 : 1);
