// Row 28: a chat's and its project's token use, from the engine counts each turn already stores. Own chats only.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { resetDb } from "./reset-db";
import { child, owner } from "./support/testAuth";
import { db } from "@/db";
import { conversations, conversationTurns } from "@/db/schema";
import { createChatFolder } from "@/lib/chatFolders";
import { createConversation, logTurn } from "@/lib/conversationHistory";
import { newConversationTurnId } from "@/lib/id";
import { runAssistantTool } from "@/lib/assistant/tool";
import type { PersonRow } from "@/types";
import type { TurnValue } from "@/wire";

beforeEach(() => resetDb());

function chat(person: PersonRow, folderId: string | null = null): string {
  const made = createConversation(person, { surface: "chat", folderId });
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
}
function turn(person: PersonRow, conversationId: string, generations: object[]): void {
  const id = newConversationTurnId();
  logTurn(person, "chat", "hello", { reply: { text: "hi" }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, checked_at: new Date().toISOString() }, conversation_id: conversationId, turn_id: id } as unknown as TurnValue);
  db.update(conversationTurns).set({ stats: JSON.stringify({ generations }) }).where(eq(conversationTurns.id, id)).run();
}
const two = [{ prompt_n: 1000, cache_n: 800, predicted_n: 50 }, { prompt_n: 1100, cache_n: 1000, predicted_n: 30 }];

describe("row 28: session usage", () => {
  test("adds up the chat's calls, splits cache reads from new input, and counts the project's chats", async () => {
    const { client, row } = await owner();
    const made = createChatFolder(row, { name: "Garden" });
    if (!made.ok) throw new Error(made.error);
    const first = chat(row, made.value.id); const second = chat(row, made.value.id);
    turn(row, first, two);
    turn(row, second, [{ prompt_n: 10, cache_n: null, predicted_n: 5 }, { prompt_n: null, cache_n: null, predicted_n: null }]);
    const res = await client.get(`/api/conversations/${first}/usage`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      chat: { turns: 1, calls: 2, input_tokens: 300, cache_read_tokens: 1800, output_tokens: 80, total_tokens: 2180, unmeasured_calls: 0 },
      project: { name: "Garden", chats: 2, turns: 2, calls: 4, input_tokens: 310, cache_read_tokens: 1800, output_tokens: 85, total_tokens: 2195, unmeasured_calls: 1 },
    });
  });

  test("another person's chat is not found, for a child and for the other way round", async () => {
    const { client, row } = await owner();
    const kid = await child(client);
    const mine = chat(row); const theirs = chat(kid.row);
    turn(row, mine, two); turn(kid.row, theirs, two);
    expect((await kid.client.get(`/api/conversations/${mine}/usage`)).status).toBe(404);
    expect((await client.get(`/api/conversations/${theirs}/usage`)).status).toBe(404);
    expect((await kid.client.get(`/api/conversations/${theirs}/usage`)).status).toBe(200);
  });

  test("a deleted chat is gone from the figures", async () => {
    const { client, row } = await owner();
    const id = chat(row); turn(row, id, two);
    db.update(conversations).set({ status: "deleted" }).where(eq(conversations.id, id)).run();
    expect((await client.get(`/api/conversations/${id}/usage`)).status).toBe(404);
  });

  test("asked in chat, the assistant tool answers with the real counts and no price", async () => {
    const { row } = await owner();
    const id = chat(row); turn(row, id, two);
    const out = await runAssistantTool({ actor: row, args: { action: "usage" }, callId: "c1", conversationId: id });
    const words = JSON.stringify(out);
    expect(words).toContain("This chat: 2,180 tokens in 2 model calls (300 new input, 1,800 read from cache, 80 output)");
    expect(words).not.toMatch(/\$|price|cost/i);
  });
});
