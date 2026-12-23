// CODE-13 unattended cycles exercise the real session route and turn worker with a fake sandbox.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { codingWorkspace, __setWorkspaceRootForTests } from "@/lib/codingShare";
import { setCodingRuntime, turnFinished } from "@/lib/codingTurns";
import { createStackSandbox, type ExecChunk } from "@/lib/codingSandbox";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { codingQueueProvider, __resetCodingTurnsForTests } from "@/lib/codingTurns";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import type { CodingAgent } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

let root = ""; let restoreQueue: () => void = () => undefined;
beforeEach(() => {
  resetDb(); __resetCodingTurnsForTests(); restoreQueue = isolateQueueProvidersForTests(); registerQueueProvider(codingQueueProvider);
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  root = mkdtempSync(join(tmpdir(), "code-13-")); __setWorkspaceRootForTests(join(root, "sessions"));
});
afterEach(() => { setCodingRuntime(null); restoreQueue(); __resetCodingTurnsForTests(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

async function setup(mode: string) {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  invalidateSessionCacheForPerson(owner.id);
  const response = await client.post("/api/code/sessions", { title: "Fix widget", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode, confirm: "allow", network: { policy: "none", hosts: [] } });
  expect(response.status, await response.clone().text()).toBe(201);
  const session = await response.json() as { id: string; mode: string };
  const workspace = codingWorkspace(owner.id, session.id);
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
  return { client, owner, session, workspace };
}

describe("CODE-13 unattended run", () => {
  test("creates its branch before the first edit and commits one passing cycle only", async () => {
    const { client, session } = await setup("unattended");
    const gitCalls: string[][] = [];
    let cyclePasses = true;
    const sandbox = {
      start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
      async *exec({ argv }: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }): AsyncIterable<ExecChunk> {
        if (argv[0] === "git") { gitCalls.push(argv); yield { exit: 0 }; return; }
        if (argv[0] === "sh" && argv[1] === "-c") { yield { stream: "stdout", text: "1\t0\tanswer.ts\n" }; yield { exit: 0 }; return; }
        yield { stream: "stdout", text: cyclePasses ? "1 pass\n" : "1 fail\n" }; yield { exit: cyclePasses ? 0 : 1 };
      },
    };
    const agent: CodingAgent = { async runTurn({ host }) {
      host.emit({ kind: "file_write", path: "answer.ts" });
      return { finalMessage: "Implement widget behavior\nDetails follow." } as never;
    } };
    setCodingRuntime({ agent, sandbox: sandbox as never });
    const sendCycle = async (text: string) => {
      const sent = await client.post(`/api/code/sessions/${session.id}/messages`, { text });
      await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
    };
    await sendCycle("Fix widget");
    expect(gitCalls.filter((argv) => argv[1] === "switch" && argv[2] === "-c")).toHaveLength(1);
    expect(gitCalls.filter((argv) => argv[1] === "commit")).toHaveLength(1);
    expect(gitCalls.find((argv) => argv[1] === "commit")?.at(-1)).toBe("step 1: Implement widget behavior");
    cyclePasses = false;
    await sendCycle("Fix widget again");
    expect(gitCalls.filter((argv) => argv[1] === "commit")).toHaveLength(1);
  });

  test("creates and returns an unattended session through the real route", async () => {
    const { client, session } = await setup("unattended");
    expect(session.mode).toBe("unattended");
    const view = await client.get(`/api/code/sessions/${session.id}`);
    const body = await view.json() as { session: { mode: string } };
    expect(body.session.mode).toBe("unattended");
  });

  test("a real unattended turn rejects push before sandbox exec, while attended exec is unchanged", async () => {
    const { client, session } = await setup("unattended");
    const calls: string[][] = []; let refusal = "";
    const fakeClient = { sandboxCall: async (_method: string, path: string, body?: { argv?: string[] }) => {
      if (path.endsWith("/exec") && body?.argv) calls.push(body.argv);
      if (path.endsWith("/exec")) return new Response('{"exit":0}\n', { status: 200 });
      if (path.endsWith("/snapshots")) return new Response(JSON.stringify({ id: "snap", files: 0 }), { status: 201 });
      if (path === `/stack/v1/sandboxes/${session.id}` && _method === "GET") return new Response("{}", { status: 404 });
      if (path === "/stack/v1/sandboxes" && _method === "POST") return new Response('{"state":"running"}', { status: 201 });
      return new Response("{}", { status: 200 });
    } };
    const sandbox = createStackSandbox(() => fakeClient as never);
    const agent: CodingAgent = { async runTurn({ sessionId, signal }) {
      try { for await (const chunk of sandbox.exec({ sessionId, argv: ["git", "push", "origin", "main"], cwd: "/workspace", signal })) void chunk; }
      catch (error) { refusal = error instanceof Error ? error.message : String(error); }
      return { usage: { input_tokens: 0, output_tokens: 0 } };
    } };
    setCodingRuntime({ agent, sandbox });
    const sent = await client.post(`/api/code/sessions/${session.id}/messages`, { text: "Push my changes" });
    expect(sent.status).toBe(202); await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
    expect(refusal).toBe("Pushing is not allowed in an unattended run.");
    expect(calls.some((argv) => argv[0] === "git" && argv.includes("push"))).toBe(false);

    const attendedResponse = await client.post("/api/code/sessions", { title: "Fix widget", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    const attendedSession = await attendedResponse.json() as { id: string };
    let attendedError = "";
    const attendedSandbox = { ...sandbox, async *exec(input: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }): AsyncIterable<ExecChunk> {
      try { yield* sandbox.exec(input); } catch (error) { attendedError = error instanceof Error ? error.message : String(error); }
    } };
    const attendedAgent: CodingAgent = { async runTurn({ sessionId, signal }) { for await (const chunk of attendedSandbox.exec({ sessionId, argv: ["git", "push", "origin", "main"], signal })) void chunk; return {}; } };
    setCodingRuntime({ agent: attendedAgent, sandbox: attendedSandbox });
    const attendedSent = await client.post(`/api/code/sessions/${attendedSession.id}/messages`, { text: "Push my changes" });
    await turnFinished(((await attendedSent.json()) as { turn_id: string }).turn_id);
    expect(attendedError).toBe("");
  });

  test("three failing test turns block the session and prevent a fourth model turn", async () => {
    const { client, session, workspace } = await setup("unattended");
    let agentTurns = 0;
    const sandbox = {
      start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
      snapshot: async () => ({ id: "before", files: 1 }),
      async *exec({ argv }: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }): AsyncIterable<ExecChunk> {
        if (argv[0] === "git") { yield { exit: 0 }; return; }
        yield { stream: "stdout", text: "0 pass\n1 fail\n" }; yield { exit: 1 };
      },
    };
    const agent: CodingAgent = { async runTurn({ host }) {
      agentTurns++;
      host.emit({ kind: "file_write", path: `answer-${agentTurns}.ts` });
      writeFileSync(join(workspace, `answer-${agentTurns}.ts`), "export const answer = 0;\n");
      return { modelId: "fake", usage: { input_tokens: 0, output_tokens: 0 } };
    } };
    setCodingRuntime({ agent, sandbox: sandbox as never });
    for (let i = 0; i < 3; i++) {
      const sent = await client.post(`/api/code/sessions/${session.id}/messages`, { text: `Fix cycle ${i + 1}` });
      expect(sent.status).toBe(202);
      await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
    }
    expect(agentTurns).toBe(3);
    const view = await client.get(`/api/code/sessions/${session.id}`);
    const body = await view.json() as { session: { state: string; failure: string | null; unattended_cycles: { passed: boolean }[] } };
    expect(body.session.unattended_cycles.map((cycle) => cycle.passed)).toEqual([false, false, false]);
    expect(body.session.state).toBe("blocked");
    expect(body.session.failure).toContain("Stopped after 3 failed cycles in a row.");
    const fourth = await client.post(`/api/code/sessions/${session.id}/messages`, { text: "Try again" });
    expect(fourth.status).toBe(409);
    expect(agentTurns).toBe(3);
  });
});
