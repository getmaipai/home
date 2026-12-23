import { describe, expect, test, beforeEach } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, conversations, conversationTurns } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { newConversationTurnId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { exportFilename } from "@/lib/conversationExport";

beforeEach(() => resetDb());

async function owner() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  return { client, person };
}

function chatFor(actor: typeof people.$inferSelect, title: string | null = "Packing list") {
  const result = resolveOrCreateConversation(actor, "chat");
  if (!result.ok) throw new Error(result.error);
  db.update(conversations).set({ title, createdAt: "2026-12-20T09:00:00.000Z" }).where(eq(conversations.id, result.value.id)).run();
  return result.value.id;
}

type TurnSeed = Partial<typeof conversationTurns.$inferInsert> & { userText: string; replyText: string; createdAt: string };
function addTurn(person: typeof people.$inferSelect, conversationId: string, seed: TurnSeed) {
  const id = seed.id ?? newConversationTurnId();
  db.insert(conversationTurns).values({ id, personId: person.id, surface: "chat", conversationId, source: "model", safetyAction: "allow", hlc: nextHlc(), ...seed }).run();
  return id;
}

describe("GET /api/conversations/:id/export", () => {
  test("markdown carries the title, each turn as Name: text with its time, sources and attachment names", async () => {
    const { client, person } = await owner();
    const id = chatFor(person);
    addTurn(person, id, {
      userText: "What should I pack?", replyText: "Bring a tent.", createdAt: "2026-12-20T09:01:00.000Z",
      sources: JSON.stringify([{ title: "Camping checklist", url: "https://example.com/camp" }]),
      images: JSON.stringify([{ id: "att-1", name: "site.jpg", width: 10, height: 10, media_type: "image/jpeg" }]),
    });
    const res = await client.get(`/api/conversations/${id}/export?format=md`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="packing-list-2026-12-20.md"');
    const text = await res.text();
    expect(text).toContain("# Packing list");
    expect(text).toContain("**Sage:** What should I pack?");
    expect(text).toContain("2026-12-20T09:01:00.000Z");
    expect(text).toContain("Bring a tent.");
    expect(text).toContain("Camping checklist");
    expect(text).toContain("https://example.com/camp");
    expect(text).toContain("Attachment: site.jpg");
  });

  test("plain text is the default and reads Name: text", async () => {
    const { client, person } = await owner();
    const id = chatFor(person);
    addTurn(person, id, { userText: "Hello", replyText: "Hi there", createdAt: "2026-12-20T09:01:00.000Z" });
    const res = await client.get(`/api/conversations/${id}/export?format=txt`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(res.headers.get("content-disposition")).toContain("packing-list-2026-12-20.txt");
    const text = await res.text();
    expect(text).toContain("Packing list");
    expect(text).toContain("[2026-12-20T09:01:00.000Z] Sage: Hello");
    expect(text).toContain("MaiPai: Hi there");
    expect(text).not.toContain("**");
  });

  test("an unknown format is a 400 with a plain message", async () => {
    const { client, person } = await owner();
    const id = chatFor(person);
    const res = await client.get(`/api/conversations/${id}/export?format=pdf`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/Markdown|text/);
  });

  test("hidden, failed, film and unchosen-branch turns and memory internals are left out", async () => {
    const { client, person } = await owner();
    const id = chatFor(person);
    const first = addTurn(person, id, { userText: "visible question", replyText: "visible answer", createdAt: "2026-12-20T09:01:00.000Z" });
    addTurn(person, id, { userText: "running turn", replyText: "", createdAt: "2026-12-20T09:02:00.000Z", status: "running" });
    addTurn(person, id, { userText: "failed turn", replyText: "", createdAt: "2026-12-20T09:03:00.000Z", status: "failed" });
    addTurn(person, id, { userText: "film turn", replyText: "film reply", createdAt: "2026-12-20T09:04:00.000Z", pluginId: "film" });
    addTurn(person, id, { userText: "second question", replyText: "chosen answer", createdAt: "2026-12-20T09:05:00.000Z", parentTurnId: first, branchChosen: true });
    addTurn(person, id, { userText: "second question", replyText: "discarded answer", createdAt: "2026-12-20T09:06:00.000Z", parentTurnId: first, branchChosen: false, supersedes: null });
    addTurn(person, id, { userText: "x", replyText: "y", createdAt: "2026-12-20T09:07:00.000Z", reasoning: "SECRET REASONING", outcomes: JSON.stringify([{ callId: "c", packageId: "internal_tool", status: "succeeded" }]), parentTurnId: first, branchChosen: false });
    const text = await (await client.get(`/api/conversations/${id}/export?format=txt`)).text();
    expect(text).toContain("visible answer");
    expect(text).toContain("chosen answer");
    for (const hidden of ["running turn", "failed turn", "film turn", "discarded answer", "SECRET REASONING", "internal_tool"]) expect(text).not.toContain(hidden);
  });

  test("a safety refusal is shown as it was", async () => {
    const { client, person } = await owner();
    const id = chatFor(person);
    addTurn(person, id, { userText: "something unsafe", replyText: "I can't help with that.", createdAt: "2026-12-20T09:01:00.000Z", source: "safety_refuse", safetyAction: "refuse", safetyFlagged: true });
    const text = await (await client.get(`/api/conversations/${id}/export?format=md`)).text();
    expect(text).toContain("I can't help with that.");
  });

  test("another person's chat, a deleted chat and an unknown id are all 404", async () => {
    const { client, person } = await owner();
    const mine = chatFor(person);
    const other = await client.post("/api/people", { displayName: "Bramble", role: "child" });
    const { id: otherId } = (await other.json()) as { id: string };
    const kid = db.select().from(people).where(eq(people.id, otherId)).get()!;
    const theirs = chatFor(kid, "Their chat");
    expect((await client.get(`/api/conversations/${theirs}/export?format=md`)).status).toBe(404);
    expect((await client.get("/api/conversations/conv-nope/export?format=md")).status).toBe(404);
    db.update(conversations).set({ status: "deleted" }).where(eq(conversations.id, mine)).run();
    expect((await client.get(`/api/conversations/${mine}/export?format=md`)).status).toBe(404);
  });

  test("a chat over 5 MB is refused with a plain message", async () => {
    const { client, person } = await owner();
    const id = chatFor(person);
    addTurn(person, id, { userText: "x".repeat(5 * 1024 * 1024 + 10), replyText: "ok", createdAt: "2026-12-20T09:01:00.000Z" });
    const res = await client.get(`/api/conversations/${id}/export?format=txt`);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/5 MB/);
  });

  test("signed-out is 401", async () => {
    await owner();
    const res = await new TestClient().get("/api/conversations/conv-x/export?format=md");
    expect(res.status).toBe(401);
  });
});

describe("exportFilename", () => {
  test("slugifies odd titles into a safe name", () => {
    expect(exportFilename('../../etc/passwd"\r\n', "2026-12-20T09:00:00.000Z", "md")).toBe("etc-passwd-2026-12-20.md");
    expect(exportFilename("Ünïcode 🎉 plans", "2026-12-20T09:00:00.000Z", "txt")).toMatch(/^[a-z0-9-]+-2026-12-20\.txt$/);
    expect(exportFilename("", "2026-12-20T09:00:00.000Z", "md")).toBe("chat-2026-12-20.md");
    expect(exportFilename(null, "2026-12-20T09:00:00.000Z", "md")).toBe("chat-2026-12-20.md");
    expect(exportFilename("a".repeat(300), "2026-12-20T09:00:00.000Z", "md").length).toBeLessThanOrEqual(80);
    expect(exportFilename("CON", "2026-12-20T09:00:00.000Z", "md")).not.toMatch(/[\\/:*?"<>|\r\n]/);
  });
});
