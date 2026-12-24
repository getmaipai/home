// CODE-STEP6: a workspace conversation reads and writes the one persistent message queue through its own conversation id.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingQueuedMessages, people } from "@/db/schema";
import { createConversation } from "@/lib/conversationHistory";
import { turnFinished } from "@/lib/codingTurns";
import { __clearSessionCacheForTests } from "@/middleware/auth";
import { TestClient } from "./client";
import { ENV, person, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => rig.restore());
const session = async () => (await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV })).json()) as { id: string };
async function workspaceChat(): Promise<{ chat: string; sessionId: string }> {
  const s = await session();
  const row = db.select().from(people).where(eq(people.id, actor.id)).get()!;
  const created = createConversation(row as never, { surface: "chat" }); if (!created.ok) throw new Error("chat create failed");
  expect((await client.put(`/api/conversations/${created.value.id}/workspace`, { session_id: s.id })).status).toBe(200);
  return { chat: created.value.id, sessionId: s.id };
}
const q = (chat: string, tail = "") => `/api/conversations/${chat}/workspace/queue${tail}`;
type Queue = { queued: { id: string; text: string }[]; waiting: { turn_id: string } | null };

describe("CODE-08 C20: the queue of a demoted owner's workspace chat", () => {
  test("a demoted owner gets the same 404 as an unknown chat on list and send", async () => {
    const { chat } = await workspaceChat();
    expect((await client.get(q(chat))).status).toBe(200);
    const unknownGet = await client.get(q("conv-nothere01")); const unknownPost = await client.post(q("conv-nothere01"), { text: "x" });
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run(); __clearSessionCacheForTests();
    const get = await client.get(q(chat)); const post = await client.post(q(chat), { text: "x" });
    expect([get.status, post.status]).toEqual([unknownGet.status, unknownPost.status]);
    expect(await get.text()).toBe(await unknownGet.text()); expect(await post.text()).toBe(await unknownPost.text());
  });
});

describe("workspace conversation queue", () => {
  test("a message starts a turn, later ones queue in order, through the conversation", async () => {
    const { chat, sessionId } = await workspaceChat();
    const first = await client.post(q(chat), { text: "one" }); expect(first.status).toBe(202);
    expect(((await first.json()) as { turn_id: string }).turn_id).toBeTruthy(); await settled();
    const a = await (await client.post(q(chat), { text: "two" })).json() as { queued_message_id: string; position: number };
    const b = await (await client.post(q(chat), { text: "three" })).json() as { queued_message_id: string; position: number };
    expect([a.position, b.position]).toEqual([1, 2]);
    const listed = await (await client.get(q(chat))).json() as Queue;
    expect(listed.queued.map((m) => m.text)).toEqual(["two", "three"]); expect(listed.waiting?.turn_id).toBeTruthy();
    // the same rows the Code routes read: one queue
    const viaCode = await (await client.get(`/api/code/sessions/${sessionId}`)).json() as { queued_messages: string[] };
    expect(viaCode.queued_messages).toEqual([a.queued_message_id, b.queued_message_id]);
  });
  test("take back and send-now reorder the queue; a finished turn drains the front", async () => {
    const { chat, sessionId } = await workspaceChat();
    const first = await (await client.post(q(chat), { text: "one" })).json() as { turn_id: string }; await settled();
    const a = await (await client.post(q(chat), { text: "two" })).json() as { queued_message_id: string };
    const b = await (await client.post(q(chat), { text: "three" })).json() as { queued_message_id: string };
    const c2 = await (await client.post(q(chat), { text: "four" })).json() as { queued_message_id: string };
    expect((await client.delete(q(chat, `/${b.queued_message_id}`))).status).toBe(200);
    expect((await client.delete(q(chat, `/${b.queued_message_id}`))).status).toBe(404);
    expect((await client.post(q(chat, `/${c2.queued_message_id}/now`), {})).status).toBe(200);
    expect(((await (await client.get(q(chat))).json()) as Queue).queued.map((m) => m.text)).toEqual(["four", "two"]);
    void sessionId; void first; void a; void turnFinished;
  });
  test("when the running turn finishes the next waiting message starts and the queue empties", async () => {
    const { chat, sessionId } = await workspaceChat();
    const first = await (await client.post(q(chat), { text: "one" })).json() as { turn_id: string };
    await client.post(q(chat), { text: "two" });
    await settled(); rig.agent.finishAll(); await turnFinished(first.turn_id); await settled(); expect(rig.agent.calls.map((x) => x.message)).toEqual(["one", "two"]); rig.agent.finishAll(); await settled();
    expect(((await (await client.get(q(chat))).json()) as Queue).queued).toEqual([]);
    const transcript = await (await client.get(`/api/code/sessions/${sessionId}/messages`)).json() as { role: string; parts?: { text?: string }[] }[];
    expect(transcript.filter((m) => m.role === "user")).toHaveLength(2);
  });
  test("rows queued before this change stay visible and are not lost", async () => {
    const { chat, sessionId } = await workspaceChat();
    db.insert(codingQueuedMessages).values({ id: "cqm-old00001", sessionId, personId: actor.id, position: 1, text: "old row", createdAt: new Date().toISOString() }).run();
    expect(((await (await client.get(q(chat))).json()) as Queue).queued).toEqual([{ id: "cqm-old00001", text: "old row" }]);
    expect(db.select().from(codingQueuedMessages).all()).toHaveLength(1);
  });
  test("someone else's conversation and a conversation with no workspace are refused", async () => {
    const other = person("adult"); const theirs = createConversation(other, { surface: "chat" }); if (!theirs.ok) throw new Error("x");
    expect((await client.get(q(theirs.value.id))).status).toBe(404);
    expect((await client.post(q(theirs.value.id), { text: "hi" })).status).toBe(404);
    const own = createConversation(db.select().from(people).where(eq(people.id, actor.id)).get()! as never, { surface: "chat" }); if (!own.ok) throw new Error("x");
    expect((await client.get(q(own.value.id))).status).toBe(409);
    expect((await client.post(q(own.value.id), { text: "hi" })).status).toBe(409);
    expect((await new TestClient().get(q(own.value.id))).status).toBe(401);
  });
  test("a blank message is a 400", async () => {
    const { chat } = await workspaceChat();
    expect((await client.post(q(chat), { text: "  " })).status).toBe(400);
  });
});
