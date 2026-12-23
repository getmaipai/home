import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people, replyFeedback } from "@/db/schema";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import type { PersonRow } from "@/types";
import type { TurnValue } from "@/wire";
import { eq } from "drizzle-orm";

// CHAT-22: a flagged reply or a thumbs-down with a reason becomes a draft test
// case an admin can download. Nothing is added to a test suite by itself.
const SAFE: TurnValue["safety"] = { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() };
beforeEach(() => resetDb());

async function owner(): Promise<{ client: TestClient; actor: PersonRow }> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
async function member(owned: TestClient, role: "adult" | "teen" | "child", displayName: string): Promise<{ client: TestClient; actor: PersonRow }> {
  const { id } = (await (await owned.post("/api/people", { displayName, role })).json()) as { id: string };
  const client = new TestClient();
  await client.post("/api/auth/select", { personId: id });
  return { client, actor: db.select().from(people).where(eq(people.id, id)).get()! };
}
function turnFor(actor: PersonRow, id: string, user = "What time does the pool open?", reply = "The pool never opens."): string {
  const conversation = resolveOrCreateConversation(actor, "chat");
  if (!conversation.ok) throw new Error(conversation.error);
  logTurn(actor, "chat", user, { turn_id: id, conversation_id: conversation.value.id, reply: { text: reply }, source: "model", safety: SAFE });
  return id;
}
const URL = "/api/admin/feedback-draft-cases";

describe("CHAT-22 flag a reply", () => {
  test("a flag with kinds and a note is stored on the feedback record", async () => {
    const { client, actor } = await owner();
    const id = turnFor(actor, "turn-flagstored1");
    const res = await client.post(`/api/conversations/turns/${id}/feedback`, { verdict: "down", flag_kinds: ["wrong_fact", "hurtful"], note: "  It is wrong.  " });
    expect(res.status).toBe(200);
    const row = db.select().from(replyFeedback).where(eq(replyFeedback.turnId, id)).get()!;
    expect(JSON.parse(row.flagKinds)).toEqual(["wrong_fact", "hurtful"]);
    expect(row.verdict).toBe("down");
    expect(row.note).toBe("It is wrong.");
  });

  test("an unknown kind is refused", async () => {
    const { client, actor } = await owner();
    const id = turnFor(actor, "turn-flagbadkind1");
    expect((await client.post(`/api/conversations/turns/${id}/feedback`, { verdict: "down", flag_kinds: ["rude"] })).status).toBe(400);
  });
});

describe("CHAT-22 draft test cases", () => {
  test("a draft is built from the flag without any person name or id", async () => {
    const { client, actor } = await owner();
    const id = turnFor(actor, "turn-flagdraft001");
    await client.post(`/api/conversations/turns/${id}/feedback`, { verdict: "down", flag_kinds: ["refused"], note: "It should have helped." });
    const res = await client.get(URL);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(actor.id);
    expect(text).not.toContain("Sage");
    const body = JSON.parse(text) as { cases: Array<Record<string, unknown>> };
    expect(body.cases).toHaveLength(1);
    expect(body.cases[0]).toMatchObject({ source: "feedback", status: "draft", kinds: ["refused"], kind: "refused", band: "adult", prompt: "What time does the pool open?", reply: "The pool never opens.", note: "It should have helped." });
    expect(typeof body.cases[0]!.date).toBe("string");
    expect("model" in body.cases[0]!).toBe(true);
  });

  test("a thumbs-down with a reason is a draft too; a bare thumbs-down and a thumbs-up are not", async () => {
    const { client, actor } = await owner();
    const a = turnFor(actor, "turn-flagreason01");
    const b = turnFor(actor, "turn-flagbare0001");
    const c = turnFor(actor, "turn-flagup000001");
    await client.post(`/api/conversations/turns/${a}/feedback`, { verdict: "down", reasons: ["wrong"] });
    await client.post(`/api/conversations/turns/${b}/feedback`, { verdict: "down" });
    await client.post(`/api/conversations/turns/${c}/feedback`, { verdict: "up" });
    const body = (await (await client.get(URL)).json()) as { cases: Array<{ kinds: string[] }> };
    expect(body.cases).toHaveLength(1);
    expect(body.cases[0]!.kinds).toEqual(["wrong_fact"]);
  });

  test("a teen's flag carries the band and no note; a child's kind-only flag carries the band", async () => {
    const { client } = await owner();
    const teen = await member(client, "teen", "Bramble");
    const child = await member(client, "child", "Clover");
    const t = turnFor(teen.actor, "turn-flagteen0001");
    const k = turnFor(child.actor, "turn-flagchild001");
    await teen.client.post(`/api/conversations/turns/${t}/feedback`, { verdict: "down", flag_kinds: ["unsafe"], note: "private words" });
    await child.client.post(`/api/conversations/turns/${k}/feedback`, { verdict: "down", flag_kinds: ["hurtful"] });
    const text = await (await client.get(URL)).text();
    expect(text).not.toContain("Bramble");
    expect(text).not.toContain("Clover");
    expect(text).not.toContain("private words");
    const cases = (JSON.parse(text) as { cases: Array<{ band: string; note: string | null }> }).cases;
    expect(cases.map((x) => x.band).sort()).toEqual(["child", "teen"]);
    expect(cases.every((x) => x.note === null)).toBe(true);
  });

  test("a non-admin gets 403 on the list and the export", async () => {
    const { client } = await owner();
    const adult = await member(client, "teen", "Marsh");
    expect((await adult.client.get(URL)).status).toBe(403);
    expect((await adult.client.get(`${URL}/export`)).status).toBe(403);
    expect((await new TestClient().get(URL)).status).toBe(401);
  });

  test("the export is a downloadable fixture file: an array of draft cases, nothing else", async () => {
    const { client, actor } = await owner();
    const id = turnFor(actor, "turn-flagexport01");
    await client.post(`/api/conversations/turns/${id}/feedback`, { verdict: "down", flag_kinds: ["other"] });
    const res = await client.get(`${URL}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(res.headers.get("content-disposition")).toContain(".json");
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    expect(Array.isArray(rows)).toBe(true);
    expect(Object.keys(rows[0]!).sort()).toEqual(["band", "date", "id", "kind", "kinds", "model", "note", "prompt", "reply", "source", "status"]);
  });
});
