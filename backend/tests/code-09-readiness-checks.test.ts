// CODE-09 readiness: the coding session start says plainly whether the engine and model, the workspace folder and the sandbox are each ready, and what to do if not.
// Drives the real ready check (codeReady) into the real route; a minor and a signed-out person read nothing new.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __READY_FOR_TESTS, __setCodingReadinessForTests, readinessFrom } from "@/lib/codingReadiness";
import { codeReady, type CodeReadyDeps } from "@/lib/codeReady";
import { TestClient } from "./client";
import { startRig } from "./codingRig";

const healthy: CodeReadyDeps = {
  setting: (key) => (key === "coding.enabled" ? true : undefined),
  paused: () => false,
  pieces: async () => ({ stack: "ok", missing: null }),
  cannotFit: async () => null,
  runtime: async () => ({ kind: "ok", container_system: "running", image: "maipai-sandbox:local", image_built: true, network: true, detail: "" }),
  execRoutes: async () => "present",
  gatewayProblem: () => null,
  workspaceRoot: () => "/hub/stack/data/coding",
  stackCodingFolder: () => "/hub/stack/data/coding",
  folderWritable: () => true,
  slotOn: () => false,
  sandboxUrl: () => "http://192.0.2.1:3000/code/v1",
  port: () => 3000,
};
type Checks = { id: string; ok: boolean; line: string | null }[];
const idle = { availability: "ready" as const };

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => { rig.restore(); __setCodingReadinessForTests(__READY_FOR_TESTS); });
const readWith = async (over: Partial<CodeReadyDeps>) => {
  __setCodingReadinessForTests(async () => readinessFrom(await codeReady({ ...healthy, ...over }), idle));
  return (await client.get("/api/code/readiness")).json() as Promise<{ ready: boolean; line: string | null; checks: Checks }>;
};
const okById = (checks: Checks) => Object.fromEntries(checks.map((c) => [c.id, c.ok]));

describe("code-09 readiness checks", () => {
  test("ready: engine and model, workspace and sandbox each read ok, with no line", async () => {
    const r = await readWith({});
    expect(r.checks.map((c) => c.id)).toEqual(["engine_model", "workspace", "sandbox"]);
    expect(okById(r.checks)).toEqual({ engine_model: true, workspace: true, sandbox: true });
    expect(r.checks.every((c) => c.line === null)).toBe(true);
  });
  test("a missing coding model marks only engine and model, with the fix for an owner", async () => {
    const r = await readWith({ pieces: async () => ({ stack: "ok", missing: "The coding model is not installed. Install it in Settings, AI and media, AI and models." }) });
    expect(okById(r.checks)).toEqual({ engine_model: false, workspace: true, sandbox: true });
    expect(r.checks[0]!.line).toContain("Install it in Settings");
  });
  test("a work folder Home cannot write marks only the workspace", async () => {
    const r = await readWith({ folderWritable: () => false });
    expect(okById(r.checks)).toEqual({ engine_model: true, workspace: false, sandbox: true });
    expect(r.checks[1]!.line).toContain("writable");
  });
  test("a stopped sandbox system marks only the sandbox; a missing exec route does too", async () => {
    const stopped = await readWith({ runtime: async () => ({ kind: "ok", container_system: "stopped", image: "x", image_built: true, network: true, detail: "" }) });
    expect(okById(stopped.checks)).toEqual({ engine_model: true, workspace: true, sandbox: false });
    const noExec = await readWith({ execRoutes: async () => "missing" });
    expect(okById(noExec.checks)).toEqual({ engine_model: true, workspace: true, sandbox: false });
  });
  test("an engine that is offline marks engine and model even when the ready check passes", async () => {
    __setCodingReadinessForTests(async () => readinessFrom({ ready: true, first_missing: null }, { availability: "unavailable", cause: "offline" }));
    const r = await (await client.get("/api/code/readiness")).json() as { checks: Checks };
    expect(okById(r.checks).engine_model).toBe(false);
  });
  test("an adult who is not an admin sees which check fails but never the fix detail", async () => {
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    const r = await readWith({ folderWritable: () => false });
    expect(okById(r.checks).workspace).toBe(false);
    expect(r.checks.every((c) => c.line === null)).toBe(true);
    expect(r.line).toContain("Ask an admin");
  });
  test("a teen reads nothing: the same refusal as before, no checks", async () => {
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    __setCodingReadinessForTests(async () => readinessFrom(await codeReady({ ...healthy, folderWritable: () => false }), idle));
    const res = await client.get("/api/code/readiness");
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain("checks");
  });
});
