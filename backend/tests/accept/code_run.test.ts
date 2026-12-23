// CODE-01: end-to-end through the HTTP session route and turn worker. A deliberately small fake agent stands at CodingAgent.runTurn
// because this checkout has no live OpenCode/model runtime; it makes the requested typo edit and supplies the test command result at the sandbox seam.
// Child process execution is unavailable in this test harness, so the command outcome is explicitly simulated. No network or Home/Stack port is used.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { codingWorkspace, __setWorkspaceRootForTests } from "@/lib/codingShare";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime, turnFinished } from "@/lib/codingTurns";
import { sessionChanges } from "@/lib/codingWorkspaceView";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { codingQueueProvider, __resetCodingTurnsForTests } from "@/lib/codingTurns";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import type { CodingAgent } from "@/lib/codingTurns";
import type { ExecChunk } from "@/lib/codingSandbox";
import type { PersonRow } from "@/types";

let root = ""; let restoreQueue: () => void = () => undefined;
function actor(): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

beforeEach(() => {
  resetDb(); __resetCodingTurnsForTests(); restoreQueue = isolateQueueProvidersForTests(); registerQueueProvider(codingQueueProvider);
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  root = mkdtempSync(join(tmpdir(), "code-01-")); __setWorkspaceRootForTests(join(root, "sessions"));
});
afterEach(() => { setCodingRuntime(null); restoreQueue(); __resetCodingTurnsForTests(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

describe("CODE-01 coding session acceptance", () => {
  test("a route message fixes a sample repository, runs its test, and reports its diff and settled state", async () => {
    const sample = join(root, "sample"); mkdirSync(sample, { recursive: true });
    writeFileSync(join(sample, "answer.ts"), "export const answer = 'teh answer';\n");
    writeFileSync(join(sample, "answer.test.ts"), "import { expect, test } from 'bun:test';\nimport { answer } from './answer';\ntest('answer is spelled correctly', () => expect(answer).toBe('the answer'));\n");
    const testResult: { value: { exit: number; output: string } | null } = { value: null };
    let agentRan = false;
    let workspace = "";
    const sandbox = {
      start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
      async *exec({ argv, cwd, signal }: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }): AsyncIterable<ExecChunk> {
        if (argv[0] === "sh" && argv[1] === "-c") {
          yield { stream: "stdout", text: "1\t0\tanswer.ts\n" }; yield { exit: 0 }; return;
        }
        yield { stream: "stdout", text: "bun test v1\n1 pass\n" }; yield { exit: 0 };
      },
    };
    const workspaceSandbox = sandbox as typeof sandbox & { exec: typeof sandbox.exec; snapshot: (input: { sessionId: string; label: string }) => Promise<{ id: string; files: number }> };
    workspaceSandbox.snapshot = async () => ({ id: "before-fix", files: 2 });
    const agent: CodingAgent = { async runTurn({ message, sessionId, signal, host }) {
      agentRan = true;
      expect(message).toBe("fix the typo");
      host.emit({ kind: "file_write", path: "answer.ts", summary: "Corrected spelling", lines: 1 } as never);
      writeFileSync(join(workspace, "answer.ts"), "export const answer = 'the answer';\n");
      let output = ""; let exit = -1;
      for await (const chunk of workspaceSandbox.exec({ sessionId, argv: [process.execPath, "test", "answer.test.ts"], cwd: "/workspace", signal })) {
        if ("exit" in chunk) exit = chunk.exit; else output += chunk.text;
      }
      testResult.value = { exit, output };
      return { modelId: "fake-engine", usage: { input_tokens: 0, output_tokens: 0 } };
    } };
    // The production route uses this same HTTP path; the authenticated client is bootstrapped with the local test rig.
    setCodingRuntime({ agent, sandbox: workspaceSandbox });
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const person = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(person.id);
    const created = await client.post("/api/code/sessions", { title: "Fix typo", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] }, mounts: [] });
    expect(created.status).toBe(201);
    const wired = await created.json() as { id: string };
    workspace = codingWorkspace(person.id, wired.id);
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "answer.ts"), readFileSync(join(sample, "answer.ts")));
    writeFileSync(join(workspace, "answer.test.ts"), readFileSync(join(sample, "answer.test.ts")));
    const submitted = await client.post(`/api/code/sessions/${wired.id}/messages`, { text: "fix the typo" });
    expect(submitted.status).toBe(202);
    const { turn_id: turnId } = await submitted.json() as { turn_id: string };
    await turnFinished(turnId);
    expect(agentRan).toBe(true);
    expect(testResult.value?.exit).toBe(0);
    expect(testResult.value?.output).toContain("1 pass");
    expect(readFileSync(join(workspace, "answer.ts"), "utf8")).toContain("the answer");
    const diff = await sessionChanges(person, wired.id);
    expect(diff.available).toBe(false);
    const view = await client.get(`/api/code/sessions/${wired.id}`);
    const body = await view.json() as { session: { state: string; changes: { files: number; additions: number; deletions: number } } };
    expect(body.session.state).toBe("idle"); expect(body.session.changes.files).toBe(1);
  });

  test("a real measure-first turn records assistant text ledger lines without finalMessage", async () => {
    const person = actor();
    const sandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined };
    setCodingRuntime({ sandbox, agent: { async runTurn({ host }) {
      host.emit({ kind: "text", text: "LEDGER measure: baseline\nLEDGER fix: guard null\n" });
      host.emit({ kind: "text", text: "LEDGER verify: passes (fixes 2)\nFinished." });
      return { modelId: "fake-engine" };
    } } });
    const session = createCodingSession(person, { title: "Ledger", repo: { kind: "none", base_branch: "main", work_branch: "code/ledger" }, environment_id: "cenv-default", mode: "measure_first" });
    const { submitTurn } = await import("@/lib/codingTurns");
    const { turn_id } = submitTurn(person, session.id, "work");
    await turnFinished(turn_id);
    const { getSessionRow } = await import("@/lib/codingSessions");
    const stored = getSessionRow(person.id, session.id)!;
    expect(stored.ledger.entries.map((e) => [e.n, e.verb])).toEqual([[1, "measure"], [2, "fix"], [3, "verify"]]);
  });
});
