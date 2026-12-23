// CODE-02: the harness, not the model, runs the project's tests after an edit and stamps the real result on the session.
// Based on the CODE-01 rig: a stand-in agent edits one file and emits a file_write event; it never runs the tests itself. The sandbox seam
// answers the harness's test command. end-to-end through the HTTP session route and turn worker. A deliberately small fake agent stands at CodingAgent.runTurn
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
  root = mkdtempSync(join(tmpdir(), "code-02-")); __setWorkspaceRootForTests(join(root, "sessions"));
});
afterEach(() => { setCodingRuntime(null); restoreQueue(); __resetCodingTurnsForTests(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

describe("CODE-02 tests run after each edit", () => {
  async function run(testExit: number, testOutput: string) {
    const sample = join(root, "sample"); mkdirSync(sample, { recursive: true });
    writeFileSync(join(sample, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    writeFileSync(join(sample, "answer.ts"), "export const answer = 'teh answer';\n");
    const ran: string[][] = [];
    let workspace = "";
    const sandbox = {
      start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
      snapshot: async () => ({ id: "before", files: 2 }),
      async *exec({ argv }: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }): AsyncIterable<ExecChunk> {
        if (argv[0] === "sh" && argv[1] === "-c") { yield { stream: "stdout", text: "1\t0\tanswer.ts\n" }; yield { exit: 0 }; return; }
        ran.push(argv);
        yield { stream: "stdout", text: testOutput }; yield { exit: testExit };
      },
    };
    const agent: CodingAgent = { async runTurn({ host }) {
      host.emit({ kind: "file_write", path: "answer.ts", summary: "Corrected spelling", lines: 1 } as never);
      writeFileSync(join(workspace, "answer.ts"), "export const answer = 'the answer';\n");
      return { modelId: "fake-engine", usage: { input_tokens: 0, output_tokens: 0 } };
    } };
    setCodingRuntime({ agent, sandbox: sandbox as never });
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const person = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(person.id);
    const created = await client.post("/api/code/sessions", { title: "Fix typo", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    expect(created.status, await created.clone().text()).toBe(201);
    const wired = await created.json() as { id: string };
    workspace = codingWorkspace(person.id, wired.id);
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "package.json"), readFileSync(join(sample, "package.json")));
    writeFileSync(join(workspace, "answer.ts"), readFileSync(join(sample, "answer.ts")));
    const submitted = await client.post(`/api/code/sessions/${wired.id}/messages`, { text: "fix the typo" });
    expect(submitted.status).toBe(202);
    await turnFinished(((await submitted.json()) as { turn_id: string }).turn_id);
    const view = await client.get(`/api/code/sessions/${wired.id}`);
    const body = (await view.json()) as { session: { tests?: { exit: number; summary: string; command: string } | null } };
    return { ran, tests: body.session.tests };
  }

  test("a passing edit gets the project's test command run by the harness and the real result stamped", async () => {
    const { ran, tests } = await run(0, "bun test v1\n 1 pass\n 0 fail\n");
    expect(ran.length).toBe(1);
    expect(ran[0]!.join(" ")).toContain("test");
    expect(tests?.exit).toBe(0);
    expect(tests?.summary).toContain("1 pass");
  });

  test("a failing run is stamped as failed with the real exit code, whatever the model said", async () => {
    const { tests } = await run(1, "bun test v1\n 0 pass\n 1 fail\n");
    expect(tests?.exit).toBe(1);
    expect(tests?.summary).toContain("1 fail");
  });
});
