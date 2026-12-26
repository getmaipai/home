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
  const host: CodingHost = { emit: (e) => { emitted.push(e); }, stream: (e) => { streamed.push(e); }, permit: async (r) => { asked.push(r); return over.answer ?? "allow"; } };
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
