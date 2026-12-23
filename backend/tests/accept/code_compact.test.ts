import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { codingWorkspace, __setWorkspaceRootForTests } from "@/lib/codingShare";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { codingQueueProvider } from "@/lib/codingTurns";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { appendCodingMessage, listCodingMessages } from "@/lib/codingTranscript";
import { createCodingSession } from "@/lib/codingSessions";
import { setHouseholdSettingValue } from "@/lib/settings";
import { setCodingRuntime, __resetCodingTurnsForTests, submitTurn, turnFinished } from "@/lib/codingTurns";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import type { PersonRow } from "@/types";

function person(name: string, role: "owner" | "child" | "teen" = "owner"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: name, role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

beforeEach(() => { resetDb(); __resetCodingTurnsForTests(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });
let scratch = ""; let restoreQueue: () => void = () => undefined;
beforeEach(() => { resetDb(); __resetCodingTurnsForTests(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); restoreQueue = isolateQueueProvidersForTests(); registerQueueProvider(codingQueueProvider); scratch = mkdtempSync(join(tmpdir(), "compact-")).toString(); __setWorkspaceRootForTests(join(scratch, "sessions")); });
afterEach(() => { setCodingRuntime(null); __resetCodingTurnsForTests(); restoreQueue(); __setWorkspaceRootForTests(null); rmSync(scratch, { recursive: true, force: true }); });

describe("CODE-10 compact acceptance", () => {
  test("compacts old transcript via own session route, preserving originals and tail", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(owner.id);
    const created = await client.post("/api/code/sessions", { title: "Compact", repo: { kind: "none", base_branch: "main", work_branch: "code/compact" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] }, mounts: [] });
    const { id } = await created.json() as { id: string };
    for (let i = 1; i <= 8; i++) appendCodingMessage({ sessionId: id, personId: owner.id, role: i % 2 ? "user" : "agent", parts: [{ type: "text", text: `Original message ${i}: ${"details ".repeat(100)}` }] });
    let prompt = "";
    const sandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined };
    setCodingRuntime({ sandbox, agent: { async runTurn(input) { prompt = input.message; return { modelId: "fake", finalMessage: "Fixed summary of the earlier thread." }; }, async compact(input) { prompt = input.thread; return "Fixed summary of the earlier thread."; } } });
    const beforeMessages = listCodingMessages(owner.id, id);
    const beforeContext = await client.get(`/api/code/sessions/${id}/context`).then(r => r.json()) as { used_tokens: number };
    const compacted = await client.post(`/api/code/sessions/${id}/compact`, { keep_last: 2 });
    expect(compacted.status).toBe(200);
    const body = await compacted.json() as { message?: string };
    expect(body.message).toContain("Thread compacted");
    const afterMessages = listCodingMessages(owner.id, id);
    expect(afterMessages).toHaveLength(beforeMessages.length + 1);
    expect(afterMessages.slice(0, -1)).toEqual(beforeMessages);
    expect(afterMessages.at(-1)?.parts).toContainEqual({ type: "compaction", label: "Thread compacted", text: "Fixed summary of the earlier thread.", keep_from_seq: beforeMessages[beforeMessages.length - 2]!.seq });
    expect(prompt).toContain("Original message 1");
    const turn = await client.post(`/api/code/sessions/${id}/messages`, { text: "Continue" });
    const { turn_id } = await turn.json() as { turn_id: string };
    await turnFinished(turn_id);
    expect(prompt).toContain("Fixed summary of the earlier thread.");
    expect(prompt).toContain("Original message 7");
    expect(prompt).not.toContain("Original message 1:");
    const afterContext = await client.get(`/api/code/sessions/${id}/context`).then(r => r.json()) as { used_tokens: number };
    expect(afterContext.used_tokens).toBeLessThan(beforeContext.used_tokens);
  });

  test("empty thread is a plain no-op; foreign session is hidden", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    const session = createCodingSession(owner, { title: "Empty", repo: { kind: "none", base_branch: "main", work_branch: "code/empty" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] }, mounts: [] });
    const response = await client.post(`/api/code/sessions/${session.id}/compact`, {});
    expect(response.status).toBe(200);
    expect((await response.json() as { message: string }).message).toMatch(/nothing|too little/i);
    const emptyBodySession = createCodingSession(owner, { title: "Empty body", repo: { kind: "none", base_branch: "main", work_branch: "code/empty-body" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    const emptyBody = await client.post(`/api/code/sessions/${emptyBodySession.id}/compact`, undefined);
    expect(emptyBody.status).toBe(200);
    setCodingRuntime({ sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined }, agent: { runTurn: async () => { throw new Error("engine failed"); } } });
    const foreign = person("Other");
    const otherSession = createCodingSession(foreign, { title: "Private", repo: { kind: "none", base_branch: "main", work_branch: "code/private" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] }, mounts: [] });
    expect((await client.post(`/api/code/sessions/${otherSession.id}/compact`, {})).status).toBe(404);
  });

  test("pending summary refuses if a turn starts during the engine await", async () => {
    const client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow; invalidateSessionCacheForPerson(owner.id);
    const session = createCodingSession(owner, { title: "Race", repo: { kind: "none", base_branch: "main", work_branch: "code/race" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    appendCodingMessage({ sessionId: session.id, personId: owner.id, role: "user", parts: [{ type: "text", text: "old one" }] }); appendCodingMessage({ sessionId: session.id, personId: owner.id, role: "agent", parts: [{ type: "text", text: "old two" }] }); appendCodingMessage({ sessionId: session.id, personId: owner.id, role: "user", parts: [{ type: "text", text: "keep" }] });
    let resolve!: (value: string) => void; let entered!: () => void; const pending = new Promise<void>(r => { entered = r; }); setCodingRuntime({ sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined }, agent: { runTurn: async () => ({ finalMessage: "done" }), compact: () => new Promise<string>(r => { resolve = r; entered(); }) } });
    const compact = client.post(`/api/code/sessions/${session.id}/compact`, { keep_last: 1 }); await pending;
    const { turn_id } = submitTurn(owner, session.id, "race");
    resolve("summary"); const response = await compact; expect(response.status).toBe(409); expect(await response.json()).toEqual({ error: "Wait for the current step to finish, then compact." });
    await turnFinished(turn_id);
  });

  test("summary input is oldest-first trimmed and Pi gets the plain unsupported sentence", async () => {
    const client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow; invalidateSessionCacheForPerson(owner.id);
    const session = createCodingSession(owner, { title: "Large", repo: { kind: "none", base_branch: "main", work_branch: "code/large" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    for (let i = 0; i < 4; i++) appendCodingMessage({ sessionId: session.id, personId: owner.id, role: "user", parts: [{ type: "text", text: `${i === 0 ? "OLDEST" : "newer"} ${"x".repeat(25_000)}` }] });
    let thread = ""; setCodingRuntime({ sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined }, agent: { runTurn: async () => ({}), compact: async input => { thread = input.thread; return "summary"; } } });
    expect((await client.post(`/api/code/sessions/${session.id}/compact`, { keep_last: 1 })).status).toBe(200); expect(thread.length).toBeLessThanOrEqual(40_020); expect(thread).toContain("Oldest content trimmed."); expect(thread).not.toContain("OLDEST");
    const pi = createCodingSession(owner, { title: "Pi", repo: { kind: "none", base_branch: "main", work_branch: "code/pi" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    for (let i = 0; i < 3; i++) appendCodingMessage({ sessionId: pi.id, personId: owner.id, role: "user", parts: [{ type: "text", text: `message ${i}` }] });
    setCodingRuntime({ sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined }, agent: { runTurn: async () => ({}) } });
    const unsupported = await client.post(`/api/code/sessions/${pi.id}/compact`, { keep_last: 1 }); expect(unsupported.status).toBe(400); expect(await unsupported.json()).toEqual({ error: "This engine cannot compact yet." });
  });

  test("running turn is refused with the plain sentence and originals stay intact", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(owner.id);
    const created = await client.post("/api/code/sessions", { title: "Busy", repo: { kind: "none", base_branch: "main", work_branch: "code/busy" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    const { id } = await created.json() as { id: string };
    appendCodingMessage({ sessionId: id, personId: owner.id, role: "user", parts: [{ type: "text", text: "Original stays" }] });
    let finish!: () => void;
    setCodingRuntime({ sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined }, agent: { runTurn: () => new Promise(resolve => { finish = () => resolve({ finalMessage: "done" }); }) } });
    const sent = await client.post(`/api/code/sessions/${id}/messages`, { text: "wait" });
    const { turn_id } = await sent.json() as { turn_id: string };
    const before = listCodingMessages(owner.id, id);
    const response = await client.post(`/api/code/sessions/${id}/compact`, { keep_last: 1 });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Wait for the current step to finish, then compact." });
    expect(listCodingMessages(owner.id, id)).toEqual(before);
    finish(); await turnFinished(turn_id);
  });

  test("engine failure returns a plain error and preserves the full transcript", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(owner.id);
    const session = createCodingSession(owner, { title: "Failure", repo: { kind: "none", base_branch: "main", work_branch: "code/failure" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
    for (let i = 0; i < 5; i++) appendCodingMessage({ sessionId: session.id, personId: owner.id, role: "user", parts: [{ type: "text", text: `Original ${i}` }] });
    const before = listCodingMessages(owner.id, session.id);
    setCodingRuntime({ sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined }, agent: { runTurn: async () => ({}), compact: async () => { throw new Error("private engine detail"); } } });
    const response = await client.post(`/api/code/sessions/${session.id}/compact`, { keep_last: 1 });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "The thread could not be compacted. Check the coding engine, then try again." });
    expect(listCodingMessages(owner.id, session.id)).toEqual(before);
  });

  test("child and teen are refused with plain copy", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(owner.id);
    for (const role of ["child", "teen"] as const) {
      const minor = person(role, role);
      const at = new Date().toISOString();
      const sessionId = `csess-${role}123456`;
      db.insert(codingSessions).values({ id: sessionId, personId: minor.id, title: "No session", repo: { kind: "none", base_branch: "main", work_branch: `code/${role}` }, environmentId: "cenv-default", mode: "auto_edit", state: "idle", network: { policy: "none", hosts: [] }, usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: at, lastActivityAt: at, provenance: "home", hlc: nextHlc(), updatedAt: at }).run();
      const response = await client.post(`/api/code/sessions/${sessionId}/compact`, {});
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "That session was not found. It may have been deleted." });
      expect(db.select().from(people).where(eq(people.id, minor.id)).get()?.role).toBe(role);
    }
  });

  test("compaction leaves unattended per-step commits untouched", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(owner.id);
    const created = await client.post("/api/code/sessions", { title: "Unattended", repo: { kind: "none", base_branch: "main", work_branch: "code/compact-unattended" }, environment_id: "cenv-default", mode: "unattended", confirm: "allow", network: { policy: "none", hosts: [] } });
    const { id } = await created.json() as { id: string };
    const workspace = codingWorkspace(owner.id, id); mkdirSync(workspace, { recursive: true });
    const git: string[][] = [];
    const sandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, async *exec({ argv }: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }) { git.push(argv); yield { exit: 0 }; } };
    const agent = { async runTurn({ host }: { host: import("@/lib/codingBridge").CodingHost }) { host.emit({ kind: "file_write", path: "x.ts" }); return { finalMessage: "step details" }; }, async compact() { return "summary"; } };
    setCodingRuntime({ sandbox, agent });
    for (let i = 0; i < 3; i++) { appendCodingMessage({ sessionId: id, personId: owner.id, role: "user", parts: [{ type: "text", text: `Old ${i}` }] }); appendCodingMessage({ sessionId: id, personId: owner.id, role: "agent", parts: [{ type: "text", text: `Old answer ${i}` }] }); }
    const compacted = await client.post(`/api/code/sessions/${id}/compact`, { keep_last: 1 });
    expect(compacted.status).toBe(200);
    expect(git.filter(argv => argv[1] === "commit")).toHaveLength(0);
    expect(listCodingMessages(owner.id, id).filter(m => m.parts.some(p => p.type === "compaction"))).toHaveLength(1);
  });
});
