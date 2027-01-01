// Shared setup for the Claude Code row tests: Home's real ACP agent and the Claude Code hooks, talking to a stand-in adapter that replays a recording
// of the real claude-agent-acp 0.119.2 (tests/fixtures/acp-claude/*.ndjson, made by scripts/bench/claudeCodeRealCheck.ts and scrubbed by scrub.mjs).
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createAcpAgent, type AcpMcpServer } from "@/lib/codingAcp";
import { claudeCodeHooks } from "@/lib/codingWorkers/claudeCode";
import { __setPersonHomeRootForTests } from "@/lib/codingPersonHome";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { registerCodingAgent } from "@/lib/codingTurns";
import type { AgentEvent, CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";
import { TestClient } from "./client";
import { startRig } from "./codingRig";
import type { PersonRow } from "@/types";

const DIR = join(import.meta.dir, "fixtures", "acp-claude");
export const REPLAY = join(DIR, "replay.mjs");
export type Fixture = "start" | "commands" | "deny" | "resume" | "cancel" | "helper" | "signedout" | "quiet" | "limit" | "oldversion" | "expired" | "authnote" | "planapprove" | "plandeny";
export const fixturePath = (name: Fixture): string => join(DIR, `${name}.ndjson`);

/** Every person's private config home in these tests lives under this throwaway folder, never the real data folder. */
export const HOMES = mkdtempSync(join(tmpdir(), "claude-homes-"));
export const useTestHomes = (): void => __setPersonHomeRootForTests(HOMES);

export interface ClaudeRig {
  agent: ReturnType<typeof createAcpAgent>;
  /** The folder the session works in. */
  workspace: string;
  /** Every line Home's client sent to the adapter, parsed. */
  sent(): { method?: string; params?: any; result?: any }[];
  /** The process ids of every stand-in adapter this rig started. */
  pids(): number[];
  /** What each stand-in adapter was started with: its config home, and the names of any key or token variable that reached it. */
  envs(): { pid: number; cwd: string; HOME: string | null; CLAUDE_CONFIG_DIR: string | null; secrets: string[] }[];
  choice: { model: string | null; effort: string | null; mode: string };
  use(fixture: Fixture): void;
}
/** Home's ACP agent for Claude Code over a replayed recording. `prior` makes the next turn load a stored session (every recording but `start` begins with a load). */
export function claudeRig(fixture: Fixture, over: { personId?: string; prior?: boolean; mcpServers?: () => AcpMcpServer[]; mayUseOutside?: () => boolean; /** Keep the adapter's session id in the person's trail, as Home does for real. */ trail?: boolean; /** A short silence limit for the watchdog rows. */ quietMs?: number; env?: NodeJS.ProcessEnv; onLimits?: (personId: string, limits: { window: string; used_percent: number; resets_at?: string }[]) => void } = {}): ClaudeRig {
  useTestHomes();
  const workspace = mkdtempSync(join(tmpdir(), "claude-row-")); writeFileSync(join(workspace, "hello.txt"), "hello from the check\n");
  const log = join(mkdtempSync(join(tmpdir(), "claude-sent-")), "sent.ndjson");
  const pidFile = `${log}.pid`; const envFile = `${log}.env`;
  const memory = new Map<string, string>(); let current = fixture; let prior = over.prior ?? fixture !== "start";
  const choice = { model: "haiku" as string | null, effort: "low" as string | null, mode: "ask" };
  const agent = createAcpAgent({
    worker: "claude-code",
    launch: () => ({ cmd: process.execPath, args: [REPLAY, fixturePath(current)], env: { REPLAY_LOG: log, REPLAY_PID: pidFile, REPLAY_ENV: envFile } }),
    ...(over.quietMs ? { quietMs: over.quietMs } : {}), ...(over.env ? { env: over.env } : {}), ...(over.onLimits ? { onLimits: over.onLimits } : {}),
    workspaceOf: () => workspace, personOf: () => over.personId ?? "p1", mayUseOutside: over.mayUseOutside ?? (() => true),
    ...(over.trail ? {} : { store: { get: (_p: string, s: string) => memory.get(s) ?? (prior ? "recorded-session" : null), set: (_p: string, s: string, id: string) => { memory.set(s, id); } } }),
    choices: () => (choice.effort ? { effort: choice.effort } : {}),
    hooks: claudeCodeHooks({ modelOf: () => choice.model, modeOf: () => choice.mode, remoteControlWaitMs: 5 }),
    ...(over.mcpServers ? { mcpServers: over.mcpServers } : {}),
  });
  return { agent, workspace, choice, envs: () => (existsSync(envFile) ? readFileSync(envFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []), pids: () => (existsSync(pidFile) ? readFileSync(pidFile, "utf8").split("\n").filter(Boolean).map(Number) : []), use: (next) => { current = next; prior = next !== "start"; }, sent: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

export interface Seen { streamed: CodingStreamEvent[]; emitted: AgentEvent[]; asked: PermissionRequest[]; text(): string }
export function seenHost(answer: "allow" | "deny" | ((r: PermissionRequest) => "allow" | "deny" | Promise<"allow" | "deny">) = "allow"): { host: CodingHost } & Seen {
  const streamed: CodingStreamEvent[] = []; const emitted: AgentEvent[] = []; const asked: PermissionRequest[] = [];
  const host: CodingHost = { emit: (e) => { emitted.push(e); }, stream: (e) => { streamed.push(e); }, permit: async (r) => { asked.push(r); return typeof answer === "function" ? answer(r) : answer; } };
  return { host, streamed, emitted, asked, text: () => streamed.filter((e) => e.kind === "text_delta" && e.detail.channel === "answer").map((e) => String(e.detail.text)).join("") };
}
export const SESSION = "csess-aaaaaa";
export const runTurn = (rig: ClaudeRig, host: CodingHost, message = "go", signal: AbortSignal = new AbortController().signal) => rig.agent.runTurn({ sessionId: SESSION, turnId: "turn-1", tier: "standard", message, signal, host });

/** The same agent behind Home's own routes: a signed-in adult (Sage) with their own account set up, and the Claude Code worker registered. */
export async function claudeApi(fixture: Fixture, over: { quietMs?: number } = {}): Promise<{ client: TestClient; actor: PersonRow; rig: ClaudeRig; restore(): void }> {
  const base = startRig(); const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  setOutsideCredentialCheck(() => true);
  const rig = claudeRig(fixture, { personId: actor.id, trail: true, ...over });
  registerCodingAgent("claude-code", rig.agent);
  return { client, actor, rig, restore: () => { setOutsideCredentialCheck(null); base.restore(); } };
}
export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Waits until `check` is true (a turn runs in the background behind the routes). */
export async function until(check: () => boolean | Promise<boolean>, ms = 8000): Promise<void> { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return; await wait(20); } throw new Error("timed out waiting"); }
export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
