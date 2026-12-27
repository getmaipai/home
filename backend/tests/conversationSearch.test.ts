// CHAT-19: search inside chats. GET /api/conversations/search/chats finds the signed-in person's
// own chats (by title) and messages (by body), never another person's, never a deleted chat.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, conversationTurns, people, sessions } from "@/db/schema";
import { conversationsRoutes } from "@/routes/conversations";
import { nextHlc } from "@/lib/hlc";
import { newConversationTurnId } from "@/lib/id";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono();
app.route("/api/conversations", conversationsRoutes);
const now = new Date().toISOString();

function addPerson(id: string, role: string, birthdate?: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test", ...(birthdate ? { birthdate } : {}) } as never).run();
  const token = `token-${id}`;
  db.insert(sessions).values({ id: `session-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex").toString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
function chat(personId: string, id: string, title: string, extra: Partial<typeof conversations.$inferInsert> = {}) {
  db.insert(conversations).values({ id, personId, surface: "chat", title, hlc: nextHlc(), createdAt: now, updatedAt: now, ...extra }).run();
}
let tick = 0;
function turn(personId: string, conversationId: string, userText: string, replyText = "ok", extra: Partial<typeof conversationTurns.$inferInsert> = {}) {
  const id = newConversationTurnId();
  db.insert(conversationTurns).values({ id, personId, surface: "chat", conversationId, userText, replyText, source: "model", safetyAction: "allow", createdAt: new Date(1_700_000_000_000 + tick++ * 1000).toISOString(), hlc: nextHlc(), ...extra }).run();
  return id;
}
async function search(token: string, query: string) {
  const res = await app.request(`http://localhost/api/conversations/search/chats?${query}`, { headers: { cookie: `session=${token}` } });
  return { status: res.status, body: (await res.json()) as { chats: Array<{ id: string; archived: boolean }>; messages: Array<{ conversation_id: string; conversation_title: string | null; archived: boolean; message_id: string; turn_id: string; speaker: string; created_at: string; snippet: Array<{ text: string; match: boolean }> }>; next_offset: number | null } };
}

beforeEach(() => { resetDb(); tick = 0; });
afterEach(() => resetDb());

describe("CHAT-19: GET /api/conversations/search/chats", () => {
  test("fuzzy title match names the word correction while exact titles stay exact-first", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c-typo", "Quarterly budget");
    const { body } = await search(token, "q=budegt");
    expect(body.chats).toEqual([expect.objectContaining({ id: "c-typo", title: "Quarterly budget [read budegt → budget]" })]);
  });

  test("finds the person's own messages with a highlighted snippet, and a chat by its title", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c-trip", "Lisbon trip");
    chat("person-ownerone", "c-other", "Dinner");
    const turnId = turn("person-ownerone", "c-other", "Where can we book a Lisbon hotel?", "Try the old town.");
    const { status, body } = await search(token, "q=lisbon");
    expect(status).toBe(200);
    expect(body.chats.map((c) => c.id)).toEqual(["c-trip"]);
    expect(body.messages).toHaveLength(1);
    const hit = body.messages[0]!;
    expect(hit.conversation_id).toBe("c-other");
    expect(hit.conversation_title).toBe("Dinner");
    expect(hit.turn_id).toBe(turnId);
    expect(hit.message_id).toBe(`${turnId}-user`);
    expect(hit.speaker).toBe("user");
    expect(hit.snippet.filter((s) => s.match).map((s) => s.text.toLowerCase())).toEqual(["lisbon"]);
    expect(hit.snippet.map((s) => s.text).join("")).toContain("book a");
  });

  test("a match in the assistant's reply opens the reply message", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c1", "Garden");
    const turnId = turn("person-ownerone", "c1", "What should I plant?", "Tomatoes grow well in July.");
    const { body } = await search(token, "q=tomatoes");
    expect(body.messages[0]!.message_id).toBe(`${turnId}-reply`);
    expect(body.messages[0]!.speaker).toBe("assistant");
  });

  test("never returns another person's chats or messages", async () => {
    const token = addPerson("person-ownerone", "adult");
    addPerson("person-ownertwo", "adult");
    chat("person-ownertwo", "c-theirs", "Secret plans");
    turn("person-ownertwo", "c-theirs", "the secret recipe is saffron");
    const { body } = await search(token, "q=saffron");
    expect(body.messages).toEqual([]);
    expect((await search(token, "q=secret")).body.chats).toEqual([]);
  });

  test("a deleted chat and a temporary chat never appear", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c-gone", "Gone", { status: "deleted" });
    turn("person-ownerone", "c-gone", "zebra in a deleted chat");
    chat("person-ownerone", "c-temp", "Temp", { mode: "temporary" });
    turn("person-ownerone", "c-temp", "zebra in a temporary chat");
    chat("person-ownerone", "c-live", "Live");
    turn("person-ownerone", "c-live", "zebra in a live chat");
    const { body } = await search(token, "q=zebra");
    expect(body.messages.map((m) => m.conversation_id)).toEqual(["c-live"]);
  });

  test("an archived chat is searchable and flagged archived", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c-old", "Old taxes", { archived: true });
    turn("person-ownerone", "c-old", "remember the deduction for the cabin");
    const { body } = await search(token, "q=deduction");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]!.archived).toBe(true);
    const titled = (await search(token, "q=taxes")).body;
    expect(titled.chats).toEqual([expect.objectContaining({ id: "c-old", archived: true })]);
  });

  test("ignores case and accents, and every word must match", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c1", "Cafe");
    turn("person-ownerone", "c1", "We met at the Café Müller yesterday");
    turn("person-ownerone", "c1", "Only the cafe here");
    expect((await search(token, "q=CAFE%20muller")).body.messages).toHaveLength(1);
    expect((await search(token, "q=caf%C3%A9")).body.messages).toHaveLength(2);
    expect((await search(token, "q=cafe%20nowhere")).body.messages).toEqual([]);
    expect((await search(token, "q=MUL")).body.messages).toEqual([]);
  });

  test("a query shorter than two characters is refused with a plain message", async () => {
    const token = addPerson("person-ownerone", "adult");
    const { status, body } = await search(token, "q=a");
    expect(status).toBe(400);
    expect(JSON.stringify(body)).toContain("two");
  });

  test("results are capped at 30 a page and the next page continues", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c1", "Many");
    for (let i = 0; i < 35; i++) turn("person-ownerone", "c1", `walrus number ${i}`);
    const first = (await search(token, "q=walrus&limit=100")).body;
    expect(first.messages).toHaveLength(30);
    expect(first.next_offset).toBe(30);
    const second = (await search(token, `q=walrus&offset=${first.next_offset}`)).body;
    expect(second.messages).toHaveLength(5);
    expect(second.next_offset).toBeNull();
    expect(new Set([...first.messages, ...second.messages].map((m) => m.turn_id)).size).toBe(35);
    expect(first.messages[0]!.created_at >= first.messages[1]!.created_at).toBe(true);
  });

  test("an edited-away (superseded) turn does not show", async () => {
    const token = addPerson("person-ownerone", "adult");
    chat("person-ownerone", "c1", "Edit");
    const old = turn("person-ownerone", "c1", "original wording about pelicans");
    turn("person-ownerone", "c1", "revised wording about pelicans", "ok", { supersedes: old });
    const { body } = await search(token, "q=pelicans");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]!.snippet.map((s) => s.text).join("")).toContain("revised");
  });

  test("a minor never sees a flagged or crisis turn in results", async () => {
    const year = new Date().getFullYear() - 9;
    const token = addPerson("person-kidone", "child", `${year}-01-01`);
    chat("person-kidone", "c1", "Kid chat");
    turn("person-kidone", "c1", "flagged otter message", "no", { safetyFlagged: true });
    turn("person-kidone", "c1", "crisis otter message", "help", { crisisSignal: true });
    turn("person-kidone", "c1", "refused otter message", "no", { safetyAction: "refuse" });
    turn("person-kidone", "c1", "friendly otter message");
    const { body } = await search(token, "q=otter");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]!.snippet.map((s) => s.text).join("")).toContain("friendly");
  });

  test("signed out gets 401", async () => {
    const res = await app.request("http://localhost/api/conversations/search/chats?q=hello");
    expect(res.status).toBe(401);
  });
});
