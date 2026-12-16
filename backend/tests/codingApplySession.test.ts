// The session side of "Apply to folder": one hub folder session's copy back into the person's own folder, over real temp folders and a real database row.
// The rig is the one tests/codingImportSeed.test.ts uses: a projects folder, a session that names it, and the workspace seeded before the sandbox starts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApplyRefusal } from "@/lib/codingApply";
import { applyFor, applyPlanFor, undoFor } from "@/lib/codingApplySession";
import { listCodingEvents } from "@/lib/codingEvents";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { codingWorkspace } from "@/lib/codingShare";
import { createCodingSession, CodingSessionError, updateSession } from "@/lib/codingSessions";
import { seedWorkspaceForSession } from "@/lib/codingImport";
import { owner, settled, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rigRun: ReturnType<typeof startRig>; let root = "";
beforeEach(() => { rigRun = startRig(); root = mkdtempSync(join(tmpdir(), "code-apply-session-")); });
afterEach(() => { rigRun.restore(); rmSync(root, { recursive: true, force: true }); });

const read = (at: string): string => readFileSync(at, "utf8");
const write = (at: string, body: string): void => { mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, body); };

/** A person's folder in their projects folder, plus a session seeded from it. */
async function rig(name = "thermostat"): Promise<{ person: PersonRow; personId: string; sessionId: string; source: string; workspace: string }> {
  const sage = owner();
  const source = join(ensureProjectsRoot(sage.id), name);
  write(join(source, "README.md"), "# Thermostat\n");
  write(join(source, "firmware", "main.c"), "int main(void) { return 0; }\n");
  const session = createCodingSession(sage, { title: "Thermostat", repo: { kind: "hub_folder", path: `projects/${name}`, base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
  const seeded = await seedWorkspaceForSession(sage.id, session.id);
  expect(seeded.ok).toBe(true);
  await settled();
  return { person: sage, personId: sage.id, sessionId: session.id, source, workspace: codingWorkspace(sage.id, session.id) };
}

describe("the plan for a hub folder session", () => {
  test("names the file the session changed and says no apply has run yet", async () => {
    const { sessionId, personId, workspace } = await rig();
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    const plan = await applyPlanFor(personId, sessionId);
    expect(plan.modified).toEqual(["README.md"]);
    expect(plan.added).toEqual([]);
    expect(plan.deleted).toEqual([]);
    expect(plan.applied).toBe(false);
  });
});

describe("applying into the person's folder", () => {
  test("writes the change and records counts only", async () => {
    const { sessionId, personId, source, workspace } = await rig();
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    write(join(workspace, "docs", "build.md"), "Run make.\n");
    rmSync(join(workspace, "firmware", "main.c"));
    const applied = await applyFor(personId, sessionId);
    expect(applied).toEqual({ added: ["docs/build.md"], modified: ["README.md"], deleted: ["firmware/main.c"], applied: true });
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nBuilt with make.\n");
    expect(read(join(source, "docs", "build.md"))).toBe("Run make.\n");
    expect(existsSync(join(source, "firmware", "main.c"))).toBe(false);
    // The same plan now reports a finished apply behind it.
    expect((await applyPlanFor(personId, sessionId)).applied).toBe(true);
    const last = listCodingEvents(personId, sessionId).at(-1)!;
    expect(last.kind).toBe("folder_apply");
    expect(last.detail).toEqual({ files: 3, added: 1, deleted: 1 });
  });

  test("a changed original refuses the whole apply and writes nothing", async () => {
    const { sessionId, personId, source, workspace } = await rig();
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    write(join(source, "README.md"), "# Thermostat\nRewritten by hand.\n");
    let refusal: unknown = null;
    try { await applyFor(personId, sessionId); } catch (e) { refusal = e; }
    expect(refusal).toBeInstanceOf(ApplyRefusal);
    expect((refusal as ApplyRefusal).code).toBe("changed");
    expect((refusal as ApplyRefusal).files).toEqual(["README.md"]);
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nRewritten by hand.\n");
    expect(existsSync(join(source, "docs"))).toBe(false);
    expect(listCodingEvents(personId, sessionId).at(-1)).toMatchObject({ kind: "folder_apply_refused", detail: { reason: "changed" } });
  });

  test("undo puts the folder back the way it was", async () => {
    const { sessionId, personId, source, workspace } = await rig();
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    rmSync(join(workspace, "firmware", "main.c"));
    await applyFor(personId, sessionId);
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nBuilt with make.\n");
    await undoFor(personId, sessionId);
    expect(read(join(source, "README.md"))).toBe("# Thermostat\n");
    expect(read(join(source, "firmware", "main.c"))).toBe("int main(void) { return 0; }\n");
    expect(existsSync(join(workspace, "docs"))).toBe(false);
  });
});

describe("sessions that are not a hub folder copy", () => {
  test("a scratch session is refused with what to do next", async () => {
    const sage = owner();
    const session = createCodingSession(sage, { title: "Scratch", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
    let refusal: unknown = null;
    try { await applyFor(sage.id, session.id); } catch (e) { refusal = e; }
    expect(refusal).toBeInstanceOf(CodingSessionError);
    expect((refusal as CodingSessionError).code).toBe("busy");
    expect((refusal as Error).message).toContain("projects folder");
  });

  test("a working session waits its turn", async () => {
    const { sessionId, personId, workspace } = await rig("working");
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    updateSession(sessionId, { state: "working" });
    let refusal: unknown = null;
    try { await applyFor(personId, sessionId); } catch (e) { refusal = e; }
    expect(refusal).toBeInstanceOf(CodingSessionError);
    expect((refusal as CodingSessionError).code).toBe("busy");
    expect((refusal as Error).message).toContain("Wait for it to finish");
  });

  test("two sessions from one folder take turns", async () => {
    const first = await rig("shared");
    write(join(first.workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    const sage = first.person;
    const second = createCodingSession(sage, { title: "Shared", repo: { kind: "hub_folder", path: "projects/shared", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
    expect((await seedWorkspaceForSession(sage.id, second.id)).seeded).toBe(true);
    const running = applyFor(first.personId, first.sessionId);
    let refusal: unknown = null;
    try { await applyFor(sage.id, second.id); } catch (e) { refusal = e; }
    expect(refusal).toBeInstanceOf(CodingSessionError);
    expect((refusal as CodingSessionError).code).toBe("busy");
    expect((refusal as Error).message).toContain("try again");
    expect((await running).modified).toEqual(["README.md"]);
    // The folder's slot is free again once the first apply is done.
    await undoFor(first.personId, first.sessionId);
    expect(read(join(first.source, "README.md"))).toBe("# Thermostat\n");
  });

  test("a folder that is gone is said plainly", async () => {
    const { sessionId, personId, source } = await rig("gone");
    write(join(source, "README.md"), "# Thermostat\nBuilt with make.\n");
    rmSync(source, { recursive: true, force: true });
    let refusal: unknown = null;
    try { await applyFor(personId, sessionId); } catch (e) { refusal = e; }
    expect(refusal).toBeInstanceOf(CodingSessionError);
    expect((refusal as CodingSessionError).code).toBe("not_found");
    expect((refusal as Error).message.length).toBeGreaterThan(0);
  });
});