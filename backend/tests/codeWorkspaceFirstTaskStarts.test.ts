// Starting a workspace from chat runs the first message: it does not sit in the queue with the session idle.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingQueuedMessages, people } from "@/db/schema";
import { createConversation } from "@/lib/conversationHistory";
import { TestClient } from "./client";
import { setValue } from "@/lib/settings";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import * as readiness from "@/lib/codingReadiness";
import { ENV, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient;
beforeEach(async () => { rig = startRig(); client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" }); });
afterEach(() => rig.restore());

describe("the first task of a workspace started from chat", () => {
  test("POST /workspace/create starts a turn for the first task and empties the queue", async () => {
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const created = createConversation(sage as never, { surface: "chat" }); if (!created.ok) throw new Error("chat create failed");
    const res = await client.post(`/api/conversations/${created.value.id}/workspace/create`, { session: { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV }, first_task: "fix the thermostat" });
    expect(res.status).toBe(201);
    await settled();
    expect(rig.agent.calls.map((call) => call.message)).toEqual(["fix the thermostat"]);
    expect(db.select().from(codingQueuedMessages).all()).toHaveLength(0);
  });
  test("an outside agent's workspace does not wait for the local coder's readiness", async () => {
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    setValue(sage as never, `person:${sage.id}`, "coding.person.outside_workers", ["codex"]);
    setOutsideCredentialCheck(() => true);
    const notReady = spyOn(readiness, "codingReadiness").mockResolvedValue({ ready: false, first_unmet: "bench" } as never);
    const created = createConversation(sage as never, { surface: "chat" }); if (!created.ok) throw new Error("chat create failed");
    const res = await client.post(`/api/conversations/${created.value.id}/workspace/create`, { session: { title: "Fix it", worker: "codex", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV }, first_task: "fix the thermostat" });
    expect(await res.json()).toMatchObject({ coding_session_id: expect.any(String) });
    setOutsideCredentialCheck(null); notReady.mockRestore();
    await settled();
  });
  test("PREP-40: a workspace can be made with no first task, so a message with attachments is sent once, afterwards", async () => {
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    setValue(sage as never, `person:${sage.id}`, "coding.person.outside_workers", ["codex"]);
    setOutsideCredentialCheck(() => true);
    const created = createConversation(sage as never, { surface: "chat" }); if (!created.ok) throw new Error("chat create failed");
    const res = await client.post(`/api/conversations/${created.value.id}/workspace/create`, { session: { title: "Fix it", worker: "codex", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "ask" } });
    expect(res.status).toBe(201);
    await settled();
    expect(rig.agent.calls).toHaveLength(0);
    expect(db.select().from(codingQueuedMessages).all()).toHaveLength(0);
  });
});
