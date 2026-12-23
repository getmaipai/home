import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { judgeTurn } from "@/lib/memoryJudge";
import { forgetByIds, remember } from "@/lib/memory";
import { deletePerson } from "@/lib/personLifecycle";
import { db } from "@/db";
import { people, conversationTurns, memoryRecords, memoryForgottenFacts } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import type { TurnValue } from "@/wire";
import type { PersonRow } from "@/types";
import { __setStackClientForTests, __resetStackEngineForTests, } from "@/lib/stackEngine";
import { startStackFixture, useDefaultScriptedStack } from "./stackFixture";
import { setHouseholdSettingValue } from "@/lib/settings";

// MEM-07: a forgotten fact stays forgotten. Once a person forgets a fact,
// quiet extraction never writes it back, however it is phrased later; only
// the person asking again (the remember tool or command) saves it.

let judgeFixture: ReturnType<typeof startStackFixture> | null = null;
let embeddingStub: { stop(): Promise<void> } | null = null;

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
  useDefaultScriptedStack();
});

afterEach(async () => {
  judgeFixture?.stop();
  judgeFixture = null;
  await embeddingStub?.stop();
  embeddingStub = null;
  __resetStackEngineForTests();
  __resetLlmSupervisorForTests();
});

async function addAdult(name: string): Promise<PersonRow> {
  const now = new Date().toISOString();
  db.insert(people).values({ id: `person-${name.toLowerCase()}abcdef`, displayName: name, nickname: null, bio: null, accent: null, role: "adult", birthdate: null, avatarSeed: "a", source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:abcdefgh", enabled: true, guestExpiresAt: null, memorializedAt: null } as never).run();
  return db.select().from(people).where(eq(people.displayName, name)).get()!;
}

async function setup(name = "Marlow"): Promise<PersonRow> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: name, secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, name)).get()!;
}

const SAFE: TurnValue["safety"] = { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() };

function makeTurn(actor: PersonRow, userText: string) {
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error("setup failed");
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  logTurn(actor, "chat", userText, { reply: { text: "Okay." }, source: "model", safety: SAFE, conversation_id: conv.value.id, turn_id: turnId });
  return db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get()!;
}

async function judge(actor: PersonRow, userText: string, fact: { text: string; quote: string }) {
  judgeFixture?.stop();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const embeddings = startStubLlmServer(0);
  embeddingStub = embeddings;
  const fixture = startStackFixture({
    "POST /v1/chat/completions": async (req) => {
      const request = await req.json() as ChatCompletionRequest;
      const name = request.response_format?.type === "json_schema" ? request.response_format.json_schema.name : undefined;
      const value = name === "memory_extraction"
        ? { facts: [{ text: fact.text, quote: fact.quote, category: "preference", scope: "person", importance: 0.7 }] }
        : name === "memory_dedupe" ? { action: "ADD" } : { text: "" };
      return Response.json({ model: "scripted-judge", choices: [{ message: { role: "assistant", content: JSON.stringify(value) } }] });
    },
    "POST /v1/embeddings": async (req) => fetch(`${embeddings.url}/v1/embeddings`, { method: "POST", headers: req.headers, body: await req.arrayBuffer() }),
  });
  judgeFixture = fixture;
  __setStackClientForTests(fixture.client);
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  const turn = makeTurn(actor, userText);
  await judgeTurn(turn);
  return turn;
}

function activeTexts(person: string): string[] {
  return db.select().from(memoryRecords).where(and(eq(memoryRecords.person, person), eq(memoryRecords.status, "active"))).all().map((r) => r.text);
}

async function saveThenForget(actor: PersonRow): Promise<void> {
  await judge(actor, "My favorite color is blue", { text: `${actor.displayName}'s favorite color is blue`, quote: "favorite color is blue" });
  const rows = db.select().from(memoryRecords).where(eq(memoryRecords.person, actor.id)).all();
  expect(rows.length).toBe(1);
  expect(forgetByIds(actor, [rows[0]!.id])[0]!.deleted).toBe(true);
  expect(activeTexts(actor.id)).toEqual([]);
}

describe("MEM-07: a forgotten fact stays forgotten", () => {
  test("the same fact restated in other words is not written back by quiet extraction", async () => {
    const actor = await setup();
    await saveThenForget(actor);
    await judge(actor, "I really like the colour blue best", { text: "Marlow's favorite colour is blue", quote: "like the colour blue best" });
    expect(activeTexts(actor.id)).toEqual([]);
    await judge(actor, "blue is my go-to colour", { text: "Marlow's favorite colour is definitely blue", quote: "blue is my go-to colour" });
    expect(activeTexts(actor.id)).toEqual([]);
  });

  test("the exact same words again are not written back either", async () => {
    const actor = await setup();
    await saveThenForget(actor);
    await judge(actor, "My favorite color is blue, as I said", { text: "Marlow's favorite color is blue", quote: "favorite color is blue" });
    expect(activeTexts(actor.id)).toEqual([]);
  });

  test("an explicit remember request saves it again and clears the block", async () => {
    const actor = await setup();
    await saveThenForget(actor);
    const saved = remember(actor, { text: "Marlow's favorite color is blue", category: "preference", tier: "durable", scope: "person", person: actor.id, source: "package:remember", importance: 0.7 });
    expect(saved.ok).toBe(true);
    expect(activeTexts(actor.id).length).toBe(1);
  });

  test("an explicit remember request clears the block", async () => {
    const actor = await setup();
    await saveThenForget(actor);
    expect(db.select().from(memoryForgottenFacts).all().length).toBe(1);
    remember(actor, { text: "Marlow's favorite color is blue", category: "preference", tier: "durable", scope: "person", person: actor.id, source: "package:remember", importance: 0.7 });
    expect(db.select().from(memoryForgottenFacts).all().length).toBe(0);
  });

  test("the block keeps no readable text, and lives in the database (it survives a restart)", async () => {
    const actor = await setup();
    await saveThenForget(actor);
    const rows = db.select().from(memoryForgottenFacts).all();
    expect(rows.length).toBe(1);
    expect(JSON.stringify({ ...rows[0], vector: null }).toLowerCase()).not.toContain("blue");
    expect(JSON.stringify({ ...rows[0], vector: null }).toLowerCase()).not.toContain("color");
    // Nothing is held in memory: a fresh read of the table is all the judge uses.
    await judge(actor, "I really like the colour blue best", { text: "Marlow's favorite colour is blue", quote: "like the colour blue best" });
    expect(activeTexts(actor.id)).toEqual([]);
  });

  test("another person's forgotten fact never blocks mine", async () => {
    const marlow = await setup("Marlow");
    const other = await addAdult("Quill");
    await saveThenForget(marlow);
    await judge(other, "My favorite color is blue", { text: "Quill's favorite color is blue", quote: "favorite color is blue" });
    expect(activeTexts(other.id)).toEqual(["Quill's favorite color is blue"]);
  });

  test("a different fact about the same subject is not blocked", async () => {
    const actor = await setup();
    await saveThenForget(actor);
    await judge(actor, "My wife is Serena", { text: "Marlow's wife is Serena", quote: "wife is Serena" });
    expect(activeTexts(actor.id)).toEqual(["Marlow's wife is Serena"]);
  });

  test("the block goes with the person", async () => {
    const owner = await setup();
    const quill = await addAdult("Quill");
    await saveThenForget(quill);
    expect(db.select().from(memoryForgottenFacts).all().length).toBe(1);
    expect(deletePerson(owner, quill.id).ok).toBe(true);
    expect(db.select().from(memoryForgottenFacts).all().length).toBe(0);
  });
});
