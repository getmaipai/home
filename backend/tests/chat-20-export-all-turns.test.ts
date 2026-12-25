import { describe, expect, test, beforeEach } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, conversations, conversationTurns } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { newConversationTurnId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";

beforeEach(() => resetDb());

// CHAT-20: a long chat exports every turn, not only the newest 500.
describe("chat-20: export of a long chat", () => {
  test("600 turns through the export route are all in the file, oldest first", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const made = resolveOrCreateConversation(person, "chat");
    if (!made.ok) throw new Error(made.error);
    const id = made.value.id;
    db.update(conversations).set({ title: "Long chat", createdAt: "2026-12-20T09:00:00.000Z" }).where(eq(conversations.id, id)).run();
    const start = Date.parse("2026-12-20T09:01:00.000Z");
    let parent: string | null = null;
    for (let i = 1; i <= 600; i++) {
      const turnId = newConversationTurnId();
      db.insert(conversationTurns).values({
        id: turnId, parentTurnId: parent, personId: person.id, surface: "chat", conversationId: id, source: "model", safetyAction: "allow", hlc: nextHlc(),
        userText: `question-${i}-end`, replyText: `answer-${i}-end`, createdAt: new Date(start + i * 1000).toISOString(),
      }).run();
      parent = turnId;
    }
    const res = await client.get(`/api/conversations/${id}/export?format=txt`);
    expect(res.status).toBe(200);
    const text = await res.text();
    for (let i = 1; i <= 600; i++) {
      expect(text).toContain(`question-${i}-end`);
      expect(text).toContain(`answer-${i}-end`);
    }
    expect(text.indexOf("question-1-end")).toBeLessThan(text.indexOf("question-600-end"));
  });
});
