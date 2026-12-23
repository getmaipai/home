import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { people, memoryJudgeForgets } from "@/db/schema";
import { remember, forgetByIds } from "@/lib/memory";
import { logTurn, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import { listPending } from "@/lib/notifications";
import { quietAutoOffState, QUIET_OFF_MESSAGE } from "@/lib/memoryQuietAutoOff";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import type { PersonRow } from "@/types";

// MEM-05: quiet saving switches itself off, per person, when people keep deleting what it learned:
// 5 or more deleted within 7 days of saving in the last 14 days, and at least half of the quiet-saved facts of that window.
let sageId = "";
let ivyId = "";
const person = (id: string): PersonRow => db.select().from(people).where(eq(people.id, id)).get()!;
const saving = (id: string) => getPersonSettingValue(person(id), "memory.learn_from_chats");
const DAY = 86_400_000;

let client: TestClient;
beforeEach(async () => {
  resetDb();
  client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sageId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
  const now = new Date().toISOString();
  db.insert(people).values({ id: "person-ivyabcdef", displayName: "Ivy", nickname: null, bio: null, accent: null, role: "adult", birthdate: null, avatarSeed: "a", source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:abcdefgh", enabled: true, guestExpiresAt: null, memorializedAt: null } as never).run();
  ivyId = "person-ivyabcdef";
});

let n = 0;
/** A fact the quiet judge saved from a chat turn; `ageDays` back-dates the save. */
function learned(id: string, ageDays = 0): string {
  const actor = person(id);
  const conversation = resolveOrCreateConversation(actor, "chat");
  if (!conversation.ok) throw new Error("conversation setup failed");
  const text = `Fact number ${++n} about a thing`;
  const turn = logTurn(actor, "chat", text, { reply: { text: "Okay." }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: `turn-q-${crypto.randomUUID()}` });
  const result = remember(actor, { text, category: "fact", tier: "durable", scope: "person", person: id, source: turn.id, importance: 0.6 });
  if (!result.ok) throw new Error(result.error);
  if (ageDays > 0) sqlite.query("UPDATE memory_records SET created_at = ? WHERE id = ?").run(new Date(Date.now() - ageDays * DAY).toISOString(), result.value.id);
  return result.value.id;
}
function typed(id: string): string {
  const result = remember(person(id), { text: `Typed by hand ${++n}`, category: "fact", tier: "durable", scope: "person", person: id, source: "saved:manual", importance: 0.6 });
  if (!result.ok) throw new Error(result.error);
  return result.value.id;
}
const forget = (id: string, ids: string[]) => forgetByIds(person(id), ids);
const notices = (id: string) => JSON.stringify(listPending(person(id))).split("Memory saving is off").length - 1;

test("four quick deletions stay below the threshold", () => {
  forget(sageId, Array.from({ length: 4 }, () => learned(sageId)));
  expect(saving(sageId)).not.toBe(false);
  expect(quietAutoOffState(sageId).autoOffAt).toBeNull();
});

test("five quick deletions that are at least half of the window turn it off, with the date and one notice", () => {
  forget(sageId, Array.from({ length: 5 }, () => learned(sageId)));
  expect(saving(sageId)).toBe(false);
  const state = quietAutoOffState(sageId);
  expect(state.autoOffAt).not.toBeNull();
  expect(state.message).toBe(QUIET_OFF_MESSAGE);
  expect(QUIET_OFF_MESSAGE).toBe("Turned off because you kept deleting what I learned. Turn it back on any time.");
  expect(notices(sageId)).toBe(1);
  forget(sageId, [learned(sageId), learned(sageId)]);
  expect(notices(sageId)).toBe(1);
});

test("five deletions among many kept facts are under half, so it stays on", () => {
  for (let i = 0; i < 6; i++) learned(sageId);
  forget(sageId, Array.from({ length: 5 }, () => learned(sageId)));
  expect(saving(sageId)).not.toBe(false);
});

test("explicit remember requests are not counted and still work", () => {
  forget(sageId, Array.from({ length: 6 }, () => typed(sageId)));
  expect(saving(sageId)).not.toBe(false);
  forget(sageId, Array.from({ length: 5 }, () => learned(sageId)));
  expect(saving(sageId)).toBe(false);
  expect(remember(person(sageId), { text: "Please remember I like tea", category: "fact", tier: "durable", scope: "person", person: sageId, source: "saved:manual", importance: 0.6 }).ok).toBe(true);
});

test("deleting facts saved more than 7 days earlier does not count", () => {
  forget(sageId, Array.from({ length: 6 }, () => learned(sageId, 10)));
  expect(saving(sageId)).not.toBe(false);
});

test("people are counted separately", () => {
  forget(sageId, Array.from({ length: 5 }, () => learned(sageId)));
  forget(ivyId, Array.from({ length: 3 }, () => learned(ivyId)));
  expect(saving(sageId)).toBe(false);
  expect(saving(ivyId)).not.toBe(false);
  expect(notices(ivyId)).toBe(0);
});

test("turning it back on resets the window", () => {
  forget(sageId, Array.from({ length: 5 }, () => learned(sageId)));
  expect(saving(sageId)).toBe(false);
  expect(setValue(person(sageId), `person:${sageId}`, "memory.learn_from_chats", true).ok).toBe(true);
  expect(saving(sageId)).toBe(true);
  expect(quietAutoOffState(sageId).autoOffAt).toBeNull();
  forget(sageId, Array.from({ length: 4 }, () => learned(sageId)));
  expect(saving(sageId)).toBe(true);
  forget(sageId, [learned(sageId)]);
  expect(saving(sageId)).toBe(false);
  expect(notices(sageId)).toBe(2);
});

test("the stored rows hold no memory text", () => {
  forget(sageId, [learned(sageId)]);
  const rows = db.select().from(memoryJudgeForgets).where(eq(memoryJudgeForgets.personId, sageId)).all();
  expect(rows.length).toBeGreaterThan(0);
  expect(JSON.stringify(rows)).not.toContain("Fact number");
});

test("the status route tells the caller why saving is off, and only the caller", async () => {
  forget(sageId, Array.from({ length: 5 }, () => learned(sageId)));
  const response = await client.get("/api/memory/quiet-status");
  expect(response.status).toBe(200);
  expect((await response.json() as { message: string }).message).toBe(QUIET_OFF_MESSAGE);
});
