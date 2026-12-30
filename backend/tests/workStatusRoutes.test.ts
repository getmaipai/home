// PREP-31 slice 11: the routes and the live frame: a plan write is one `coding_status` frame, a helper's change one on the parent.
import { afterEach, describe, expect, test } from "bun:test";
import { codingStatusRev } from "@/lib/codingStream";
import { acceptPlan } from "@/lib/codingPlan";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { createTurnHost } from "@/lib/codingBridge";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

function setup() {
  rig = startRig();
  const me = owner();
  const parent = createCodingSession(me, input({ mode: "ask" }));
  const kid = createCodingSession(me, input({ mode: "ask", title: "Helper" }), { parent: { session_id: parent.id, kind: "delegate" } });
  return { me, parent, kid };
}
const one = [{ text: "Find the sort", state: "running" as const }];

describe("the status signal", () => {
  test("a plan write moves the revision once, and a helper's change moves the parent's once", () => {
    const t = setup();
    const before = codingStatusRev(t.parent.id);
    acceptPlan(t.parent.id, one, "acp_plan");
    expect(codingStatusRev(t.parent.id)).toBe(before + 1);
    acceptPlan(t.kid.id, one, "acp_plan");
    expect(codingStatusRev(t.parent.id)).toBe(before + 2);
    updateSession(t.kid.id, { lastActivityAt: new Date().toISOString() });
    expect(codingStatusRev(t.parent.id)).toBe(before + 2);
  });
});

describe("the routes", () => {
  test("the owner reads status, steps and output; a signed-out request and a bad kind read nothing", async () => {
    rig = startRig();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const me = db.select().from(people).get()!;
    const parent = createCodingSession(me, input({ mode: "ask" }));
    acceptPlan(parent.id, one, "acp_plan");
    createTurnHost({ sessionId: parent.id, personId: me.id, signal: new AbortController().signal }).emit({ kind: "command", command: "bun test", exit_code: 0, duration_ms: 1, output: `${"a\n".repeat(15_000)}done` });
    const at = `kind=coding&id=${parent.id}`;
    const status = await (await client.get(`/api/work-status?${at}`)).json() as { tasks: { id: string }[] };
    const steps = await (await client.get(`/api/work-status/steps?${at}&task=${status.tasks[0]!.id}`)).json() as { steps: { full: { id: string } | null; label: string }[] };
    expect(steps.steps[0]!.label).toBe("Ran bun test");
    const page = await (await client.get(`/api/work-status/output?${at}&ref=${steps.steps[0]!.full!.id}`)).json() as { text: string; next_offset: number | null };
    expect(page.text.endsWith("done")).toBe(true);
    expect((await client.get(`/api/work-status?kind=nothing&id=${parent.id}`)).status).toBe(404);
    expect((await client.get(`/api/work-status/output?${at}&ref=cout-none`)).status).toBe(404);
    expect((await new TestClient().get(`/api/work-status?${at}`)).status).toBe(401);
    const view = await (await client.get(`/api/code/sessions/${parent.id}`)).json() as { work_status: { own_progress: unknown } };
    expect(view.work_status.own_progress).toEqual({ done: 0, total: 1 });
  });
});
