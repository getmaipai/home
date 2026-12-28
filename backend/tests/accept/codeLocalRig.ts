// Shared setup for the local coder acceptance tests: the real Pi driver (createPiAgent) over a scripted sandbox, driven through the HTTP routes.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createPiAgent } from "@/lib/codingPi";
import { __resetCodingTurnsForTests, codingQueueProvider, setCodingRuntime } from "@/lib/codingTurns";
import { __resetBridgeForTests } from "@/lib/codingBridge";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { isVersionCheck, versionReply } from "../codingRig";

export const line = (v: unknown) => JSON.stringify(v) + "\n";
export const blockedCommand = (command: string) => line({ type: "tool_execution_end", toolName: "bash", args: { command }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command })}` }] } });
export const ranCommand = (command: string) => line({ type: "tool_execution_end", toolName: "bash", args: { command }, result: { content: [{ type: "text", text: "ok" }], details: { exitCode: 0 } } });
export const said = (text: string) => line({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
export const usageLine = (input: number, output: number) => line({ type: "message_end", message: { role: "assistant", usage: { input, output } } });
export const isPiRound = (i: ExecInput) => i.argv[0] === "sh" && i.argv[1] === "-c" && i.argv[3] === "pi";

export interface Round { message: string; env: Record<string, string>; grants: { tool: string; key: string }[] }
/** A sandbox whose Pi rounds are scripted by `play`; every other exec (checkpoints, change summaries) answers with an empty success. */
export function scriptedSandbox(play: (round: Round, n: number) => string[]) {
  const rounds: Round[] = [];
  const sandbox: ExecSandbox = {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined,
    exec: (i) => (async function* (): AsyncIterable<ExecChunk> {
      if (isVersionCheck(i)) { yield* versionReply(); return; }
      if (isPiRound(i)) {
        const env = (i.env ?? {}) as Record<string, string>;
        const round: Round = { message: i.argv[4] ?? "", env, grants: (JSON.parse(env.MAIPAI_APPROVAL ?? "{}").grants ?? []) as Round["grants"] };
        rounds.push(round);
        for (const text of play(round, rounds.length)) yield { stream: "stdout", text };
      }
      yield { exit: 0 };
    })(),
  };
  return { sandbox, rounds };
}
/** Asks for each command in order; a command already granted for this round runs, the first one not granted asks, and when all ran the agent says so. */
export const commandsScript = (commands: string[]) => (round: Round): string[] => {
  if (/declined/.test(round.message)) return [said("Understood, I did not run it.")];
  const last = round.grants.at(-1);
  const out = last ? [ranCommand(last.key)] : [];
  const next = commands.find((c) => !round.grants.some((g) => g.key === c));
  return next ? [...out, blockedCommand(next)] : [...out, said("All done.")];
};

export async function localRig(play: (round: Round, n: number) => string[], opts: { sandbox?: ExecSandbox; gateway?: string } = {}) {
  resetDb(); const restoreQueue = isolateQueueProvidersForTests(); __resetCodingTurnsForTests(); __resetBridgeForTests();
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  for (const tier of ["boost", "max"]) setHouseholdSettingValue(`engines.coding.tier.${tier}`, { model: "recommended", options: {} });
  registerQueueProvider(codingQueueProvider);
  const script = scriptedSandbox(play);
  const sandbox = opts.sandbox ?? script.sandbox;
  const agent = createPiAgent({ sandbox, gatewayUrl: () => opts.gateway ?? "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "session-key-for-test" });
  setCodingRuntime({ agent, sandbox });
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  invalidateSessionCacheForPerson(owner.id);
  const create = async (mode = "ask", extra: object = {}) => {
    const res = await client.post("/api/code/sessions", { title: "Local coder", repo: { kind: "none", base_branch: "main", work_branch: "code/local" }, environment_id: "cenv-default", mode, ...(mode === "auto_edit" || mode === "unattended" ? { confirm: "allow" } : {}), network: { policy: "none", hosts: [] }, ...extra });
    if (res.status !== 201) throw new Error(`create failed ${res.status} ${await res.text()}`);
    return (await res.json() as { id: string }).id;
  };
  const view = async (id: string) => (await (await client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string; mode: string; tier: string }; requests: { request_id: string; effect: string }[] };
  const say = async (id: string, text: string) => { const res = await client.post(`/api/code/sessions/${id}/messages`, { text }); return { status: res.status, body: await res.json() as { turn_id?: string } }; };
  const answer = (id: string, request: string, body: { answer: "allow" | "deny"; scope?: "once" | "session" }) => client.post(`/api/code/sessions/${id}/requests/${request}`, body);
  const restore = () => { setCodingRuntime(null); __resetCodingTurnsForTests(); __resetBridgeForTests(); restoreQueue(); };
  return { client, owner, create, view, say, answer, restore, rounds: script.rounds };
}
export async function until<T>(fn: () => Promise<T | false | null | undefined> | T | false | null | undefined, label = "condition", ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${label}`); await new Promise((r) => setTimeout(r, 10)); }
}
