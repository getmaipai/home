// MEM-AUDIT-01 (docs/design/memory-audit-and-redesign-2026-10-31.md,
// decision 1): the profile card. The jacket regression's other half
// (decision 9): a store holding an identity fact, a relationship fact
// naming the child and a "this week" state renders a card with the
// identity fact alone.
import { describe, expect, test, beforeEach } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { newMemoryRecordId } from "@/lib/memoryId";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { TestClient } from "./client";
import { remember, PROFILE_SOURCE } from "@/lib/memory";
import { buildProfileCard, renderProfileCard, profileCardRuleLine, isProfileCardCategory, isSavedFactCategory, PROFILE_CARD_MAX_LINES, PROFILE_CARD_MAX_CHARS } from "@/lib/memoryProfile";
import type { PersonRow } from "@/types";

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
});

async function ownerRow(): Promise<PersonRow> {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}

function fact(actor: PersonRow, text: string, category: string, extra: { importance?: number; pinned?: boolean; tier?: "durable" | "episodic"; scope?: "person" | "household"; source?: string; sensitive?: boolean; valid_to?: string; child_disclosure?: "child_ok" | "teen_ok" | "adult_only" } = {}): { id: string; created_at: string } {
  if (category === "instruction") {
    // Decision 2's new category reaches the pinned spec enum with
    // MEM-AUDIT-02 (commons first); the column is free text, so the card
    // reads it today. Written straight into the store, as the judge will.
    const id = newMemoryRecordId("memory");
    const now = new Date().toISOString();
    sqlite
      .query("INSERT INTO memory_records (id, record_kind, text, category, tier, status, scope, person, source, importance, pinned, sensitive, uses, created_at, last_used_at, hlc) VALUES (?, 'memory', ?, 'instruction', 'durable', 'active', 'person', ?, 'test', ?, ?, 0, 0, ?, ?, ?)")
      .run(id, text, actor.id, extra.importance ?? 0.8, extra.pinned ? 1 : 0, now, now, nextHlc());
    return { id, created_at: now };
  }
  const made = remember(actor, { text, category: category as never, tier: extra.tier ?? "durable", scope: extra.scope ?? "person", person: extra.scope === "household" ? null : actor.id, source: extra.source ?? "test", importance: extra.importance ?? 0.7, pinned: extra.pinned ?? false, sensitive: extra.sensitive ?? false, valid_to: extra.valid_to ?? null, child_disclosure: extra.child_disclosure });
  if (!made.ok) throw new Error(`setup failed: ${made.error}`);
  return made.value;
}

describe("buildProfileCard: the jacket case", () => {
  test("a store with an identity fact, a child relationship fact and a this-week state renders the identity fact alone", async () => {
    const actor = await ownerRow();
    const identity = fact(actor, "Sage is a software engineer who works from home", "identity", { importance: 0.9 });
    fact(actor, "Sage's daughter Nova is seven and loves the playground", "relationship", { importance: 0.8 });
    fact(actor, "this week Sage is stressed about a product launch", "state", { importance: 0.6, tier: "episodic" });

    const card = buildProfileCard(actor, new Date());
    expect(card.lines.map((line) => line.id)).toEqual([identity.id]);
    const rendered = renderProfileCard(card);
    expect(rendered).toBe(`Background about Sage. Use it only when it changes your answer, except standing instructions (reply length, tone, format), which always apply; never mention or allude to it otherwise.\n(${identity.created_at.slice(0, 10)}) Sage is a software engineer who works from home`);
    expect(rendered).not.toMatch(/nova|daughter|this week/i);
  });

  test("the rule line names the person and tells the model it is background only", () => {
    expect(profileCardRuleLine("Sage")).toBe("Background about Sage. Use it only when it changes your answer, except standing instructions (reply length, tone, format), which always apply; never mention or allude to it otherwise.");
  });
});

describe("buildProfileCard: membership", () => {
  test("identity and instruction always; a preference only when pinned; other categories only as explicit saves", () => {
    expect(isProfileCardCategory("identity", false)).toBe(true);
    expect(isProfileCardCategory("instruction", false)).toBe(true);
    expect(isProfileCardCategory("preference", true)).toBe(true);
    expect(isProfileCardCategory("preference", false)).toBe(false);
    for (const category of ["relationship", "state", "event", "project", "goal", "person", "place", "thing", "fact"]) {
      expect([category, isProfileCardCategory(category, true)]).toEqual([category, false]);
    }
    // Amendment 2026-12-06: an explicit save carries its own categories
    // onto the card; relationship, person, event and state never do.
    for (const category of ["fact", "preference", "project", "goal", "place", "thing"]) {
      expect([category, isSavedFactCategory(category)]).toEqual([category, true]);
    }
    for (const category of ["relationship", "person", "event", "state"]) {
      expect([category, isSavedFactCategory(category)]).toEqual([category, false]);
    }
  });

  test("a pinned relationship, event, project or goal never enters; a pinned preference and an instruction do", async () => {
    const actor = await ownerRow();
    const instruction = fact(actor, "Sage wants short answers with no bullet lists", "instruction", { importance: 0.8 });
    const pinnedPreference = fact(actor, "Sage takes coffee black", "preference", { importance: 0.5, pinned: true });
    fact(actor, "Sage prefers the window seat", "preference", { importance: 0.9 });
    fact(actor, "Sage's brother Vincent lives in Lisbon", "relationship", { importance: 0.95, pinned: true });
    fact(actor, "Sage is building a garden robot", "project", { importance: 0.95, pinned: true });
    fact(actor, "Sage wants to run a marathon next spring", "goal", { importance: 0.95, pinned: true });
    fact(actor, "Sage's dentist appointment is on Friday", "event", { importance: 0.95, pinned: true });

    const ids = buildProfileCard(actor).lines.map((line) => line.id);
    // Amendment 2026-12-06 order: pinned preferences before instructions.
    expect(ids).toEqual([pinnedPreference.id, instruction.id]);
  });

  test("a legacy profile paragraph (PROFILE_SOURCE) is never a card member, pinned identity or not", async () => {
    const actor = await ownerRow();
    fact(actor, "Sage is a night owl; this week she is tired and her daughter Nova has a cold", "identity", { importance: 0.9, pinned: true, source: PROFILE_SOURCE });
    const own = fact(actor, "Sage is a night owl", "identity", { importance: 0.9 });
    expect(buildProfileCard(actor).lines.map((line) => line.id)).toEqual([own.id]);
  });

  test("only the person's own, active, durable, person-scope, in-date rows; sensitive rows withheld on request", async () => {
    const actor = await ownerRow();
    const other = new TestClient();
    await other.post("/api/people", { displayName: "Marlow", role: "adult" });
    const keep = fact(actor, "Sage is left-handed", "identity");
    fact(actor, "the household is vegetarian", "identity", { scope: "household" });
    fact(actor, "Sage used to be a nurse", "identity", { tier: "episodic" });
    const archived = fact(actor, "Sage is an early riser", "identity");
    db.update(memoryRecords).set({ status: "archived" }).where(eq(memoryRecords.id, archived.id)).run();
    fact(actor, "Sage is on a temporary contract", "identity", { valid_to: "2020-01-01T00:00:00.000Z" });
    const sensitive = fact(actor, "Sage is in recovery", "identity", { sensitive: true });

    expect(buildProfileCard(actor).lines.map((line) => line.id).sort()).toEqual([keep.id, sensitive.id].sort());
    expect(buildProfileCard(actor, new Date(), { withholdSensitive: true }).lines.map((line) => line.id)).toEqual([keep.id]);
  });
});

describe("buildProfileCard: order and budget", () => {
  test("most important first, then newest; at most PROFILE_CARD_MAX_LINES (12)", async () => {
    const actor = await ownerRow();
    expect(PROFILE_CARD_MAX_LINES).toBe(12);
    const ids: string[] = [];
    for (let i = 0; i < 15; i++) ids.push(fact(actor, `Sage fact number ${i}`, "identity", { importance: 0.5 }).id);
    // Fifteen rows at equal importance; give them distinct created_at values, oldest first.
    ids.forEach((id, i) => db.update(memoryRecords).set({ createdAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }).where(eq(memoryRecords.id, id)).run());
    const top = fact(actor, "Sage is the household owner", "identity", { importance: 0.95 });
    db.update(memoryRecords).set({ createdAt: new Date(Date.UTC(2025, 0, 1)).toISOString() }).where(eq(memoryRecords.id, top.id)).run();

    const card = buildProfileCard(actor);
    expect(card.lines.length).toBe(12);
    // The most important first even though it is the oldest, then the newest eleven of the rest.
    expect(card.lines.map((line) => line.id)).toEqual([top.id, ...ids.slice(4).reverse()]);
    // Deterministic: the same store gives the same card.
    expect(buildProfileCard(actor).lines.map((line) => line.id)).toEqual(card.lines.map((line) => line.id));
  });

  test("the fact lines together never pass PROFILE_CARD_MAX_CHARS (700); the least important are dropped to fit", async () => {
    const actor = await ownerRow();
    expect(PROFILE_CARD_MAX_CHARS).toBe(700);
    const long = (n: number) => `Sage ${"really ".repeat(20)}likes thing number ${n}`; // about 160 characters each
    const a = fact(actor, long(1), "identity", { importance: 0.9 });
    const b = fact(actor, long(2), "identity", { importance: 0.8 });
    const c = fact(actor, long(3), "identity", { importance: 0.7 });
    fact(actor, long(4), "identity", { importance: 0.6 });

    const card = buildProfileCard(actor);
    // Three lines at about 178 characters each fit under 700; the fourth does not.
    expect(card.lines.map((line) => line.id)).toEqual([a.id, b.id, c.id]);
    expect(card.lines.map((line) => `(${line.at.slice(0, 10)}) ${line.text}`).join("\n").length).toBeLessThanOrEqual(700);
  });

  test("a person with no standing fact gets an empty card", async () => {
    const actor = await ownerRow();
    fact(actor, "Sage's daughter Nova is seven", "relationship");
    expect(buildProfileCard(actor).lines).toEqual([]);
  });
});

// Amendment 2026-12-06 (docs/design/memory-audit-and-redesign-2026-10-31.md,
// section 7): the card also carries facts the person explicitly saved
// about themselves and their things. A saved fact about another person
// does not enter; the jacket fix keeps working.
describe("buildProfileCard: explicit saves", () => {
  // An explicit save as lib/memoryVoice.ts recognizes it: the Memory
  // page route's own source for a hand-typed or saved memory.
  const savedBy = (actor: PersonRow) => `api:${actor.id}`;

  test("an explicit save of category fact, and a re-stamped project at tier episodic, stand on the card", async () => {
    const actor = await ownerRow();
    const savedFact = fact(actor, "Sage keeps her keys in the blue bowl", "fact", { source: savedBy(actor) });
    const savedProject = fact(actor, "Sage is rebuilding the woodshed", "project", { tier: "episodic", source: savedBy(actor) });
    expect(buildProfileCard(actor).lines.map((line) => line.id).sort()).toEqual([savedFact.id, savedProject.id].sort());
  });

  test("an explicit save of category relationship does not enter; the jacket case still holds", async () => {
    const actor = await ownerRow();
    const savedRelationship = fact(actor, "Sage's daughter Nova is seven and loves the playground", "relationship", { importance: 0.95, source: savedBy(actor) });
    const ids = buildProfileCard(actor).lines.map((line) => line.id);
    expect(ids).not.toContain(savedRelationship.id);
    expect(buildProfileCard(actor).lines).toEqual([]);
  });

  test("twenty explicit saves: at most PROFILE_CARD_MAX_LINES lines, under PROFILE_CARD_MAX_CHARS characters, pinned preference then instruction then identity then saves", async () => {
    const actor = await ownerRow();
    const pinnedPreference = fact(actor, "Sage takes coffee black", "preference", { pinned: true, importance: 0.4, source: savedBy(actor) });
    const instruction = fact(actor, "Sage wants short answers", "instruction", { importance: 0.4 });
    const identity = fact(actor, "Sage works from home", "identity", { importance: 0.4 });
    const saveIds: string[] = [];
    for (let i = 0; i < 20; i++) saveIds.push(fact(actor, `Sage saved thing number ${i}`, "fact", { importance: 0.1 + i * 0.01, source: savedBy(actor) }).id);
    // Distinct created_at values, oldest first, so newest-first order inside the group is checkable.
    saveIds.forEach((id, i) => db.update(memoryRecords).set({ createdAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }).where(eq(memoryRecords.id, id)).run());

    const card = buildProfileCard(actor);
    expect(card.lines.length).toBe(12);
    const rendered = card.lines.map((line) => `(${line.at.slice(0, 10)}) ${line.text}`).join("\n").length;
    expect(rendered).toBeLessThan(700);
    // Group order beats importance (the three standing rows are the least important rows).
    expect(card.lines.slice(0, 3).map((line) => line.id)).toEqual([pinnedPreference.id, instruction.id, identity.id]);
    // Inside the saves group, most important first: the top nine of twenty by importance.
    expect(card.lines.slice(3).map((line) => line.id)).toEqual(saveIds.slice(11).reverse());
  });

  test("a sensitive explicit save is withheld with withholdSensitive; each line keeps its row's child_disclosure", async () => {
    const actor = await ownerRow();
    const plain = fact(actor, "Sage rides the ferry to work", "fact", { source: savedBy(actor), child_disclosure: "child_ok" });
    const sensitive = fact(actor, "Sage is in recovery", "fact", { sensitive: true, source: savedBy(actor), child_disclosure: "adult_only" });

    const all = buildProfileCard(actor);
    expect(all.lines.map((line) => line.id).sort()).toEqual([plain.id, sensitive.id].sort());
    const disclosures = new Map(all.lines.map((line) => [line.id, line.disclosure]));
    expect(disclosures.get(plain.id)).toBe("child_ok");
    expect(disclosures.get(sensitive.id)).toBe("adult_only");

    expect(buildProfileCard(actor, new Date(), { withholdSensitive: true }).lines.map((line) => line.id)).toEqual([plain.id]);
  });
});

describe("buildProfileCard: saves about someone else or not yet judged (memory-r2 D9)", () => {
  test("an explicit save naming another household member stays off the card; one about the speaker stays on", async () => {
    const root = new TestClient();
    await root.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    await root.post("/api/people", { displayName: "Nova", role: "child" });
    const own = fact(actor, "Sage keeps her keys in the blue bowl", "fact", { source: `api:${actor.id}` });
    fact(actor, "my daughter Nova is allergic to peanuts", "fact", { source: `api:${actor.id}` });
    expect(buildProfileCard(actor, new Date()).lines.map((l) => l.id)).toEqual([own.id]);
  });

  test("a save from a turn the judge has not looked at yet is held back, then shown once judged", async () => {
    const actor = await ownerRow();
    sqlite.query("INSERT INTO conversation_turns (id, person_id, surface, user_text, reply_text, source, plugin_id, safety_action, created_at, hlc) VALUES ('turn-d9', ?, 'chat', 'x', 'y', 'plugin', 'remember', 'allow', ?, 'h')").run(actor.id, new Date().toISOString());
    const saved = fact(actor, "Sage keeps bees", "fact", { source: "turn-d9" });
    expect(buildProfileCard(actor, new Date()).lines).toHaveLength(0);
    sqlite.query("UPDATE conversation_turns SET judge_status = 'done' WHERE id = 'turn-d9'").run();
    expect(buildProfileCard(actor, new Date()).lines.map((l) => l.id)).toEqual([saved.id]);
  });
});

describe("standing instructions stand apart on the card (memory-r4 B2)", () => {
  test("an instruction line is flagged and its prompt item is bare and labelled, a fact keeps its date", async () => {
    const { profileItemFor } = await import("@/lib/memoryProfile");
    const instruction = { id: "mem1-aaaaaa", text: "Sage wants answers kept short", at: "2026-12-07T10:00:00.000Z", disclosure: "child_ok" as const, instruction: true };
    const fact = { id: "mem2-bbbbbb", text: "Sage keeps bees", at: "2026-12-07T10:00:00.000Z", disclosure: "child_ok" as const };
    expect(profileItemFor(instruction)).toEqual({ text: "Obey this in every reply, it is a standing instruction from the person: Sage wants answers kept short", standing: true });
    expect(profileItemFor(fact)).toEqual({ text: "Sage keeps bees", at: "2026-12-07T10:00:00.000Z" });
  });

  test("buildProfileCard flags an instruction row", async () => {
    const actor = await ownerRow();
    const row = fact(actor, "Sage wants answers kept short", "instruction", { importance: 0.8 });
    const card = buildProfileCard(actor, new Date());
    expect(card.lines.find((l) => l.id === row.id)?.instruction).toBe(true);
  });
});
