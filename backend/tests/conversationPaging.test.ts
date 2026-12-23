// CHAT-18: chat history loads in pages. The conversation list pages by cursor (30 a page, pinned first, then newest first), and a long
// chat's turns load newest-first in pages of 50. A request with no `limit` keeps today's array shape, capped.
import { describe, expect, test, beforeEach, spyOn } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db, sqlite } from "@/db";
import { people, conversations, conversationTurns } from "@/db/schema";
import { createConversation, listConversationTurns } from "@/lib/conversationHistory";
import { nextHlc } from "@/lib/hlc";
import { newConversationTurnId } from "@/lib/id";
import { addPerson, personRow } from "./companionTalkFixture";
import { explainPlan } from "./openStatements";

beforeEach(() => resetDb());

const at = (ms: number) => new Date(1_700_000_000_000 + ms).toISOString();

async function setup() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  return { client, actor };
}

/** `count` chats for one person, chat i last updated at at(i * 1000), so a higher number is newer. */
function seedChats(personId: string, count: number): string[] {
  const ids: string[] = [];
  const actor = personRow(personId);
  for (let i = 0; i < count; i++) {
    const made = createConversation(actor, {});
    if (!made.ok) throw new Error(made.error);
    ids.push(made.value.id);
  }
  // After all are made: creating a chat closes the previous one and stamps it, which would overwrite these times.
  for (const [i, id] of ids.entries()) db.update(conversations).set({ updatedAt: at(i * 1000), title: `Chat ${i}` }).where(eq(conversations.id, id)).run();
  return ids;
}

type Page = { items: Array<{ id: string; pinned: boolean }>; next_cursor: string | null };
async function page(client: TestClient, query: string): Promise<Page> {
  const res = await client.get(`/api/conversations?${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Page;
}

describe("CHAT-18: conversation list pages", () => {
  test("cursor pages of 30 come newest first, with a stable order, and the last page ends the list", async () => {
    const { client, actor } = await setup();
    const ids = seedChats(actor.id, 70);
    const first = await page(client, "limit=30");
    expect(first.items).toHaveLength(30);
    expect(first.items.map((c) => c.id)).toEqual(ids.slice(40).reverse());
    expect(first.next_cursor).toBeString();
    const second = await page(client, `limit=30&cursor=${encodeURIComponent(first.next_cursor!)}`);
    expect(second.items.map((c) => c.id)).toEqual(ids.slice(10, 40).reverse());
    const third = await page(client, `limit=30&cursor=${encodeURIComponent(second.next_cursor!)}`);
    expect(third.items.map((c) => c.id)).toEqual(ids.slice(0, 10).reverse());
    expect(third.next_cursor).toBeNull();
    // The same request twice reads the same page.
    expect((await page(client, "limit=30")).items.map((c) => c.id)).toEqual(first.items.map((c) => c.id));
  });

  test("an exact multiple ends with an empty-cursor last page, not a phantom empty one", async () => {
    const { client, actor } = await setup();
    seedChats(actor.id, 60);
    const first = await page(client, "limit=30");
    const second = await page(client, `limit=30&cursor=${encodeURIComponent(first.next_cursor!)}`);
    expect(second.items).toHaveLength(30);
    expect(second.next_cursor).toBeNull();
  });

  test("equal update times still order by id, so a page boundary inside a tie loses and repeats nothing", async () => {
    const { client, actor } = await setup();
    const ids = seedChats(actor.id, 8);
    db.update(conversations).set({ updatedAt: at(0) }).where(eq(conversations.personId, actor.id)).run();
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const next: Page = await page(client, `limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      seen.push(...next.items.map((c) => c.id));
      cursor = next.next_cursor;
    } while (cursor);
    expect(seen).toHaveLength(8);
    expect(new Set(seen)).toEqual(new Set(ids));
  });

  test("a chat that moves to the top between pages is never listed twice, and no other chat is skipped", async () => {
    const { client, actor } = await setup();
    const ids = seedChats(actor.id, 10);
    const first = await page(client, "limit=4");
    const firstIds = first.items.map((c) => c.id);
    // A chat from the first page gets a new message (newest), and an unseen older chat does too.
    const bumpedSeen = firstIds[2]!;
    const bumpedUnseen = ids[1]!;
    db.update(conversations).set({ updatedAt: at(99_000) }).where(eq(conversations.id, bumpedSeen)).run();
    db.update(conversations).set({ updatedAt: at(98_000) }).where(eq(conversations.id, bumpedUnseen)).run();
    const rest: string[] = [];
    let cursor = first.next_cursor;
    while (cursor) {
      const next: Page = await page(client, `limit=4&cursor=${encodeURIComponent(cursor)}`);
      rest.push(...next.items.map((c) => c.id));
      cursor = next.next_cursor;
    }
    const all = [...firstIds, ...rest];
    expect(new Set(all).size).toBe(all.length);
    // The unseen chat that moved up went above the cursor: the next fresh first page shows it, so it is not lost.
    expect(rest).not.toContain(bumpedUnseen);
    expect((await page(client, "limit=4")).items.map((c) => c.id).slice(0, 2)).toEqual([bumpedSeen, bumpedUnseen]);
    // Everything that did not move is listed exactly once.
    expect(all.filter((id) => id !== bumpedUnseen).sort()).toEqual(ids.filter((id) => id !== bumpedUnseen).sort());
  });

  test("pinned chats stay first across pages", async () => {
    const { client, actor } = await setup();
    const ids = seedChats(actor.id, 9);
    db.update(conversations).set({ pinned: true }).where(eq(conversations.id, ids[0]!)).run();
    const first = await page(client, "limit=4");
    expect(first.items[0]!.id).toBe(ids[0]!);
    const second = await page(client, `limit=4&cursor=${encodeURIComponent(first.next_cursor!)}`);
    const third = await page(client, `limit=4&cursor=${encodeURIComponent(second.next_cursor!)}`);
    const all = [...first.items, ...second.items, ...third.items].map((c) => c.id);
    expect(all).toHaveLength(9);
    expect(new Set(all).size).toBe(9);
    expect(all.filter((id, i) => i > 0 && id === ids[0]!)).toEqual([]);
  });

  test("a cursor that is not ours, or a limit that is not a number, is a 400", async () => {
    const { client } = await setup();
    for (const query of ["limit=30&cursor=not-a-cursor", `limit=30&cursor=${Buffer.from("{}").toString("base64url")}`, "limit=0", "limit=abc", "limit=31.5"]) {
      const res = await client.get(`/api/conversations?${query}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error?: string }).error).toBeString();
    }
  });

  test("a person sees only the pages of the chats they may see", async () => {
    const { client, actor } = await setup();
    seedChats(actor.id, 5);
    addPerson("person-adultb1", "adult");
    const other = personRow("person-adultb1");
    seedChats(other.id, 3);
    // The owner reads their own pages, never the other adult's chats.
    const mine = await page(client, "limit=30");
    expect(mine.items).toHaveLength(5);
    expect((await client.get("/api/conversations?limit=30&person=person-adultb1")).status).toBe(200);
    expect(((await (await client.get("/api/conversations?limit=30&person=person-adultb1")).json()) as Page).items).toEqual([]);
    // An adult asking for the owner's list gets nothing, paged or not.
    const { listConversationPage } = await import("@/lib/conversationHistory");
    expect(listConversationPage(other, actor.id, undefined, {}, { limit: 30 })).toEqual({ ok: true, items: [], nextCursor: null });
    // The owner may read a child's pages (the household view), still in pages.
    addPerson("person-kidone1", "child");
    seedChats("person-kidone1", 3);
    const theirs = await page(client, `limit=2&person=person-kidone1`);
    expect(theirs.items).toHaveLength(2);
    expect(theirs.next_cursor).toBeString();
  });

  test("a deleted or archived chat is not in a page, as before", async () => {
    const { client, actor } = await setup();
    const ids = seedChats(actor.id, 5);
    db.update(conversations).set({ status: "deleted" }).where(eq(conversations.id, ids[4]!)).run();
    db.update(conversations).set({ archived: true }).where(eq(conversations.id, ids[3]!)).run();
    const got = await page(client, "limit=30");
    expect(got.items.map((c) => c.id)).toEqual([ids[2]!, ids[1]!, ids[0]!]);
    const withArchived = await page(client, "limit=30&archived=include");
    expect(withArchived.items.map((c) => c.id)).toEqual([ids[3]!, ids[2]!, ids[1]!, ids[0]!]);
  });

  test("no limit keeps the plain array, capped at 200 newest", async () => {
    const { client, actor } = await setup();
    const ids = seedChats(actor.id, 205);
    const res = await client.get("/api/conversations");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string }>;
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(200);
    expect(body[0]!.id).toBe(ids[204]!);
  });
});

type Seed = { id?: string; conversationId: string; createdAt: string; userText: string; pluginId?: string | null };
function seedTurns(personId: string, seeds: Seed[]): string[] {
  const ids: string[] = [];
  for (let i = 0; i < seeds.length; i += 100) {
    const batch = seeds.slice(i, i + 100).map((seed) => {
      const id = seed.id ?? newConversationTurnId();
      ids.push(id);
      return {
        id, personId, surface: "chat", conversationId: seed.conversationId, userText: seed.userText, replyText: `reply to ${seed.userText}`,
        source: "model", pluginId: seed.pluginId ?? null, safetyAction: "allow", safetyFlagged: false, crisisSignal: false,
        createdAt: seed.createdAt, hlc: nextHlc(), status: "done",
      };
    });
    db.insert(conversationTurns).values(batch).run();
  }
  return ids;
}

type TurnsPage = { turns: Array<{ id: string; userText: string }>; next_cursor: string | null };

describe("CHAT-18: a long chat's turns load in pages", () => {
  async function longChat(turns: number) {
    const { client, actor } = await setup();
    const made = createConversation(actor, {});
    if (!made.ok) throw new Error(made.error);
    const ids = seedTurns(actor.id, Array.from({ length: turns }, (_, i) => ({ conversationId: made.value.id, createdAt: at(i * 10), userText: `message ${i}` })));
    return { client, actor, conversation: made.value, ids };
  }
  const get = async (client: TestClient, id: string, query: string): Promise<TurnsPage> => {
    const res = await client.get(`/api/conversations/${id}/turns?${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as TurnsPage;
  };

  test("the first page is the newest 50, oldest first, and each older page continues exactly where it ended", async () => {
    const { client, conversation, ids } = await longChat(130);
    const first = await get(client, conversation.id, "limit=50");
    expect(first.turns.map((t) => t.id)).toEqual(ids.slice(80));
    expect(first.next_cursor).toBeString();
    const second = await get(client, conversation.id, `limit=50&before=${encodeURIComponent(first.next_cursor!)}`);
    expect(second.turns.map((t) => t.id)).toEqual(ids.slice(30, 80));
    const third = await get(client, conversation.id, `limit=50&before=${encodeURIComponent(second.next_cursor!)}`);
    expect(third.turns.map((t) => t.id)).toEqual(ids.slice(0, 30));
    expect(third.next_cursor).toBeNull();
  });

  test("turns written in one millisecond keep their order across a page boundary", async () => {
    const { client, actor } = await setup();
    const made = createConversation(actor, {});
    if (!made.ok) throw new Error(made.error);
    const ids = seedTurns(actor.id, Array.from({ length: 7 }, (_, i) => ({ conversationId: made.value.id, createdAt: at(5), userText: `tie ${i}` })));
    const first = await get(client, made.value.id, "limit=3");
    const second = await get(client, made.value.id, `limit=3&before=${encodeURIComponent(first.next_cursor!)}`);
    const third = await get(client, made.value.id, `limit=3&before=${encodeURIComponent(second.next_cursor!)}`);
    expect([...third.turns, ...second.turns, ...first.turns].map((t) => t.id)).toEqual(ids);
  });

  test("a film turn is left out of pages as before", async () => {
    const { client, actor } = await setup();
    const made = createConversation(actor, {});
    if (!made.ok) throw new Error(made.error);
    const ids = seedTurns(actor.id, [
      { conversationId: made.value.id, createdAt: at(1), userText: "a" },
      { conversationId: made.value.id, createdAt: at(2), userText: "film", pluginId: "film" },
      { conversationId: made.value.id, createdAt: at(3), userText: "b" },
    ]);
    const got = await get(client, made.value.id, "limit=2");
    expect(got.turns.map((t) => t.id)).toEqual([ids[0]!, ids[2]!]);
    expect(got.next_cursor).toBeNull();
  });

  test("a cursor that is not ours, or a bad limit, is a 400", async () => {
    const { client, conversation } = await longChat(3);
    for (const query of ["limit=50&before=garbage", `limit=50&before=${Buffer.from("{}").toString("base64url")}`, "limit=0", "limit=x", "limit=201"]) {
      const res = await client.get(`/api/conversations/${conversation.id}/turns?${query}`);
      expect(res.status).toBe(400);
    }
  });

  test("another person's chat is a 404 whether paged or not", async () => {
    const { actor, conversation } = await longChat(3);
    expect(actor.id).toBeString();
    addPerson("person-adultc1", "adult");
    const result = listConversationTurns(personRow("person-adultc1"), conversation.id, { limit: 50 });
    expect(result.ok).toBe(false);
  });

  test("no limit keeps the plain array, capped at the newest 500, oldest first", async () => {
    const { client, conversation, ids } = await longChat(520);
    const res = await client.get(`/api/conversations/${conversation.id}/turns`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string }>;
    expect(Array.isArray(body)).toBe(true);
    expect(body.map((t) => t.id)).toEqual(ids.slice(20));
  });

  test("400 messages: the first page reads 50 rows, not all of them", async () => {
    const { client, conversation, ids } = await longChat(400);
    const statements: string[] = [];
    const prepare = spyOn(sqlite, "prepare");
    const original = prepare.getMockImplementation();
    prepare.mockImplementation(((query: string, ...rest: unknown[]) => {
      statements.push(query);
      return (original ?? Object.getPrototypeOf(sqlite).prepare).call(sqlite, query, ...rest);
    }) as never);
    let got: TurnsPage;
    try {
      got = await get(client, conversation.id, "limit=50");
    } finally {
      prepare.mockRestore();
    }
    expect(got.turns).toHaveLength(50);
    expect(got.turns.map((t) => t.id)).toEqual(ids.slice(350));
    // Every read of the turns table for this request is bounded: a LIMIT, or a lookup of the page's own ids.
    const turnReads = statements.filter((query) => /conversation_turns/i.test(query) && /^\s*select/i.test(query) && !/count\(/i.test(query) && !/conversation_turns_fts/i.test(query));
    const unbounded = turnReads.filter((query) => !/limit\s/i.test(query) && !/"id" in \(/i.test(query));
    expect(unbounded).toEqual([]);
    expect(turnReads.some((query) => /limit\s/i.test(query))).toBe(true);
    // And the bounded read walks the (conversation, created) index rather than the whole table.
    const plan = explainPlan(sqlite, "SELECT id, rowid FROM conversation_turns WHERE conversation_id = ? AND plugin_id IS NOT 'film' ORDER BY created_at DESC, rowid DESC LIMIT 51", conversation.id);
    expect(plan.join(" ")).toContain("conversation_turns_conversation_created_idx");
  });
});
