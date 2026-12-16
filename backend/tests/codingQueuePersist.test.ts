// W3-H: a restart keeps waiting messages. The queue lives in `coding_queued_messages`, so after `__resetCodingTurnsForTests` (the restart) the session still lists
// what it waits for, a finished turn runs the first of them, Stop clears them, and deleting the session removes the rows.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingQueuedMessages, people } from "@/db/schema";
import { __resetCodingTurnsForTests, activeTurnOf, setCodingRuntime, turnFinished } from "@/lib/codingTurns";
import { TestClient } from "./client";
import { fakeAgent } from "./codingFakes";
import { ENV, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
async function fresh() {
  rig = startRig({ script: async () => {} });
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
afterEach(() => rig?.restore());

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };
type View = { queued: { id: string; text: string }[] };
const view = async (sessionId: string) => (await (await client.get(`/api/code/sessions/${sessionId}`)).json()) as View;
const rowsOf = (sessionId: string) => db.select({ id: codingQueuedMessages.id }).from(codingQueuedMessages).where(eq(codingQueuedMessages.sessionId, sessionId)).all();

describe("a restart keeps waiting messages", () => {
  test("both waiting messages survive the restart, in order", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    const two = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" })).json()) as { queued_message_id: string };
    const three = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "three" })).json()) as { queued_message_id: string };
    // The restart: every turn is forgotten, the database is not.
    __resetCodingTurnsForTests();
    setCodingRuntime({ agent: rig.agent.agent, sandbox: rig.sandbox.sandbox });
    const after = await view(s.id);
    expect(after.queued.map((q) => q.id)).toEqual([two.queued_message_id, three.queued_message_id]);
    expect(after.queued.map((q) => q.text)).toEqual(["two", "three"]);
  });
  test("after a restart a new message joins the back and the first waiting one runs", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" });
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "three" });
    __resetCodingTurnsForTests();
    const next = fakeAgent(); // a new process: nothing from before the restart is still running
    setCodingRuntime({ agent: next.agent, sandbox: rig.sandbox.sandbox });
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "four" });
    await settled();
    expect(next.calls.map((c) => c.message)).toEqual(["two"]);
    expect((await view(s.id)).queued.map((q) => q.text)).toEqual(["three", "four"]);
    // The turn that is now running finishes: the next one in line starts.
    const running = activeTurnOf(s.id)!;
    next.finishAll(); await turnFinished(running); await settled();
    expect(next.calls.map((c) => c.message)).toEqual(["two", "three"]);
    expect(rowsOf(s.id).length).toBe(1);
  });
  test("the person's Stop keeps them", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" });
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "three" });
    expect((await view(s.id)).queued.map((q) => q.text)).toEqual(["two", "three"]);
    await client.post(`/api/code/sessions/${s.id}/stop`);
    await settled();
    expect((await view(s.id)).queued.map((q) => q.text)).toEqual(["two", "three"]);
    expect(rowsOf(s.id).length).toBe(2);
  });
  test("deleting the session removes the rows", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" });
    expect(rowsOf(s.id).length).toBe(1);
    expect((await client.delete(`/api/code/sessions/${s.id}`)).status).toBe(200);
    expect(rowsOf(s.id)).toEqual([]);
  });
});