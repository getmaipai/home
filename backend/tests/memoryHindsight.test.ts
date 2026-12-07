import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversationTurns, memoryRecords, people } from "@/db/schema";
import { judgeStatusAtInsert } from "@/lib/turnShared";
import { classifyTurnSignal } from "@/lib/turnSignal";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { judgeTurn, runHindsightBatch } from "@/lib/memoryJudge";
import { remember } from "@/lib/memory";
import { acquireTurnLease, __resetTurnActivityForTests } from "@/lib/turnActivity";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import type { PersonRow } from "@/types";
import type { TurnValue } from "@/wire";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { startStackFixture } from "./stackFixture";
import { useDefaultScriptedStack } from "./stackFixture";

let fixture: ReturnType<typeof startStackFixture> | null = null;

beforeEach(() => {
  resetDb();
  __resetTurnActivityForTests();
  __resetThrottleForTests();
  useDefaultScriptedStack();
});

afterEach(() => {
  fixture?.stop();
  fixture = null;
  __resetStackEngineForTests();
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
  delete process.env.MAIPAI_BACKGROUND_URL;
});

async function owner(): Promise<{ client: TestClient; actor: PersonRow }> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Marlow", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Marlow")).get()!;
  return { client, actor };
}

function makeTurn(actor: PersonRow, userText = "I hate anchovies", surface: "chat" | "robot" = "chat", initiallyPending = false) {
  const conv = resolveOrCreateConversation(actor, surface);
  if (!conv.ok) throw new Error("setup failed");
  const turnId = `hindsight-${Math.random().toString(36).slice(2, 12)}`;
  const signal = classifyTurnSignal({ text: userText, ageBand: "adult" });
  const value: TurnValue = { reply: { text: "Noted." }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conv.value.id, turn_id: turnId };
  logTurn(actor, surface, userText, value, {
    signal,
    judgeStatus: judgeStatusAtInsert(value, signal, userText),
    speakerEvidence: surface === "robot" ? null : undefined,
  });
  const turn = db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get()!;
  sqlite.query("UPDATE conversation_turns SET judge_status = ?, created_at = ?, judge_attempts = ? WHERE id = ?")
    .run(initiallyPending ? null : "done", new Date(Date.now() - 20 * 60 * 1000).toISOString(), initiallyPending ? 0 : 2, turnId);
  return db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get()!;
}

async function withScriptedChat(reply: (schemaName: string | undefined, request: ChatCompletionRequest) => unknown, fn: () => Promise<void>) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const embeddings = startStubLlmServer(0);
  fixture = startStackFixture({
    "POST /v1/chat/completions": async (req) => {
      const request = await req.json() as ChatCompletionRequest;
      const schemaName = request.response_format?.type === "json_schema" ? request.response_format.json_schema.name : undefined;
      const result = await reply(schemaName, request);
      const value = result ?? (schemaName === "memory_extraction" ? { facts: [] } : schemaName === "memory_dedupe" ? { action: "ADD" } : { text: "" });
      return Response.json({ model: "scripted-chat", choices: [{ message: { role: "assistant", content: JSON.stringify(value) } }] });
    },
    "POST /v1/embeddings": async (req) => fetch(`${embeddings.url}/v1/embeddings`, { method: "POST", headers: req.headers, body: await req.arrayBuffer() }),
  });
  __setStackClientForTests(fixture.client);
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  try { await fn(); } finally { await embeddings.stop(); }
}

function hindsightMarker(turnId: string): string | null {
  const row = sqlite.query<{ value: string | null }, [string]>("SELECT json_extract(stats, '$.memory_hindsight_at') AS value FROM conversation_turns WHERE id = ?").get(turnId);
  return row?.value ?? null;
}

describe("runHindsightBatch", () => {
  test("reviews a done adult turn with chat and writes source provenance without changing judge counters", async () => {
    const { actor } = await owner();
    const turn = makeTurn(actor, "I hate anchovies", "chat", true);
    await withScriptedChat((schema) => schema === "memory_extraction" ? { facts: [] } : undefined, async () => {
      expect((await judgeTurn(turn)).factsWritten).toBe(0);
    });
    const judgedTurn = db.select().from(conversationTurns).where(eq(conversationTurns.id, turn.id)).get()!;
    expect(judgedTurn.judgeStatus).toBe("done");
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.source, turn.id)).all()).toHaveLength(0);
    let calls = 0;
    await withScriptedChat((schema, request) => {
      if (schema !== "memory_extraction") return undefined;
      calls++;
      expect(request.model).toBe("chat");
      return { facts: [{ text: "Marlow dislikes anchovies", category: "preference", scope: "person", importance: 0.7 }] };
    }, async () => {
      const result = await runHindsightBatch();
      expect(result).toEqual({ processed: 1, factsWritten: 1 });
      expect(calls).toBe(1);
      const rows = db.select().from(memoryRecords).where(eq(memoryRecords.source, turn.id)).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.text).toBe("Marlow dislikes anchovies");
      expect(hindsightMarker(turn.id)).toBeTruthy();
      const after = db.select().from(conversationTurns).where(eq(conversationTurns.id, turn.id)).get()!;
      expect([after.judgeStatus, after.judgeAttempts]).toEqual(["done", 0]);
      await runHindsightBatch();
      expect(calls).toBe(1);
      const repeated = db.select().from(conversationTurns).where(eq(conversationTurns.id, turn.id)).get()!;
      expect([repeated.judgeStatus, repeated.judgeAttempts]).toEqual(["done", 0]);
    });
  });

  test("an extracted fact equal to an existing memory is not written twice", async () => {
    const { actor } = await owner();
    const turn = makeTurn(actor);
    const existing = remember(actor, { text: "Marlow dislikes anchovies", category: "preference", tier: "durable", scope: "person", person: actor.id, source: "manual", importance: 0.7 });
    expect(existing.ok).toBe(true);
    await withScriptedChat((schema) => schema === "memory_extraction" ? { facts: [{ text: "Marlow dislikes anchovies", category: "preference", scope: "person", importance: 0.7 }] } : { action: "ADD" }, async () => {
      const result = await runHindsightBatch();
      expect(result.factsWritten).toBe(0);
      expect(db.select().from(memoryRecords).all()).toHaveLength(1);
    });
    expect(hindsightMarker(turn.id)).toBeTruthy();
  });

  test("does no work during an active turn or while the conversation is recent", async () => {
    const { actor } = await owner();
    const activeTurn = makeTurn(actor);
    const lease = acquireTurnLease();
    lease.engage();
    try {
      expect(await runHindsightBatch()).toEqual({ processed: 0, factsWritten: 0 });
      expect(hindsightMarker(activeTurn.id)).toBeNull();
    } finally { lease.release(); }

    const recentTurn = makeTurn(actor, "I love green tea");
    sqlite.query("UPDATE conversation_turns SET created_at = ? WHERE id = ?").run(new Date().toISOString(), recentTurn.id);
    let calls = 0;
    await withScriptedChat(() => { calls++; return { facts: [] }; }, async () => {
      expect(await runHindsightBatch()).toEqual({ processed: 0, factsWritten: 0 });
      expect(calls).toBe(0);
      expect(hindsightMarker(recentTurn.id)).toBeNull();
    });
  });

  test("marks minor-speaker and teen turns without calling the model", async () => {
    const { client, actor } = await owner();
    const minor = makeTurn(actor, "I love green tea");
    sqlite.query("UPDATE conversation_turns SET minor_speaker = 1 WHERE id = ?").run(minor.id);
    const teenResponse = await client.post("/api/people", { displayName: "Nova", role: "teen" });
    const teenValue = await teenResponse.json() as { id: string };
    const teen = db.select().from(people).where(eq(people.id, teenValue.id)).get()!;
    const teenTurn = makeTurn(teen, "I love green tea");
    sqlite.query("UPDATE conversation_turns SET minor_speaker = 0 WHERE id = ?").run(teenTurn.id);
    let calls = 0;
    await withScriptedChat(() => { calls++; return { facts: [] }; }, async () => {
      const result = await runHindsightBatch();
      expect(result).toEqual({ processed: 1, factsWritten: 0 });
      expect(calls).toBe(0);
      expect(db.select().from(memoryRecords).all()).toHaveLength(0);
      expect(hindsightMarker(minor.id)).toBeNull();
      expect(hindsightMarker(teenTurn.id)).toBeTruthy();
    });
  });

  test("an unidentified robot turn writes nothing", async () => {
    const { actor } = await owner();
    const turn = makeTurn(actor, "I hate anchovies", "robot");
    let calls = 0;
    await withScriptedChat(() => { calls++; return { facts: [{ text: "Marlow dislikes anchovies", category: "preference", scope: "person", importance: 0.7 }] }; }, async () => {
      const result = await runHindsightBatch();
      expect(result).toEqual({ processed: 1, factsWritten: 0 });
      expect(calls).toBe(0);
      expect(db.select().from(memoryRecords).all()).toHaveLength(0);
      expect(hindsightMarker(turn.id)).toBeTruthy();
    });
  });
});

describe("hindsight keeps the first pass and the person's last word (memory-r2 D14, D6, D13)", () => {
  test("a new fact from the second look does not retire the first pass's facts", async () => {
    const { actor } = await owner();
    const turn = makeTurn(actor, "Marlow dislikes anchovies and Marlow plays the cello and Marlow wants short answers", "chat", true);
    const first = [
      { text: "Marlow dislikes anchovies", category: "preference", scope: "person", importance: 0.7 },
      { text: "Marlow plays the cello", category: "fact", scope: "person", importance: 0.7 },
    ];
    await withScriptedChat((schema) => schema === "memory_extraction" ? { facts: first } : { action: "ADD" }, async () => {
      expect((await judgeTurn(turn)).factsWritten).toBe(2);
    });
    await withScriptedChat((schema) => schema === "memory_extraction"
      ? { facts: [...first, { text: "Marlow wants short answers", category: "instruction", scope: "person", importance: 0.8 }] } : { action: "ADD" }, async () => {
      await runHindsightBatch();
    });
    const active = db.select().from(memoryRecords).where(eq(memoryRecords.status, "active")).all().map((r) => r.text).sort();
    expect(active).toContain("Marlow dislikes anchovies");
    expect(active).toContain("Marlow plays the cello");
    expect(active).toContain("Marlow wants short answers");
  });

  test("a fact the person forgot is not written again", async () => {
    const { actor } = await owner();
    const turn = makeTurn(actor, "My truck is a 2019 Rivian R1T", "chat", true);
    const fact = { facts: [{ text: "My truck is a 2019 Rivian R1T", category: "fact", scope: "person", importance: 0.7 }] };
    await withScriptedChat((schema) => schema === "memory_extraction" ? fact : { action: "ADD" }, async () => { await judgeTurn(turn); });
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.source, turn.id)).get()!;
    const { forgetByIds } = await import("@/lib/memory");
    forgetByIds(actor, [row.id]);
    await withScriptedChat((schema) => schema === "memory_extraction" ? fact : { action: "ADD" }, async () => { await runHindsightBatch(); });
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.status, "active")).all()).toHaveLength(0);
  });

  test("a fact the person archived is not written again", async () => {
    const { actor } = await owner();
    const turn = makeTurn(actor, "My truck is a 2019 Rivian R1T", "chat", true);
    const fact = { facts: [{ text: "My truck is a 2019 Rivian R1T", category: "fact", scope: "person", importance: 0.7 }] };
    await withScriptedChat((schema) => schema === "memory_extraction" ? fact : { action: "ADD" }, async () => { await judgeTurn(turn); });
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.source, turn.id)).get()!;
    const { archive } = await import("@/lib/memory");
    expect(archive(actor, row.id).ok).toBe(true);
    await withScriptedChat((schema) => schema === "memory_extraction" ? fact : { action: "ADD" }, async () => { await runHindsightBatch(); });
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.status, "active")).all()).toHaveLength(0);
  });

  test("a fact the person edited is not restored beside the edit", async () => {
    const { actor } = await owner();
    const turn = makeTurn(actor, "My truck is a 2019 Rivian R1T", "chat", true);
    const fact = { facts: [{ text: "My truck is a 2019 Rivian R1T", category: "fact", scope: "person", importance: 0.7 }] };
    await withScriptedChat((schema) => schema === "memory_extraction" ? fact : { action: "ADD" }, async () => { await judgeTurn(turn); });
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.source, turn.id)).get()!;
    const { supersede } = await import("@/lib/memory");
    expect(supersede(actor, row.id, { text: "My truck is a 2022 Ford F-150 Lightning", source: `api:${actor.id}` }).ok).toBe(true);
    await withScriptedChat((schema) => schema === "memory_extraction" ? fact : { action: "ADD" }, async () => { await runHindsightBatch(); });
    const active = db.select().from(memoryRecords).where(eq(memoryRecords.status, "active")).all();
    expect(active.map((r) => r.text)).toEqual(["My truck is a 2022 Ford F-150 Lightning"]);
  });
});

describe("persistsOverTurn (memory-r2 D6)", () => {
  test("a person's edit or save made after the turn is not rewritten from it", async () => {
    const { persistsOverTurn } = await import("@/lib/memoryJudge");
    expect(persistsOverTurn({ source: "api:person-1", createdAt: "2026-12-07T10:00:00.000Z" }, "2026-12-07T09:00:00.000Z")).toBe(true);
    expect(persistsOverTurn({ source: "saved:turn-1", createdAt: "2026-12-07T10:00:00.000Z" }, "2026-12-07T09:00:00.000Z")).toBe(true);
    expect(persistsOverTurn({ source: "api:person-1", createdAt: "2026-12-07T08:00:00.000Z" }, "2026-12-07T09:00:00.000Z")).toBe(false);
    expect(persistsOverTurn({ source: "turn-1", createdAt: "2026-12-07T10:00:00.000Z" }, "2026-12-07T09:00:00.000Z")).toBe(false);
  });
});
