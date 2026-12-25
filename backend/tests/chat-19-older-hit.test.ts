// CHAT-19: a search hit older than the newest 50 turns of a 120 turn chat can be reached: the search route names its turn,
// and the chat's own turn pages (the real routes, followed by cursor) hold it on the third page.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people, conversationTurns } from "@/db/schema";
import { createConversation } from "@/lib/conversationHistory";
import { nextHlc } from "@/lib/hlc";
import { newConversationTurnId } from "@/lib/id";

beforeEach(() => resetDb());

test("a hit on turn 10 of 120 is named by the search and found by following the turn pages", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const made = createConversation(actor, {});
  if (!made.ok) throw new Error(made.error);
  const chatId = made.value.id;
  const ids: string[] = [];
  const rows = Array.from({ length: 120 }, (_, n) => {
    const id = newConversationTurnId();
    ids.push(id);
    return { id, personId: actor.id, surface: "chat", conversationId: chatId, userText: n === 10 ? "the zanzibar itinerary" : `plain question ${n}`, replyText: `plain answer ${n}`, source: "model", pluginId: null, safetyAction: "allow", safetyFlagged: false, crisisSignal: false, createdAt: new Date(1_700_000_000_000 + n * 10).toISOString(), hlc: nextHlc(), status: "done" };
  });
  for (let i = 0; i < rows.length; i += 100) db.insert(conversationTurns).values(rows.slice(i, i + 100)).run();

  const found = (await (await client.get("/api/conversations/search/chats?q=zanzibar")).json()) as { messages: Array<{ conversation_id: string; turn_id: string; message_id: string }> };
  expect(found.messages).toHaveLength(1);
  expect(found.messages[0]!.conversation_id).toBe(chatId);
  expect(found.messages[0]!.turn_id).toBe(ids[10]!);
  expect(found.messages[0]!.message_id).toBe(`${ids[10]}-user`);

  let query = "limit=50";
  const pages: string[][] = [];
  for (let guard = 0; guard < 5; guard++) {
    const res = await client.get(`/api/conversations/${chatId}/turns?${query}`);
    expect(res.status).toBe(200);
    const page = (await res.json()) as { turns: Array<{ id: string }>; next_cursor: string | null };
    pages.push(page.turns.map((t) => t.id));
    if (!page.next_cursor) break;
    query = `limit=50&before=${encodeURIComponent(page.next_cursor)}`;
  }
  expect(pages.map((p) => p.length)).toEqual([50, 50, 20]);
  expect(pages[0]).not.toContain(ids[10]!);
  expect(pages[2]).toContain(ids[10]!);
});
