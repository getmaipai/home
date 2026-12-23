import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people, memoryRecords } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resolveOrCreateConversation, logTurn, listConversationTurns } from "@/lib/conversationHistory";
import { forgetByIds, remember, supersede } from "@/lib/memory";
import { howDoYouKnowText, isHowDoYouKnow, memoryUsedIdsOf } from "@/lib/memoryUsed";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import type { PersonRow } from "@/types";
import type { MemoryUsedItem, TurnStats, TurnValue } from "@/wire";

// MEM-02: a reply carries the memories it used, and "how do you know that?" answers from the same data.
const SAFE: TurnValue["safety"] = { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() };

beforeEach(() => resetDb());

async function owner(): Promise<{ client: TestClient; actor: PersonRow }> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}

async function member(client: TestClient, role: "child" | "teen" | "adult", displayName: string): Promise<PersonRow> {
  const response = await client.post("/api/people", { displayName, role, ...(role === "adult" ? { secret: "anotherhorse1" } : {}) });
  const { id } = (await response.json()) as { id: string };
  return db.select().from(people).where(eq(people.id, id)).get()!;
}

function save(actor: PersonRow, text: string, extra: Partial<Parameters<typeof remember>[1]> = {}): string {
  const result = remember(actor, { text, category: "fact", tier: "durable", scope: "person", person: actor.id, source: "turn-src", importance: 0.6, skip_dedupe: true, ...extra });
  if (!result.ok) throw new Error(result.error);
  return result.value.id;
}

function turn(actor: PersonRow, id: string, conversationId: string, ids: { profile?: string[]; injected?: string[] }): void {
  const stats = { generations: [], memory: { profile: ids.profile ?? [], injected: (ids.injected ?? []).map((i) => ({ id: i, score: 0.5 })) } } as unknown as TurnStats;
  logTurn(actor, "chat", "what time does the library open", { turn_id: id, conversation_id: conversationId, reply: { text: "At nine." }, source: "model", safety: SAFE, stats } as TurnValue);
}

function conversationOf(actor: PersonRow): string {
  const c = resolveOrCreateConversation(actor, "chat");
  if (!c.ok) throw new Error(c.error);
  return c.value.id;
}

function usedOf(actor: PersonRow, conversationId: string, turnId: string): MemoryUsedItem[] {
  const turns = listConversationTurns(actor, conversationId);
  if (!turns.ok) throw new Error(turns.error);
  return turns.value.find((t) => t.id === turnId)!.memory_used;
}

describe("memory_used on the assistant message", () => {
  test("the ids that reached the prompt arrive with the fact, the person's exact words and the date", async () => {
    const { actor } = await owner();
    const a = save(actor, "Sage likes green tea", { evidence: "I really like green tea" });
    const b = save(actor, "Sage runs on Saturdays", { evidence: "I run every Saturday" });
    const conversationId = conversationOf(actor);
    turn(actor, "t1", conversationId, { profile: [a], injected: [b, a] });
    const used = usedOf(actor, conversationId, "t1");
    expect(used.map((u) => u.id)).toEqual([a, b]);
    const first = used[0]!;
    if ("gone" in first) throw new Error("not gone");
    expect(first.text).toBe("Sage likes green tea");
    expect(first.evidence).toBe("I really like green tea");
    expect(first.learned_at).toBe(db.select().from(memoryRecords).where(eq(memoryRecords.id, a)).get()!.createdAt);
  });

  test("a turn that used nothing has an empty list", async () => {
    const { actor } = await owner();
    const conversationId = conversationOf(actor);
    turn(actor, "t0", conversationId, {});
    expect(usedOf(actor, conversationId, "t0")).toEqual([]);
  });

  test("another person's memory is never listed, not even as gone", async () => {
    const { client, actor } = await owner();
    const other = await member(client, "adult", "Nadia");
    const theirs = save(other, "Nadia is allergic to cats", { evidence: "I am allergic to cats" });
    const mine = save(actor, "Sage likes green tea", { evidence: "I like green tea" });
    const conversationId = conversationOf(actor);
    turn(actor, "t2", conversationId, { injected: [theirs, mine] });
    expect(usedOf(actor, conversationId, "t2").map((u) => u.id)).toEqual([mine]);
  });

  test("a memory forgotten or replaced since shows as gone and never as its text", async () => {
    const { actor } = await owner();
    const forgotten = save(actor, "Sage lives on Elm Street", { evidence: "I live on Elm Street" });
    const replaced = save(actor, "Sage drives a blue car", { evidence: "I drive a blue car" });
    const conversationId = conversationOf(actor);
    turn(actor, "t3", conversationId, { injected: [forgotten, replaced] });
    forgetByIds(actor, [forgotten]);
    const next = supersede(actor, replaced, { text: "Sage drives a red car", category: "fact", tier: "durable", scope: "person", person: actor.id, source: "turn-new", importance: 0.6 } as never);
    expect(next.ok).toBe(true);
    const used = usedOf(actor, conversationId, "t3");
    expect(used).toEqual([{ id: forgotten, gone: true }, { id: replaced, gone: true }]);
    expect(JSON.stringify(used)).not.toMatch(/Elm|blue car/);
  });

  test("a legacy row with no evidence reads null", async () => {
    const { actor } = await owner();
    const legacy = save(actor, "Sage has a dog named Rover");
    const conversationId = conversationOf(actor);
    turn(actor, "t4", conversationId, { injected: [legacy] });
    const first = usedOf(actor, conversationId, "t4")[0]!;
    expect("gone" in first).toBe(false);
    if (!("gone" in first)) expect(first.evidence).toBeNull();
  });

  test("a child never sees a household memory marked for adults, or a parent's own memory", async () => {
    const { client, actor } = await owner();
    const child = await member(client, "child", "Pippa");
    const adultsOnly = save(actor, "The family is saving for a trip", { scope: "household", person: null, child_disclosure: "adult_only", evidence: "we are saving" });
    const childOk = save(actor, "The family has a dog named Rover", { scope: "household", person: null, child_disclosure: "child_ok", evidence: "we have a dog" });
    const parents = save(actor, "Sage likes green tea", { evidence: "I like green tea" });
    const conversationId = conversationOf(child);
    turn(child, "t5", conversationId, { injected: [adultsOnly, childOk, parents] });
    expect(usedOf(child, conversationId, "t5").map((u) => u.id)).toEqual([childOk]);
  });

  test("memoryUsedIdsOf reads old and missing stats safely", () => {
    expect(memoryUsedIdsOf(null)).toEqual([]);
    expect(memoryUsedIdsOf("not json")).toEqual([]);
    expect(memoryUsedIdsOf(JSON.stringify({ memory: { profile: ["a"], injected: [{ id: "b", score: 1 }, { id: "a", score: 1 }] } }))).toEqual(["a", "b"]);
  });
});

describe("how do you know that? (deterministic)", () => {
  test("the exact family is recognized and ordinary questions are not", () => {
    for (const text of ["how do you know that?", "How did you know that", "okay, how do you know this?", "where did you learn that", "how come you know that?"]) expect(isHowDoYouKnow(text)).toBe(true);
    for (const text of ["how do you know when the library opens", "how do you make tea", "tell me how you know Sage"]) expect(isHowDoYouKnow(text)).toBe(false);
  });

  test("with memories it lists each fact with the exact words and date, and a legacy row says Saved on", () => {
    const text = howDoYouKnowText([
      { id: "m1", text: "Sage likes green tea", evidence: "I really like green tea", learned_at: "2026-12-03T10:00:00.000Z" },
      { id: "m2", text: "Sage has a dog named Rover", evidence: null, learned_at: "2026-11-20T10:00:00.000Z" },
      { id: "m3", gone: true },
    ]);
    expect(text).toContain('Sage likes green tea You said: "I really like green tea" on Dec 3, 2026.');
    expect(text).toContain("Sage has a dog named Rover Saved on Nov 20, 2026.");
    expect(text).toContain("forgotten or replaced");
    expect(text).toContain("/memory?ids=m1,m2)");
  });

  test("the turn answers from the previous reply without the model", async () => {
    const { actor } = await owner();
    const tea = save(actor, "Sage likes green tea", { evidence: "I really like green tea" });
    const conversationId = conversationOf(actor);
    turn(actor, "t6", conversationId, { injected: [tea] });
    const asked = await runTurnNext(actor, "chat", "how do you know that?", { conversationId });
    expect(asked.ok).toBe(true);
    if (!asked.ok) return;
    expect(asked.value.source).toBe("command");
    expect(asked.value.reply.text).toContain('You said: "I really like green tea"');
    expect(asked.value.reply.text).toContain(`/memory?ids=${tea}`);
  });

  test("when the last reply used nothing it says so plainly", async () => {
    const { actor } = await owner();
    const conversationId = conversationOf(actor);
    turn(actor, "t7", conversationId, {});
    const asked = await runTurnNext(actor, "chat", "how do you know that?", { conversationId });
    expect(asked.ok).toBe(true);
    if (!asked.ok) return;
    expect(asked.value.source).toBe("command");
    expect(asked.value.reply.text).toMatch(/didn't use anything from memory/);
    expect(asked.value.reply.text).not.toContain("/memory?ids=");
  });

  test("a child asking gets only what the child band may see", async () => {
    const { client, actor } = await owner();
    const child = await member(client, "child", "Pippa");
    const hidden = save(actor, "The family is saving for a trip", { scope: "household", person: null, child_disclosure: "adult_only", evidence: "we are saving" });
    const conversationId = conversationOf(child);
    turn(child, "t8", conversationId, { injected: [hidden] });
    const asked = await runTurnNext(child, "chat", "how do you know that?", { conversationId });
    expect(asked.ok).toBe(true);
    if (!asked.ok) return;
    expect(asked.value.reply.text).toMatch(/didn't use anything from memory/);
    expect(asked.value.reply.text).not.toContain("saving");
  });
});
