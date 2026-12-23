import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, conversationTurns } from "@/db/schema";
import { remember } from "@/lib/memory";
import { logTurn, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { getPersonSettingValue } from "@/lib/settings";
import { listPending } from "@/lib/notifications";
import { judgeTurn } from "@/lib/memoryJudge";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";

// MEM-05, driven through the real memory route: deleting five things the judge learned from chat within a week of saving them
// switches chat saving off for that person, a notice says so, and the setting turns it back on.
let client: TestClient;
let personId = "";

beforeEach(async () => {
  resetDb();
  client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  personId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
});

const actor = () => db.select().from(people).where(eq(people.id, personId)).get()!;
const saving = () => getPersonSettingValue(actor(), "memory.learn_from_chats");

async function learned(text: string) {
  const actor = db.select().from(people).where(eq(people.id, personId)).get()!;
  const turnId = `turn-learn-${crypto.randomUUID()}`;
  const conversation = resolveOrCreateConversation(actor, "chat");
  if (!conversation.ok) throw new Error("conversation setup failed");
  const turn = logTurn(actor, "chat", text, { reply: { text: "I understand." }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  const result = remember(actor, { text, category: "fact", tier: "durable", scope: "person", person: personId, source: turn.id, importance: 0.6 });
  if (!result.ok) throw new Error(result.error);
  return result.value.id;
}
async function forget(ids: string[]) {
  const response = await client.post("/api/memory/batch-forget", { ids });
  expect(response.status, await response.clone().text()).toBe(200);
}

test("five learned deletions switch chat saving off and tell the person; turning it on saves again", async () => {
  const ids = await Promise.all([learned("Sage likes cedar"), learned("Sage keeps bees"), learned("Sage grows mint"), learned("Sage owns a kayak"), learned("Sage reads maps")]);
  expect(saving()).not.toBe(false);
  await forget(ids);
  expect(saving()).toBe(false);
  expect(JSON.stringify(listPending(actor()))).toContain("Memory saving is off because you removed several things it learned.");
  const conversation = resolveOrCreateConversation(actor(), "chat");
  if (!conversation.ok) throw new Error(conversation.error);
  const turn = db.select().from(conversationTurns).where(eq(conversationTurns.personId, personId)).all()[0]!;
  const skipped = await judgeTurn(turn);
  expect(skipped.factsWritten).toBe(0);
  expect((await client.put("/api/settings", { scope: `person:${personId}`, key: "memory.learn_from_chats", value: true })).status).toBe(200);
  expect(saving()).toBe(true);
});

test("four learned deletions, or deleting typed-in memories, leave saving on", async () => {
  const two = await Promise.all([learned("Sage has a cat"), learned("Sage rides trains"), learned("Sage plays oboe"), learned("Sage bakes rye")]);
  await forget(two);
  expect(saving()).not.toBe(false);
  const typed = ["one", "two", "three", "four", "five", "six"].map((word) => {
    const result = remember(actor(), { text: `Typed in by hand: ${word}`, category: "fact", tier: "durable", scope: "person", person: personId, source: "saved:manual", importance: 0.6 });
    if (!result.ok) throw new Error(result.error);
    return result.value.id;
  });
  await forget(typed);
  expect(saving()).not.toBe(false);
});
