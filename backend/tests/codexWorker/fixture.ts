// Reads a recorded codex-acp conversation (tests/fixtures/codex-acp/*.ndjson, made from the real adapter by scripts/bench/codexRealCheck.mjs).
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const FIXTURES = join(import.meta.dir, "..", "fixtures", "codex-acp");
export type Recorded = { proc: number; dir: "in" | "out"; msg: Record<string, any> };
export const recorded = (name: string): Recorded[] => readFileSync(join(FIXTURES, `${name}.ndjson`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
/** The adapter's answer to the nth request with this method. */
export function answerTo(log: Recorded[], method: string, nth = 0): any {
  const asked = log.filter((e) => e.dir === "out" && e.msg.method === method && e.msg.id !== undefined)[nth];
  if (!asked) throw new Error(`the fixture has no ${method} #${nth}`);
  const hit = log.find((e) => e.dir === "in" && e.proc === asked.proc && e.msg.id === asked.msg.id && !e.msg.method);
  if (!hit) throw new Error(`the fixture has no answer to ${method} #${nth}`);
  return hit.msg.result ?? hit.msg.error;
}
export const updatesOf = (log: Recorded[]): Record<string, any>[] => log.filter((e) => e.dir === "in" && e.msg.method === "session/update").map((e) => e.msg.params.update);
/** How to start the replay stand-in for a fixture, as an ACP launch. */
export const replayLaunch = (name: string, proc = 0): { cmd: string; args: string[] } => ({ cmd: process.execPath, args: [join(FIXTURES, "replay.mjs"), join(FIXTURES, `${name}.ndjson`), "--proc", String(proc)] });

import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { createAcpAgent, type AcpAgentDeps } from "@/lib/codingAcp";
import { createCodexHooks, type CodexHookDeps } from "@/lib/codingAcpCodex";
import type { CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";

/** One Codex turn through Home's ACP agent against a replayed recording. `sent` is every line Home sent to the adapter; `pid` the stand-in's process. */
export function codexRig(name: string, over: Partial<AcpAgentDeps> & { proc?: number; hooks?: CodexHookDeps; answer?: "allow" | "deny" } = {}) {
  const logFile = join(mkdtempSync(join(tmpdir(), "codex-rig-")), "sent.ndjson");
  const streamed: CodingStreamEvent[] = []; const asked: PermissionRequest[] = []; const emitted: unknown[] = [];
  const host: CodingHost = { emit: (e) => { emitted.push(e); }, stream: (e) => { streamed.push(e); }, permit: async (r) => { asked.push(r); await new Promise((res) => setTimeout(res, 15)); /* a held card: the brake did not answer at once */ return over.answer ?? "allow"; } };
  const { proc = 0, hooks, answer: _a, ...deps } = over;
  const agent = createAcpAgent({ worker: "codex", launch: () => ({ ...replayLaunch(name, proc), env: { REPLAY_LOG: logFile, REPLAY_OK: "session/set_config_option" } }), workspaceOf: () => mkdtempSync(join(tmpdir(), "codex-ws-")), personOf: () => "p1", mayUseOutside: () => true, store: { get: () => null, set: () => undefined }, hooks: createCodexHooks({ modeOf: () => "ask", ...hooks }), ...deps });
  const lines = (): any[] => (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    agent, host, streamed, asked, emitted,
    sent: () => lines().filter((l) => l.pid === undefined), pid: () => lines().find((l) => l.pid !== undefined)?.pid as number | undefined,
    /** What the stand-in adapter process was started with: its Codex home, HOME and the names of its environment variables. */
    startedWith: () => lines().find((l) => l.pid !== undefined) as { codex_home: string | null; home: string | null; env_keys: string[] } | undefined,
    turn: (message: string, signal: AbortSignal = new AbortController().signal, sessionId = "csess-codex1") => agent.runTurn({ sessionId, turnId: "turn-1", tier: "standard", message, signal, host }),
  };
}
export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
export const configSent = (sent: any[]): Record<string, string[]> => { const out: Record<string, string[]> = {}; for (const m of sent) if (m.method === "session/set_config_option") (out[m.params.configId] ??= []).push(m.params.value); return out; };

import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { codingQueueProvider, __resetCodingTurnsForTests, registerCodingAgent, setCodingRuntime } from "@/lib/codingTurns";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";
import { fakeSandbox } from "../codingFakes";

/** Home's own session routes and turn engine with Codex served by replayed recordings. `launchOf(n)` names the recording for the nth adapter start (from 0).
 *  Call `open()` in beforeAll and `close()` in afterAll. */
export function codexRoutes(launchOf: (start: number) => { name: string; proc?: number; env?: Record<string, string> }, over: Partial<AcpAgentDeps> = {}) {
  const app = new OpenAPIHono(); app.route("/api/code/sessions", codingSessionsRoutes);
  const logFile = join(mkdtempSync(join(tmpdir(), "codex-routes-")), "sent.ndjson");
  let restore: () => void = () => undefined; let token = ""; let starts = 0;
  const api = (path: string, init: RequestInit = {}) => app.request(`http://localhost${path}`, { ...init, headers: { cookie: `session=${token}`, "content-type": "application/json" } });
  const json = async (path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> => { const res = await api(path, init); return { status: res.status, body: await res.json().catch(() => null) }; };
  const post = (path: string, body?: unknown) => json(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const view = (id: string): Promise<any> => json(`/api/code/sessions/${id}`).then((r) => r.body);
  const settled = (v: any): boolean => ["idle", "failed", "done"].includes(v.session.state) && !v.waiting;
  return {
    json, post, view, settled,
    open(): void {
      resetDb(); restore = isolateQueueProvidersForTests();
      setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
      setOutsideCredentialCheck(() => true);
      const id = newPersonId(); const at = new Date().toISOString();
      db.insert(people).values({ id, displayName: "Willow", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
      token = `token-${id}`;
      db.insert(sessions).values({ id: `auth-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: at } as never).run();
      __resetCodingTurnsForTests(); registerQueueProvider(codingQueueProvider);
      setCodingRuntime({ agent: { runTurn: async () => ({}) }, sandbox: fakeSandbox().sandbox });
      const folder = mkdtempSync(join(tmpdir(), "codex-routes-ws-"));
      registerCodingAgent("codex", createAcpAgent({
        worker: "codex", workspaceOf: () => folder, mayUseOutside: () => true, hooks: createCodexHooks(),
        launch: () => { const l = launchOf(starts++); return { ...replayLaunch(l.name, l.proc ?? 0), env: { REPLAY_LOG: logFile, REPLAY_OK: "session/set_config_option,session/load", ...l.env } }; },
        personOf: (sessionId) => db.select({ personId: codingSessions.personId }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.personId ?? null, ...over,
      }));
    },
    close(): void { setOutsideCredentialCheck(null); restore(); __resetCodingTurnsForTests(); },
    /** A new Codex session of the test person. */
    async start(title = "Codex"): Promise<string> { const made = await post("/api/code/sessions", { title, repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, environment_id: "cenv-abcdef12", worker: "codex" }); if (made.status !== 201) throw new Error(`create answered ${made.status}: ${JSON.stringify(made.body)}`); return made.body.id; },
    send: (id: string, text: string) => post(`/api/code/sessions/${id}/messages`, { text }),
    async until(id: string, done: (v: any) => boolean, ms = 20_000): Promise<any> { const end = Date.now() + ms; for (;;) { const v = await view(id); if (done(v)) return v; if (Date.now() > end) throw new Error(`timed out in state ${v.session.state}`); await new Promise((r) => setTimeout(r, 100)); } },
    trail: (id: string): Promise<any[]> => json(`/api/code/sessions/${id}/events`).then((r) => r.body),
    /** Every line Home sent to the adapters, in order. */
    sent: (): any[] => (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.pid === undefined) : []),
    pids: (): number[] => (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.pid !== undefined).map((l) => l.pid) : []),
    starts: (): number => starts,
  };
}
