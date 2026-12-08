// T1: saved facts never fade. A record the person explicitly asked the
// hub to remember (the `remember` package, "Remember this" off a reply,
// the Memory page) keeps its place in recall instead of being demoted and
// decayed like an unused judge-written record. Setup follows
// tests/memory.test.ts.
import { describe, expect, test, beforeEach } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns, memoryRecords, people } from "@/db/schema";
import { deleteConversationById, resolveOrCreateConversation, runRetention } from "@/lib/conversationHistory";
import { demoteNeverRecalledDurables, remember, runMaintenance } from "@/lib/memory";
import { explicitSaveIds } from "@/lib/memoryVoice";
import { nextHlc } from "@/lib/hlc";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import type { PersonRow } from "@/types";

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
});

async function sage(): Promise<PersonRow> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get();
  if (!row) throw new Error("setup failed: Sage is missing");
  return row;
}

/** One completed turn. `pluginId` names the package that answered it
 * ("remember" for a turn the remember package handled, null for a plain
 * model turn the judge wrote its records under). */
function addTurn(id: string, personId: string, pluginId: string | null): string {
  db.insert(conversationTurns)
    .values({
      id,
      personId,
      surface: "chat",
      userText: "please keep this",
      replyText: "noted",
      source: pluginId ? "plugin" : "model",
      pluginId,
      safetyAction: "allow",
      createdAt: new Date().toISOString(),
      hlc: nextHlc(),
    })
    .run();
  return id;
}

/** Ages a record to `days` old and unused, the state the demote pass and
 * the decay pass act on. */
function makeItOld(id: string, days: number): void {
  const old = new Date(Date.now() - days * 86_400_000).toISOString();
  db.update(memoryRecords).set({ createdAt: old, lastUsedAt: old, uses: 0 }).where(eq(memoryRecords.id, id)).run();
}

function row(id: string) {
  const found = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
  if (!found) throw new Error(`missing memory record ${id}`);
  return found;
}

describe("saved facts never fade", () => {
  test("a fact remembered through the remember package's turn stays active and durable", async () => {
    const sageRow = await sage();
    const turnId = addTurn("turn-remember-1", sageRow.id, "remember");
    const made = remember(sageRow, {
      text: "Nova owns a green bicycle",
      category: "fact",
      tier: "durable",
      scope: "person",
      person: sageRow.id,
      source: turnId,
      importance: 0.5,
    });
    if (!made.ok) throw new Error("setup failed");
    makeItOld(made.value.id, 45);

    expect(explicitSaveIds([{ id: made.value.id, source: turnId }])).toEqual(new Set([made.value.id]));
    expect(demoteNeverRecalledDurables()).toBe(0);
    runMaintenance();
    expect(row(made.value.id)).toMatchObject({ status: "active", tier: "durable", category: "fact" });
  });

  test("an explicit save the judge re-stamped as an episodic project still survives maintenance", async () => {
    const sageRow = await sage();
    const turnId = addTurn("turn-remember-2", sageRow.id, "remember");
    const made = remember(sageRow, {
      text: "Marlow is restoring the boathouse",
      category: "project",
      tier: "episodic",
      scope: "person",
      person: sageRow.id,
      source: turnId,
      importance: 0.5,
    });
    if (!made.ok) throw new Error("setup failed");
    makeItOld(made.value.id, 45);

    demoteNeverRecalledDurables();
    runMaintenance();
    expect(row(made.value.id)).toMatchObject({ status: "active", tier: "episodic", category: "project" });
  });

  test("a memory typed into the Memory page (api source) stays active and durable", async () => {
    const sageRow = await sage();
    const made = remember(sageRow, {
      text: "Sage takes the train on Thursdays",
      category: "fact",
      tier: "durable",
      scope: "person",
      person: sageRow.id,
      source: `api:${sageRow.id}`,
      importance: 0.5,
    });
    if (!made.ok) throw new Error("setup failed");
    makeItOld(made.value.id, 45);

    expect(demoteNeverRecalledDurables()).toBe(0);
    runMaintenance();
    expect(row(made.value.id)).toMatchObject({ status: "active", tier: "durable" });
  });

  test("a memory saved from a reply (saved source) stays active and durable", async () => {
    const sageRow = await sage();
    const turnId = addTurn("turn-saved-1", sageRow.id, null);
    const made = remember(sageRow, {
      text: "Nova wants a telescope for her birthday",
      category: "fact",
      tier: "durable",
      scope: "person",
      person: sageRow.id,
      source: `saved:${turnId}`,
      importance: 0.5,
    });
    if (!made.ok) throw new Error("setup failed");
    makeItOld(made.value.id, 45);

    expect(demoteNeverRecalledDurables()).toBe(0);
    runMaintenance();
    expect(row(made.value.id)).toMatchObject({ status: "active", tier: "durable" });
  });

  test("a judge-written fact of the same age is still demoted", async () => {
    const sageRow = await sage();
    const turnId = addTurn("turn-judge-1", sageRow.id, null);
    const made = remember(sageRow, {
      text: "Marlow left the porch light on",
      category: "fact",
      tier: "durable",
      scope: "person",
      person: sageRow.id,
      source: turnId,
      importance: 0.5,
    });
    if (!made.ok) throw new Error("setup failed");
    makeItOld(made.value.id, 45);

    expect(explicitSaveIds([{ id: made.value.id, source: turnId }])).toEqual(new Set());
    expect(demoteNeverRecalledDurables()).toBe(1);
    expect(row(made.value.id).tier).toBe("episodic");
  });

  test("an explicit save with a past valid_to is still archived by its end date", async () => {
    const sageRow = await sage();
    const turnId = addTurn("turn-remember-3", sageRow.id, "remember");
    const made = remember(sageRow, {
      text: "Nova is staying with Marlow this week",
      category: "fact",
      tier: "durable",
      scope: "person",
      person: sageRow.id,
      source: turnId,
      importance: 0.5,
    });
    if (!made.ok) throw new Error("setup failed");
    makeItOld(made.value.id, 45);
    db.update(memoryRecords).set({ validTo: "2020-01-01" }).where(eq(memoryRecords.id, made.value.id)).run();

    runMaintenance();
    expect(row(made.value.id)).toMatchObject({ status: "archived", archivedReason: "end_date" });
  });

  test("the batched lookup leaves a plain model turn out and needs no per-row queries", async () => {
    const sageRow = await sage();
    const rememberTurn = addTurn("turn-remember-4", sageRow.id, "remember");
    const plainTurn = addTurn("turn-plain-4", sageRow.id, null);
    const ids = explicitSaveIds([
      { id: "mem-save-a-aaaa", source: `package:remember` },
      { id: "mem-save-b-aaaa", source: rememberTurn },
      { id: "mem-save-c-aaaa", source: plainTurn },
      { id: "mem-save-d-aaaa", source: "test" },
    ]);
    expect([...ids].sort()).toEqual(["mem-save-a-aaaa", "mem-save-b-aaaa"]);
  });
});

describe("a saved fact outlives its turn row (memory-r2 D2)", () => {
  async function savedFact(turnId: string) {
    const sageRow = await sage();
    addTurn(turnId, sageRow.id, "remember");
    const made = remember(sageRow, { text: "Nova owns a green bicycle", category: "fact", tier: "durable", scope: "person", person: sageRow.id, source: turnId, importance: 0.5 });
    if (!made.ok) throw new Error("setup failed");
    return { sageRow, id: made.value.id };
  }

  test("retention removing the turn keeps the fact an explicit save", async () => {
    const { id } = await savedFact("turn-r2-retention");
    db.update(conversationTurns).set({ createdAt: new Date(Date.now() - 100 * 86_400_000).toISOString() }).where(eq(conversationTurns.id, "turn-r2-retention")).run();
    makeItOld(id, 100);
    runRetention();
    expect(db.select().from(conversationTurns).where(eq(conversationTurns.id, "turn-r2-retention")).all()).toHaveLength(0);
    expect(explicitSaveIds([{ id, source: row(id).source }])).toEqual(new Set([id]));
    expect(demoteNeverRecalledDurables()).toBe(0);
    runMaintenance();
    expect(row(id).status).toBe("active");
  });

  test("deleting the chat keeps the fact an explicit save", async () => {
    const { sageRow, id } = await savedFact("turn-r2-delete");
    const conv = resolveOrCreateConversation(sageRow, "chat");
    if (!conv.ok) throw new Error("setup failed");
    db.update(conversationTurns).set({ conversationId: conv.value.id }).where(eq(conversationTurns.id, "turn-r2-delete")).run();
    expect(deleteConversationById(sageRow, conv.value.id).ok).toBe(true);
    makeItOld(id, 200);
    expect(explicitSaveIds([{ id, source: row(id).source }])).toEqual(new Set([id]));
    runMaintenance();
    expect(row(id).status).toBe("active");
  });
});

describe("a correction keeps the saved status (memory-r2 D7)", () => {
  test("the judge replacing a saved fact writes the replacement as a save, which does not fade", async () => {
    const sageRow = await sage();
    const old = remember(sageRow, { text: "Sage's favorite tea is green tea", category: "preference", tier: "durable", scope: "person", person: sageRow.id, source: `api:${sageRow.id}`, importance: 0.5 });
    if (!old.ok) throw new Error("setup failed");
    const { supersede } = await import("@/lib/memory");
    const next = supersede(sageRow, old.value.id, { text: "Sage's favorite tea is oolong now", source: "turn-correction-1" });
    if (!next.ok) throw new Error(next.error);
    expect(next.value.created.source).toBe("saved:turn-correction-1");
    makeItOld(next.value.created.id, 200);
    runMaintenance();
    expect(row(next.value.created.id).status).toBe("active");
  });
});

describe("a replacement never lowers a durable row to episodic (memory-r4 audit 8)", () => {
  test("supersede keeps tier durable when asked to write episodic", async () => {
    const sageRow = await sage();
    const old = remember(sageRow, { text: "Sage is allergic to penicillin", category: "fact", tier: "durable", scope: "person", person: sageRow.id, source: `api:${sageRow.id}`, importance: 0.9 });
    if (!old.ok) throw new Error("setup failed");
    const { supersede } = await import("@/lib/memory");
    const next = supersede(sageRow, old.value.id, { text: "Sage has a penicillin allergy", source: "turn-x", tier: "episodic" });
    if (!next.ok) throw new Error(next.error);
    expect(next.value.created.tier).toBe("durable");
  });
});
