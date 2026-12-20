// COMP-06: an unattended turn sees its own companion's memories and the
// shared ones, never another companion's. One adult person, two companions
// (Nova is the conversation's active one, Rivet is the other), one
// companion-scoped memory for each plus one person-scope memory between
// them. The context step is exercised twice: once directly through
// contextNode() (the precise unit view tests/turnMachine/context.test.ts
// takes) and once as a whole unattended turn through runTurnNext() with
// `background: { grants: () => [] }`, exactly how lib/schedules/executor.ts
// fires a scheduled turn task, reading the prompt the engine was sent.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns } from "@/db/schema";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { withEngine } from "./turnMachine/modeHarness";
import { createBenchPeople, type BenchPeople } from "../scripts/bench/conversationRunner";
import { createConversation, logTurn } from "@/lib/conversationHistory";
import { remember, embedMemoryRecordSafely } from "@/lib/memory";
import { contextNode, MEMORY_CONTEXT_MIN_SCORE } from "@/lib/turnMachine/nodes/context";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import type { TurnState } from "@/lib/turnMachine/contract";
import type { TurnStats } from "@/wire";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import "@/lib/talent/life";

const ACTIVE = "lively-adult";
const OTHER = "rivet";
const KITE = "Nova remembers the blue kite on the shelf";
const BOAT = "Rivet remembers the red boat in the yard";
const KEY = "Sage keeps the spare house key in the lockbox by the garage";
const SAFE = { flagged: false, categories: [], action: "allow" as const, notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() };

let people: BenchPeople;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});

afterEach(() => {
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

/** The minimal-real-state pattern context.test.ts uses for a node whose
 * tested branch reads only part of TurnState. */
function stateFor(actor: BenchPeople["owner"], conversationId: string): TurnState {
  return withTurnDefaults({ actor, surface: "chat", conversationId } as TurnState);
}

/** One logged turn in a conversation, so a memory can name it as its source. */
function turnIn(actor: BenchPeople["owner"], conversationId: string, user: string, reply: string): string {
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  logTurn(actor, "chat", user, { reply: { text: reply }, source: "model", safety: SAFE, conversation_id: conversationId, turn_id: turnId });
  return turnId;
}

/** Seeded and embedded in the same awaited step, the way context.test.ts
 * does it: remember()'s own embed-on-write runs unawaited, so a test that
 * recalls right after would race it. */
async function seed(text: string, input: Parameters<typeof remember>[1]): Promise<string> {
  const made = remember(people.owner, input);
  if (!made.ok) throw new Error(`setup failed: ${made.error}`);
  await embedMemoryRecordSafely(made.value.id, text);
  return made.value.id;
}

/** Every word the engine was sent, across every message of every request. */
function promptOf(seen: readonly ChatCompletionRequest[]): string {
  return seen.flatMap((request) => request.messages.map((message) => (typeof message.content === "string" ? message.content : ""))).join("\n");
}

describe("COMP-06: an unattended turn reads its own companion and the shared memories", () => {
  test("the context step holds the active companion's memory and the person memory, and never the other's", async () => {
    const activeChat = createConversation(people.owner, { companionId: ACTIVE });
    const otherChat = createConversation(people.owner, { companionId: OTHER });
    if (!activeChat.ok || !otherChat.ok) throw new Error("setup failed");
    // Each companion's own life beat, written under its own companion id.
    const activeBeat = await seed(KITE, { text: KITE, category: "event", tier: "durable", scope: "companion", companion_id: ACTIVE, source: "talent.life.test", importance: 0.9, pinned: true });
    await seed(BOAT, { text: BOAT, category: "event", tier: "durable", scope: "companion", companion_id: OTHER, source: "talent.life.test", importance: 0.9, pinned: true });
    // The shared person memory, written from a turn of this very conversation.
    const sharedSource = turnIn(people.owner, activeChat.value.id, "where is the spare house key", "It is in the lockbox.");
    const personFact = await seed(KEY, { text: KEY, category: "fact", tier: "durable", scope: "person", person: people.owner.id, source: sharedSource, importance: 0.8 });

    const { output } = await contextNode(stateFor(people.owner, activeChat.value.id), { utterance: "tell me about the blue kite and the spare house key" }, new AbortController().signal);
    const shown = [...output.items.filter((item) => item.source === "memory"), ...output.items.filter((item) => item.source === "profile")].map((item) => item.text);
    expect(shown).toContain(KITE);
    expect(shown).toContain(KEY);
    expect(shown.some((text) => text.includes("red boat"))).toBe(false);
    expect(output.memoryTrace?.injected.map((match) => match.id)).toEqual(expect.arrayContaining([activeBeat, personFact]));
    for (const match of output.memoryTrace?.injected ?? []) expect(match.score).toBeGreaterThanOrEqual(MEMORY_CONTEXT_MIN_SCORE);
  });

  test("the profile card path follows the conversation's companion, not the person's whole store", async () => {
    const activeChat = createConversation(people.owner, { companionId: ACTIVE });
    const otherChat = createConversation(people.owner, { companionId: OTHER });
    if (!activeChat.ok || !otherChat.ok) throw new Error("setup failed");
    const activePick = turnIn(people.owner, activeChat.value.id, "how should you answer me", "In three sentences.");
    const otherPick = turnIn(people.owner, otherChat.value.id, "how should you answer me", "In one line.");
    const activeLine = await seed("Sage wants answers in three sentences", { text: "Sage wants answers in three sentences", category: "preference", tier: "durable", scope: "person", person: people.owner.id, source: activePick, importance: 0.9, pinned: true });
    const otherLine = await seed("Sage wants answers in one line", { text: "Sage wants answers in one line", category: "preference", tier: "durable", scope: "person", person: people.owner.id, source: otherPick, importance: 0.9, pinned: true });

    const active = await contextNode(stateFor(people.owner, activeChat.value.id), { utterance: "starting to get cold out" }, new AbortController().signal);
    const activeLines = active.output.items.filter((item) => item.source === "profile").map((item) => item.text);
    expect(activeLines).toContain("Sage wants answers in three sentences");
    expect(activeLines.some((text) => text.includes("one line"))).toBe(false);
    expect(active.output.memoryTrace?.profile).toContain(activeLine);

    const other = await contextNode(stateFor(people.owner, otherChat.value.id), { utterance: "starting to get cold out" }, new AbortController().signal);
    const otherLines = other.output.items.filter((item) => item.source === "profile").map((item) => item.text);
    expect(otherLines).toContain("Sage wants answers in one line");
    expect(otherLines.some((text) => text.includes("three sentences"))).toBe(false);
    expect(other.output.memoryTrace?.profile).toContain(otherLine);
  });

  test("a conversation with no companion set still reads the shared person memory", async () => {
    const bare = createConversation(people.owner, { companionId: null });
    if (!bare.ok) throw new Error("setup failed");
    await seed(KITE, { text: KITE, category: "event", tier: "durable", scope: "companion", companion_id: ACTIVE, source: "talent.life.test", importance: 0.9, pinned: true });
    await seed(BOAT, { text: BOAT, category: "event", tier: "durable", scope: "companion", companion_id: OTHER, source: "talent.life.test", importance: 0.9, pinned: true });
    const personFact = await seed(KEY, { text: KEY, category: "fact", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.8 });

    const { output } = await contextNode(stateFor(people.owner, bare.value.id), { utterance: "tell me about the blue kite and the spare house key" }, new AbortController().signal);
    const shown = [...output.items.filter((item) => item.source === "memory"), ...output.items.filter((item) => item.source === "profile")].map((item) => item.text);
    // No companion is bound to this chat, so nothing is hidden behind one:
    // both companions' beats and the shared fact are readable.
    expect(shown).toContain(KITE);
    expect(shown).toContain(BOAT);
    expect(shown).toContain(KEY);
    expect(output.memoryTrace?.injected.map((match) => match.id)).toContain(personFact);
  });

  test("an unattended turn's own prompt holds its companion's memory and the shared one", async () => {
    const activeChat = createConversation(people.owner, { companionId: ACTIVE });
    if (!activeChat.ok) throw new Error("setup failed");
    const activeBeat = await seed(KITE, { text: KITE, category: "event", tier: "durable", scope: "companion", companion_id: ACTIVE, source: "talent.life.test", importance: 0.9, pinned: true });
    await seed(BOAT, { text: BOAT, category: "event", tier: "durable", scope: "companion", companion_id: OTHER, source: "talent.life.test", importance: 0.9, pinned: true });
    const sharedSource = turnIn(people.owner, activeChat.value.id, "where is the spare house key", "It is in the lockbox.");
    const personFact = await seed(KEY, { text: KEY, category: "fact", tier: "durable", scope: "person", person: people.owner.id, source: sharedSource, importance: 0.8 });

    const result = await withEngine(() => "The kite is on the shelf and the key is in the lockbox.", (seen) => runTurnNext(people.owner, "chat", "tell me about the blue kite and the spare house key", { conversationId: activeChat.value.id, background: { grants: () => [] } }).then((run) => ({ run, seen })));
    expect(result.run.ok).toBe(true);
    if (!result.run.ok || result.run.kind !== "immediate") throw new Error("expected an immediate result");
    const prompt = promptOf(result.seen);
    expect(prompt).toContain(KITE);
    expect(prompt).toContain(KEY);
    expect(prompt).not.toContain("red boat");
    const row = db.select({ stats: conversationTurns.stats }).from(conversationTurns).where(eq(conversationTurns.id, result.run.value.turn_id)).get();
    const stats = JSON.parse(row?.stats ?? "{}") as TurnStats;
    expect(stats.memory?.injected.map((match) => match.id)).toEqual(expect.arrayContaining([activeBeat, personFact]));
  });
});