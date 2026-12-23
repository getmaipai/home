import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { judgeTurn } from "@/lib/memoryJudge";
import { remember } from "@/lib/memory";
import { __setReviewHoldForTests } from "@/lib/memoryReviewSwitch";
import { acceptReview, discardReview, listReview, expireReviewItems, riskReasonFor } from "@/lib/memoryReview";
import { recordForgottenText } from "@/lib/memoryForgotten";
import { isHealthFact } from "@/lib/memoryJudge";
import { deletePerson } from "@/lib/personLifecycle";
import { db } from "@/db";
import { people, conversationTurns, memoryRecords, memoryForgottenFacts, memoryReviewItems } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import type { TurnValue } from "@/wire";
import type { PersonRow } from "@/types";
import { __setStackClientForTests, __resetStackEngineForTests, } from "@/lib/stackEngine";
import { startStackFixture, useDefaultScriptedStack } from "./stackFixture";
import { setHouseholdSettingValue } from "@/lib/settings";

// MEM-03: only risky quiet-saved facts wait for review.

let judgeFixture: ReturnType<typeof startStackFixture> | null = null;
let embeddingStub: { stop(): Promise<void> } | null = null;

beforeEach(() => {
  __setReviewHoldForTests(true);
  dedupe.next = null;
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

async function addPerson(name: string, role = "adult"): Promise<PersonRow> {
  const now = new Date().toISOString();
  db.insert(people).values({ id: `person-${name.toLowerCase()}abcdef`, displayName: name, nickname: null, bio: null, accent: null, role, birthdate: null, avatarSeed: "a", source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:abcdefgh", enabled: true, guestExpiresAt: null, memorializedAt: null } as never).run();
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

const dedupe: { next: Record<string, unknown> | null } = { next: null };
type Extra = { subject?: { name: string; kind: string } | null; relation?: { type: string; name: string; stated: boolean }; sensitive?: boolean };
async function judge(actor: PersonRow, userText: string, fact: { text: string; quote: string } & Extra) {
  judgeFixture?.stop();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const embeddings = startStubLlmServer(0);
  embeddingStub = embeddings;
  const fixture = startStackFixture({
    "POST /v1/chat/completions": async (req) => {
      const request = await req.json() as ChatCompletionRequest;
      const name = request.response_format?.type === "json_schema" ? request.response_format.json_schema.name : undefined;
      const value = name === "memory_extraction"
        ? { facts: [{ text: fact.text, quote: fact.quote, category: "preference", scope: "person", importance: 0.7, subject: fact.subject ?? null, relation: fact.relation ?? null, sensitive: fact.sensitive ?? false }] }
        : name === "memory_dedupe" ? (dedupe.next ?? { action: "ADD" }) : { text: "" };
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
const held = (person: string) => db.select().from(memoryReviewItems).where(eq(memoryReviewItems.personId, person)).all();

describe("MEM-03: review only the risky facts", () => {
  test("an ordinary fact saves straight away and nothing is held", async () => {
    const actor = await setup();
    await judge(actor, "My favorite color is blue", { text: "Marlow's favorite color is blue", quote: "favorite color is blue" });
    expect(activeTexts(actor.id)).toEqual(["Marlow's favorite color is blue"]);
    expect(held(actor.id)).toEqual([]);
  });

  test("a health fact is held, not saved, and not recalled", async () => {
    const actor = await setup();
    await judge(actor, "I was diagnosed with asthma last year", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    expect(activeTexts(actor.id)).toEqual([]);
    const items = listReview(actor);
    expect(items.ok && items.value.map((i) => [i.reason, i.evidence])).toEqual([["health", "diagnosed with asthma"]]);
  });

  test("a money fact is held", async () => {
    const actor = await setup();
    await judge(actor, "We still owe 4000 dollars on the car loan", { text: "Marlow owes 4000 dollars on a car loan", quote: "owe 4000 dollars on the car loan" });
    expect(activeTexts(actor.id)).toEqual([]);
    expect(held(actor.id).map((r) => r.reason)).toEqual(["money"]);
  });

  test("a fact about another person is held", async () => {
    const actor = await setup();
    await judge(actor, "My friend Vincent loves horror movies", { text: "Vincent loves horror movies", quote: "friend Vincent loves horror movies", subject: { name: "Vincent", kind: "person" } });
    expect(activeTexts(actor.id)).toEqual([]);
    expect(held(actor.id).map((r) => r.reason)).toEqual(["about_other"]);
  });

  test("a fact about a child in the household is held as a child fact", async () => {
    const actor = await setup();
    await addPerson("Sprout", "child");
    await judge(actor, "Sprout is scared of the dark", { text: "Sprout is scared of the dark", quote: "Sprout is scared of the dark", subject: { name: "Sprout", kind: "person" } });
    expect(activeTexts(actor.id)).toEqual([]);
    expect(held(actor.id).map((r) => r.reason)).toEqual(["child"]);
  });

  test("an inferred fact (a relation the model worked out, not the person said) is held", async () => {
    const actor = await setup();
    await judge(actor, "Vincent and I go way back", { text: "Marlow and Vincent go way back", quote: "Vincent and I go way back", relation: { type: "colleague_of", name: "Vincent", stated: false } });
    expect(activeTexts(actor.id)).toEqual([]);
    expect(held(actor.id).map((r) => r.reason)).toEqual(["inferred"]);
  });

  test("accepting saves the fact with its evidence and clears it from the list", async () => {
    const actor = await setup();
    await judge(actor, "I was diagnosed with asthma last year", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    const id = held(actor.id)[0]!.id;
    const saved = acceptReview(actor, id);
    expect(saved.ok).toBe(true);
    expect(activeTexts(actor.id)).toEqual(["Marlow was diagnosed with asthma"]);
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.person, actor.id)).get()!;
    expect(row.evidence).toBe("diagnosed with asthma");
    expect(held(actor.id)).toEqual([]);
  });

  test("discarding drops it and leaves a block, so the same words are not held again", async () => {
    const actor = await setup();
    await judge(actor, "I was diagnosed with asthma last year", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    expect(discardReview(actor, held(actor.id)[0]!.id).ok).toBe(true);
    expect(held(actor.id)).toEqual([]);
    expect(activeTexts(actor.id)).toEqual([]);
    expect(db.select().from(memoryForgottenFacts).all().length).toBe(1);
    await judge(actor, "I was diagnosed with asthma last year, again", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    expect(held(actor.id)).toEqual([]);
    expect(activeTexts(actor.id)).toEqual([]);
  });

  test("the same risky fact twice is held once", async () => {
    const actor = await setup();
    await judge(actor, "I was diagnosed with asthma last year", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    await judge(actor, "I was diagnosed with asthma, yes", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    expect(held(actor.id).length).toBe(1);
  });

  test("another person's list is invisible, admins included, and cannot be acted on", async () => {
    const owner = await setup("Marlow");
    const quill = await addPerson("Quill", "adult");
    await judge(quill, "I was diagnosed with asthma last year", { text: "Quill was diagnosed with asthma", quote: "diagnosed with asthma" });
    const id = held(quill.id)[0]!.id;
    expect(listReview(owner, quill.id).ok).toBe(false);
    expect(listReview(owner).ok && (listReview(owner) as { value: unknown[] }).value).toEqual([]);
    expect(acceptReview(owner, id).ok).toBe(false);
    expect(discardReview(owner, id).ok).toBe(false);
    expect(held(quill.id).length).toBe(1);
  });

  test("a teen's list is the teen's alone: an owner cannot read or act on it", async () => {
    const owner = await setup("Marlow");
    const teen = await addPerson("Riff", "teen");
    await judge(teen, "I was diagnosed with asthma last year", { text: "Riff was diagnosed with asthma", quote: "diagnosed with asthma" });
    const id = held(teen.id)[0]!.id;
    expect(listReview(owner, teen.id).ok).toBe(false);
    expect(acceptReview(owner, id).ok).toBe(false);
    expect(listReview(teen).ok).toBe(true);
    expect(acceptReview(teen, id).ok).toBe(true);
  });

  test("a child's list follows the existing child rule: the owner may read and act on it", async () => {
    const owner = await setup("Marlow");
    const child = await addPerson("Sprout", "child");
    await judge(child, "I was diagnosed with asthma last year", { text: "Sprout was diagnosed with asthma", quote: "diagnosed with asthma" });
    const seen = listReview(owner, child.id);
    expect(seen.ok && seen.value.length).toBe(1);
    expect(discardReview(owner, held(child.id)[0]!.id).ok).toBe(true);
  });

  test("held facts expire after 30 days", async () => {
    const actor = await setup();
    await judge(actor, "I was diagnosed with asthma last year", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    const later = new Date(Date.now() + 31 * 86_400_000);
    expect(listReview(actor, actor.id, later).ok && (listReview(actor, actor.id, later) as { value: unknown[] }).value).toEqual([]);
    expect(held(actor.id)).toEqual([]);
    expect(activeTexts(actor.id)).toEqual([]);
    expect(expireReviewItems(later)).toBe(0);
  });

  test("an explicit remember request saves a risky fact immediately", async () => {
    const actor = await setup();
    const saved = remember(actor, { text: "Marlow was diagnosed with asthma", category: "fact", tier: "durable", scope: "person", person: actor.id, source: "package:remember", importance: 0.7 });
    expect(saved.ok).toBe(true);
    expect(activeTexts(actor.id)).toEqual(["Marlow was diagnosed with asthma"]);
    expect(held(actor.id)).toEqual([]);
  });

  test("held facts go with the person", async () => {
    const owner = await setup("Marlow");
    const quill = await addPerson("Quill", "adult");
    await judge(quill, "I was diagnosed with asthma last year", { text: "Quill was diagnosed with asthma", quote: "diagnosed with asthma" });
    expect(deletePerson(owner, quill.id).ok).toBe(true);
    expect(held(quill.id)).toEqual([]);
  });

  const risk = (text: string) => riskReasonFor({ text, subject: null, relationStated: null, userText: text, aboutThirdParty: false, thirdPartyNames: [], speakerId: "p", isHealth: isHealthFact, speakerNamed: () => true });

  test("health words that mean health are held: allergy, asthma, diabetes, medication, insulin, injury", () => {
    for (const t of ["Marlow is allergic to peanuts", "Marlow has an allergy to cats", "Marlow has asthma", "Marlow has diabetes", "Marlow takes medication daily", "Marlow uses insulin", "Marlow had a knee injury"]) expect(risk(t)).toBe("health");
  });

  test("money words that mean money are held: rent, budget, bank, tax, mortgage, salary, a dollar amount", () => {
    for (const t of ["Marlow pays rent of 1800 dollars", "Marlow keeps a tight budget", "Marlow banks with Credit Union", "Marlow owes taxes this year", "Marlow has a mortgage", "Marlow's salary is high", "Marlow paid $40 for a ticket"]) expect(risk(t)).toBe("money");
  });

  test("everyday phrases are not held: 5k, doctor's office, can't afford a boat, owes me a walk", () => {
    for (const t of ["Marlow ran a 5k on Saturday", "The doctor's office is on Elm Street", "Marlow can't afford a boat but wants one", "Rover owes Marlow a walk"]) expect(risk(t)).toBeNull();
  });

  test("a held correction is flagged as replacing an earlier fact, and accepting retires the old one", async () => {
    const actor = await setup();
    remember(actor, { text: "Marlow takes 10 mg of lisinopril", category: "fact", tier: "durable", scope: "person", person: actor.id, source: "package:remember", importance: 0.8 });
    const oldId = db.select().from(memoryRecords).where(eq(memoryRecords.person, actor.id)).get()!.id;
    dedupe.next = { action: "SUPERSEDE", id: oldId, merged_text: "Marlow takes 20 mg of lisinopril", contradiction: true };
    await judge(actor, "Actually I take 20 mg of lisinopril now", { text: "Marlow takes 20 mg of lisinopril", quote: "take 20 mg of lisinopril now" });
    const items = listReview(actor);
    expect(items.ok && items.value.map((i) => i.replaces)).toEqual([true]);
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, oldId)).get()!.status).toBe("active");
    expect(acceptReview(actor, held(actor.id)[0]!.id).ok).toBe(true);
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, oldId)).get()!.status).toBe("superseded");
    expect(activeTexts(actor.id)).toEqual(["Marlow takes 20 mg of lisinopril"]);
  });

  test("a risky fact already saved in the same words is dropped, not listed", async () => {
    const actor = await setup();
    remember(actor, { text: "Marlow was diagnosed with asthma", category: "fact", tier: "durable", scope: "person", person: actor.id, source: "package:remember", importance: 0.8 });
    await judge(actor, "I was diagnosed with asthma", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    expect(held(actor.id)).toEqual([]);
  });

  test("accepting an item whose fact was forgotten since is refused with a plain line, and keeps the item", async () => {
    const actor = await setup();
    await judge(actor, "I was diagnosed with asthma last year", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    recordForgottenText(actor.id, { text: "Marlow was diagnosed with asthma" });
    const result = acceptReview(actor, held(actor.id)[0]!.id);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("You forgot this earlier");
    expect(activeTexts(actor.id)).toEqual([]);
    expect(held(actor.id).length).toBe(1);
  });

  test("a refused save leaves the item in place (one transaction)", async () => {
    const actor = await setup();
    await judge(actor, "I was diagnosed with asthma last year", { text: "Marlow was diagnosed with asthma", quote: "diagnosed with asthma" });
    db.update(memoryReviewItems).set({ category: "not-a-category" }).where(eq(memoryReviewItems.personId, actor.id)).run();
    expect(acceptReview(actor, held(actor.id)[0]!.id).ok).toBe(false);
    expect(held(actor.id).length).toBe(1);
    expect(activeTexts(actor.id)).toEqual([]);
  });
});
