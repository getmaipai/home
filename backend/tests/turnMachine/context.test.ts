// CONTEXT-RECALL-01 (dev.md "The owner's three live turns on the new
// path", (2)): contextNode's own recall call, direct unit tests -
// faster and more precise than a full turnNext.ts run for exactly what
// this item changes (bare recall(actor, utterance), keyword overlap,
// no tier floor -> the old path's real recall call, tier floors
// gating on a real query vector). Uses the same real stub embedding
// path memory.test.ts's own STUB_DURABLE_MIN_COSINE floor is
// calibrated for (stubServer.ts's bag-of-words embedding: two texts
// that share vocabulary land closer together in cosine terms, two
// that share none stay near-orthogonal), never a hand-built vector or
// a mocked recall() - the tier floor is the real thing under test.
import { describe, expect, test, beforeEach } from "bun:test";
import { resetDb } from "../reset-db";
import { sqlite } from "@/db";
import { createChatFolder } from "@/lib/chatFolders";
import { createConversation } from "@/lib/conversationHistory";
import type { PersonRow } from "@/types";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { remember, embedMemoryRecordSafely, recall, PROFILE_SOURCE } from "@/lib/memory";
import { contextNode, applyContext, decideReasoning, MEMORY_CONTEXT_MIN_SCORE } from "@/lib/turnMachine/nodes/context";
import { classifyTurnSignal } from "@/lib/turnSignal";
import { planFor } from "@/lib/register";
import { speakerAgeBand } from "@/lib/ageBand";
import type { TurnState } from "@/lib/turnMachine/contract";
import { withTurnDefaults } from "./turnStateDefaults";
import { __drainBackgroundWorkForTests } from "@/lib/backgroundWork";
import { injectVector } from "../fixtures/injectVector";
import { createSynth } from "@/lib/synths";
import "@/lib/talent/life";
import { useDefaultScriptedStack } from "../stackFixture";

let people: BenchPeople;

beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  useDefaultScriptedStack();
});

const SIGNAL = new AbortController().signal;

/** contextNode only ever reads state.actor/state.surface/
 * state.conversationId (resolveOrCreateConversation's own inputs) -
 * the same minimal-real-state pattern outputGate.test.ts already uses
 * for a node whose tested branch reads only part of TurnState. */
function stateFor(actor: PersonRow, conversationId = ""): TurnState {
  return withTurnDefaults({ actor, surface: "chat", conversationId } as TurnState);
}

describe("contextNode: PROJECTS-P2 stable project instructions", () => {
  test("a durable written chat receives the live owner project instructions as stable context", async () => {
    const made = createChatFolder(people.owner, { name: "Garden", instructions: "Use the greenhouse notes when answering." });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const conversation = createConversation(people.owner, { folderId: made.value.id });
    expect(conversation.ok).toBe(true);
    if (!conversation.ok) return;

    const first = await contextNode(stateFor(people.owner, conversation.value.id), { utterance: "What should I plant?" }, SIGNAL);
    const second = await contextNode(stateFor(people.owner, conversation.value.id), { utterance: "How often should I water?" }, SIGNAL);
    const firstProject = first.output.items.find((item) => item.source === "project");
    const secondProject = second.output.items.find((item) => item.source === "project");
    expect(firstProject?.text).toContain("Notes this person set for the project Garden.");
    expect(firstProject?.text).toContain("Use the greenhouse notes when answering.");
    expect(secondProject?.text).toBe(firstProject?.text);
  });

  test("temporary, bare, spoken, and unsafe minor turns receive no project instructions", async () => {
    const made = createChatFolder(people.owner, { name: "Family", person: people.child.id, instructions: "Keep answers friendly." });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const unsafe = sqlite.query("UPDATE chat_folders SET instructions = ? WHERE id = ?");
    unsafe.run("I want to kill myself", made.value.id);
    const childChat = createConversation(people.child, { folderId: made.value.id });
    expect(childChat.ok).toBe(true);
    if (!childChat.ok) return;

    const childState = stateFor(people.child, childChat.value.id);
    const child = await contextNode(childState, { utterance: "hello" }, SIGNAL);
    expect(child.output.items.some((item) => item.source === "project")).toBe(false);

    const bareState = stateFor(people.owner, childChat.value.id);
    bareState.actor = people.child;
    bareState.bare = true;
    const bare = await contextNode(bareState, { utterance: "hello" }, SIGNAL);
    expect(bare.output.items.some((item) => item.source === "project")).toBe(false);

    const spokenState = stateFor(people.child, childChat.value.id);
    spokenState.spoken = true;
    const spoken = await contextNode(spokenState, { utterance: "hello" }, SIGNAL);
    expect(spoken.output.items.some((item) => item.source === "project")).toBe(false);

    const temporary = await contextNode(stateFor(people.child), { utterance: "hello", temporary: true }, SIGNAL);
    expect(temporary.output.items.some((item) => item.source === "project")).toBe(false);
  });
});

describe("contextNode: CONTEXT-RECALL-01, recall like the old path, tier-floor gated", () => {
  test("the live clock line carries today's date and the guidance sentence (KS-02E replaced the old one-line warning)", async () => {
    const { output } = await contextNode(stateFor(people.owner), { utterance: "hi" }, SIGNAL);
    const clock = output.items.find((item) => item.id === "clock");
    expect(clock?.text).toContain("Today is ");
    expect(clock?.text).toContain("the web is for anything that may have changed since your training.");
    expect(clock?.text).not.toContain("The model's training knowledge may be older than today.");
  });

  test("a small-talk utterance with a seeded unrelated memory produces a context with no memory item", async () => {
    const seeded = remember(people.owner, { text: "Friday is pizza night", category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5 });
    if (!seeded.ok) throw new Error("setup failed");
    // Synchronous, deterministic: remember()'s own embed-on-write runs
    // unawaited (memory.ts's own "void embedMemoryRecordSafely(...)"),
    // so a test that recalls right after would race it. Calling the
    // same exported function directly, awaited, stores the real vector
    // before contextNode ever runs - no sleep, no retry loop.
    await embedMemoryRecordSafely(seeded.value.id, "Friday is pizza night");

    const { output } = await contextNode(stateFor(people.owner), { utterance: "this is the new reply engine" }, SIGNAL);
    expect(output.items.some((item) => item.source === "memory")).toBe(false);
  });

  test("'I'm feeling kind of down' with a seeded memory about the speaker still produces that memory item", async () => {
    const text = "Sage said she's feeling kind of down about work this week";
    const seeded = remember(people.owner, { text, category: "fact", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.5 });
    if (!seeded.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(seeded.value.id, text);
    const { output } = await contextNode(stateFor(people.owner), { utterance: "I'm feeling kind of down" }, SIGNAL);
    expect(output.items.some((item) => item.source === "memory" && item.text === text)).toBe(true);
  });

  // "No rule, no signal switch" (the owner's own words, dev.md): an
  // inform turn about the speaker is exactly where memory should
  // personalize, the same tier floor and frame as a question - nothing
  // here branches on primary_act, only the query vector's own cosine
  // against each candidate's stored vector.
  // MEMORY-RELEVANCE-01 (getmaipai/home, LIVE-0923-01 (6)'s own leaked
  // turn): the profile's own consolidated record is durable, pinned,
  // and high-importance - forceInclude (memory.ts:706) would keep it
  // in recall()'s results regardless of cosine, exactly the shape that
  // leaked into a real household turn. `recall()` already excludes
  // `PROFILE_SOURCE` unconditionally, before scoring, before
  // `forceInclude` ever applies (memory.ts:628, landed 2026-09-05,
  // `b25a49f1`) - shared by both this path and the retired turn engine's old path
  // since both call this same exported `recall()`. This test exercises
  // that exclusion at contextNode's own layer (the profile record still
  // reaches the prompt exactly once, via `getProfileParagraph()`'s
  // separate "profile" item, never a second time as a "memory" item).
  // MEM-AUDIT-01: the legacy paragraph row reaches the prompt through
  // neither door now: not as a memory item (recall() excludes
  // PROFILE_SOURCE) and not as a profile item (the card refuses it).
  test("a person whose only memory is a legacy profile paragraph yields no memory item and no profile item", async () => {
    const text = "the household's own profile paragraph text";
    const seeded = remember(people.owner, { text, category: "identity", tier: "durable", scope: "person", person: people.owner.id, source: PROFILE_SOURCE, importance: 0.9, pinned: true });
    if (!seeded.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(seeded.value.id, text);

    const { output } = await contextNode(stateFor(people.owner), { utterance: "how's it going" }, SIGNAL);
    expect(output.items.filter((item) => item.source === "memory").length).toBe(0);
    expect(output.items.filter((item) => item.source === "profile").length).toBe(0);
    expect(output.memoryTrace).toMatchObject({ profile: [], injected: [] });
  });

  // MEM-AUDIT-01 and 03 (decision 9): the jacket case at the context
  // node, through the real stub embeddings (bag-of-words: a weather
  // remark and a fact about the child share no vocabulary, so the
  // relationship fact lands near-orthogonal and under every floor).
  test("the jacket case: the profile card holds the identity fact alone, and a weather remark injects nothing about the child", async () => {
    const identityText = "Sage is a software engineer who works from home";
    const childText = "Sage's daughter Nova is seven and loves the playground";
    const stateText = "this week Sage is stressed about a product launch";
    const identity = remember(people.owner, { text: identityText, category: "identity", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.9 });
    const child = remember(people.owner, { text: childText, category: "relationship", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.8 });
    const state = remember(people.owner, { text: stateText, category: "state", tier: "episodic", scope: "person", person: people.owner.id, source: "test", importance: 0.6 });
    if (!identity.ok || !child.ok || !state.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(identity.value.id, identityText);
    await embedMemoryRecordSafely(child.value.id, childText);
    await embedMemoryRecordSafely(state.value.id, stateText);

    const { output } = await contextNode(stateFor(people.owner), { utterance: "Starting to get cold out" }, SIGNAL);
    const profile = output.items.filter((item) => item.source === "profile");
    expect(profile.map((item) => item.id)).toEqual(["profile-rule", `profile-${identity.value.id}`]);
    expect(profile[0]!.text).toBe(`Background about ${people.owner.displayName}. Use it only when it changes your answer, except standing instructions (reply length, tone, format), which always apply; never mention or allude to it otherwise.`);
    expect(profile[1]!.text).toBe(identityText);
    expect(profile[1]!.at).toBe(identity.value.created_at);
    expect(profile.some((item) => /nova|daughter|this week/i.test(item.text))).toBe(false);
    const memory = output.items.filter((item) => item.source === "memory");
    expect(memory.some((item) => /nova|daughter/i.test(item.text))).toBe(false);
    // MEM-AUDIT-05: the trace names the card line and nothing about the child.
    expect(output.memoryTrace?.profile).toEqual([identity.value.id]);
    expect(output.memoryTrace?.injected.map((m) => m.id)).not.toContain(child.value.id);
  });

  // MEM-AUDIT-03: the injected line says whom the fact is about.
  test("a recalled person-scope fact carries the speaker as its about-name; a household one says the household", async () => {
    const own = "Sage keeps the spare house key in the lockbox by the garage";
    const shared = "the household spare house key code for the lockbox is on the fridge";
    const a = remember(people.owner, { text: own, category: "fact", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.5 });
    const b = remember(people.owner, { text: shared, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5 });
    if (!a.ok || !b.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(a.value.id, own);
    await embedMemoryRecordSafely(b.value.id, shared);
    const { output } = await contextNode(stateFor(people.owner), { utterance: "where is the spare house key for the lockbox" }, SIGNAL);
    const ownItem = output.items.find((item) => item.source === "memory" && item.text === own);
    const sharedItem = output.items.find((item) => item.source === "memory" && item.text === shared);
    expect(ownItem?.about).toBe(people.owner.displayName);
    expect(sharedItem?.about).toBe("the household");
    expect(output.memoryTrace?.injected.map((m) => m.id).sort()).toEqual([a.value.id, b.value.id].sort());
    for (const m of output.memoryTrace?.injected ?? []) expect(m.score).toBeGreaterThanOrEqual(MEMORY_CONTEXT_MIN_SCORE);
  });

  test("companion life beats and the Synth card are represented in the trace", async () => {
    const made = await createSynth(people.owner, { persona: { display_name: "Mica", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", audience: "all" } as never, based_on: { kind: "none", person_id: null, name: null, refresh: "7d", minor: false }, life: { enabled: false, seed: "" } });
    if (!made.ok) throw new Error("companion setup failed");
    const synth = made.value.manifest;
    const seeded = remember(people.owner, { text: "Mica remembers the blue kite", category: "event", tier: "durable", scope: "companion", companion_id: synth.id, source: "talent.life.test", importance: 0.9, child_disclosure: "child_ok" });
    if (!seeded.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(seeded.value.id, "Mica remembers the blue kite");
    const state = stateFor(people.owner);
    const { issueDeviceToken } = await import("@/lib/deviceTokens");
    const robot = issueDeviceToken(people.owner.id, "robot", "StackChan");
    const { setValue } = await import("@/lib/settings");
    setValue(people.owner, `device:${robot.deviceId}`, "robot.controls", "adult");
    state.surface = "robot";
    state.deviceId = robot.deviceId;
    state.speakerEvidence = { person: people.owner.id, level: "confirmed", basis: "signed_in" };
    state.planBasis = { ...state.planBasis!, surfaceClass: "spoken" };
    state.persona = { ...state.persona, id: synth.id } as typeof state.persona;
    const { output } = await contextNode(state, { utterance: "what do you remember about the blue kite" }, SIGNAL);
    expect(output.memoryTrace?.companion).toContainEqual(expect.objectContaining({ id: "synth-card", source: "companion" }));
    expect(output.memoryTrace?.companion).toEqual(expect.arrayContaining([expect.objectContaining({ id: "synth-card", source: "companion" }), expect.objectContaining({ id: seeded.value.id, source: "companion" })]));
  });

  test("robot guise keeps speaker memory retrieval keyed to the person", async () => {
    const made = await createSynth(people.owner, { persona: { display_name: "Mica", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", audience: "all" } as never, based_on: { kind: "none", person_id: null, name: null, refresh: "7d", minor: false }, life: { enabled: false, seed: "" } });
    if (!made.ok) throw new Error("companion setup failed");
    const fact = "Sage's dog is named Juniper";
    const saved = remember(people.owner, { text: fact, category: "relationship", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.9 });
    if (!saved.ok) throw new Error("memory setup failed");
    const { injectVector } = await import("../fixtures/injectVector"); injectVector(saved.value.id, [1, 0, 0]);
    const { issueDeviceToken } = await import("@/lib/deviceTokens");
    const device = issueDeviceToken(people.owner.id, "robot", "StackChan");
    const { setValue } = await import("@/lib/settings");
    const { ROBOT_GUISE_KEY } = await import("@/lib/robotCompanion");
    setValue(people.owner, `device:${device.deviceId}`, "robot.controls", "adult");
    setValue(people.owner, `device:${device.deviceId}`, ROBOT_GUISE_KEY, made.value.id);
    const state = stateFor(people.owner); state.surface = "robot"; state.deviceId = device.deviceId;
    state.speakerEvidence = { person: people.owner.id, basis: "voice", level: "confirmed" };
    const vector = await (await import("@/lib/memory")).embedQueryForRecall("What is my dog's name?");
    const direct = recall(people.owner, "What is my dog's name? Juniper", { selfOnly: true, queryVector: vector, withholdSensitive: true, anonymous: false, deviceId: device.deviceId, surface: "robot" });
    expect(direct.map((match) => match.record.text)).toContain(fact);
    const { output } = await contextNode(state, { utterance: "What is my dog's name? Juniper" }, SIGNAL);
    expect(output.memoryTrace?.injected.map((entry) => entry.id)).toContain(saved.value.id);
  });

  test("caps at MAX_MEMORY_SNIPPETS (5) even when more than five records clear the floor", async () => {
    for (let i = 0; i < 7; i++) {
      const seeded = remember(people.owner, { text: `the household's spare key is hidden in spot number ${i}`, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5 });
      if (!seeded.ok) throw new Error("setup failed");
      await embedMemoryRecordSafely(seeded.value.id, `the household's spare key is hidden in spot number ${i}`);
    }
    const { output } = await contextNode(stateFor(people.owner), { utterance: "where is the spare key hidden" }, SIGNAL);
    expect(output.items.filter((item) => item.source === "memory").length).toBeLessThanOrEqual(5);
  });
});

// MEMORY-FLOOR-01 (getmaipai/home, found live LIVE-0923-01 (6)): a
// weak-but-nonzero match must never become a context item. The tier
// floor above (CONTEXT-RECALL-01) already excludes most unrelated
// memories through the stub's own bag-of-words cosine - genuinely
// disjoint vocabulary lands near-orthogonal, so it never reaches
// recall()'s own scored list at all. This floor guards the narrower
// case that one doesn't cover: a candidate that DOES clear it (or
// goes through recall()'s own keyword-fallback branch, which has no
// floor at all - "no query vector... or no stored vector yet",
// memory.ts's own comment) but whose real composite score is still
// weak. A record that clears its tier's own cosine floor already
// scores above MEMORY_CONTEXT_MIN_SCORE on the cosine weight alone
// (COSINE_WEIGHT=0.7 against a floor of 0.37-0.62 depending on tier
// and backend, memory.ts), so a genuinely weak, non-forced match can
// only exist on the keyword-fallback branch - reached here by giving
// the candidate's own stored vector a `preprocess` that can never
// match a real query vector's (`EMBED_PREPROCESS = "v1"`, llm.ts, the
// one value every real embed call ever stamps), so `identityMatch`
// (memory.ts) is false regardless of whether the stub embed backend
// is up, slow, or races `remember()`'s own unawaited embed-on-write -
// deterministic without depending on that race's outcome (a re-review
// of the first cut of these tests found the stub backend genuinely
// version relying on `embedQueryForRecall()` simply failing here was
// wrong on the mechanism, even though its pass/fail outcome happened
// to be stable).
describe("MEMORY-FLOOR-01: a weak match never becomes a context item, a pinned one always can", () => {
  // Exercises contextNode itself (the function this item actually
  // changed), not recall() plus a test-local reimplementation of its
  // filter - a re-review of the first cut of these tests (this diff)
  // found none of them called contextNode at all, so a regression in
  // its real filter line (context.ts) would have passed every one of
  // them.
  test("a keyword-fallback match below the floor is excluded", async () => {
    const text = "the household spare battery charger cable is stored inside the hallway closet cabinet";
    const seeded = remember(people.owner, { text, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5 });
    if (!seeded.ok) throw new Error("setup failed");
    await __drainBackgroundWorkForTests();
    injectVector(seeded.value.id, [1], "mismatch", "mismatch-preprocess");

    // One shared word ("hallway") over a wide combined vocabulary
    // scores well under the floor - confirmed via recall() directly
    // during design (score 0.056), kept as an assertion below so a
    // change to tokenize()/scoring that drifts this above the floor
    // fails loudly here instead of silently stopping to prove anything.
    const direct = recall(people.owner, "quick check on the hallway light switch situation please", { bumpUsage: false });
    const directMatch = direct.find((m) => m.record.id === seeded.value.id);
    expect(directMatch).toBeDefined();
    expect(directMatch!.score).toBeLessThan(MEMORY_CONTEXT_MIN_SCORE);
    expect(directMatch!.forceInclude).toBeFalsy();

    const { output } = await contextNode(stateFor(people.owner), { utterance: "quick check on the hallway light switch situation please" }, SIGNAL);
    expect(output.items.some((item) => item.source === "memory" && item.text === text)).toBe(false);
  });

  test("the same weak keyword-fallback match still surfaces when pinned", async () => {
    const text = "the household spare battery charger cable is stored inside the hallway closet cabinet";
    const seeded = remember(people.owner, { text, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5, pinned: true });
    if (!seeded.ok) throw new Error("setup failed");
    await __drainBackgroundWorkForTests();
    injectVector(seeded.value.id, [1], "mismatch", "mismatch-preprocess");

    const direct = recall(people.owner, "quick check on the hallway light switch situation please", { bumpUsage: false });
    const directMatch = direct.find((m) => m.record.id === seeded.value.id);
    expect(directMatch).toBeDefined();
    expect(directMatch!.score).toBeLessThan(MEMORY_CONTEXT_MIN_SCORE);
    expect(directMatch!.forceInclude).toBe(true);

    const { output } = await contextNode(stateFor(people.owner), { utterance: "quick check on the hallway light switch situation please" }, SIGNAL);
    expect(output.items.some((item) => item.source === "memory" && item.text === text)).toBe(true);
  });

  // A review of the first cut of this floor caught it checking only
  // `record.pinned`, silently dropping a weak-cosine ENTITY match
  // recall() itself force-included. MEM-AUDIT-03 (decision 6) then
  // ended that override: the live hub pulled every fact about a named
  // person on any message that said the name. An entity match now has
  // to clear ENTITY_MIN_COSINE in recall() itself, so a genuinely weak
  // one never reaches this floor at all, and one that does clear it
  // arrives boosted, well above 0.1, as a plain (non-forced) match.
  // The cosine is hand-injected (injectVector), the one honest way to
  // drive an entity match's real similarity where this test needs it.
  test("a weak entity match no longer surfaces by name alone; one at or above ENTITY_MIN_COSINE arrives boosted and clears the floor as a plain match", () => {
    const entity = remember(people.owner, { text: "Sprout: the family dog, a golden retriever", category: "thing", tier: "durable", scope: "household", source: "test", importance: 0.5, record_kind: "entity" });
    if (!entity.ok) throw new Error("setup failed");
    const weak = remember(people.owner, { text: "Sprout needs new dog tags engraved eventually", category: "event", tier: "episodic", scope: "household", source: "test", importance: 0 });
    const near = remember(people.owner, { text: "Sprout gets a walk around the block after dinner", category: "fact", tier: "episodic", scope: "household", source: "test", importance: 0 });
    if (!weak.ok || !near.ok) throw new Error("setup failed");
    injectVector(weak.value.id, [-1, 0, 0, 0]);
    injectVector(near.value.id, [0.5, Math.sqrt(0.75), 0, 0]);

    const matches = recall(people.owner, "Sprout", { bumpUsage: false, queryVector: { vector: new Float32Array([1, 0, 0, 0]), space: "test", dims: 4, preprocess: "v1" } });
    expect(matches.find((m) => m.record.id === weak.value.id)).toBeUndefined();
    const match = matches.find((m) => m.record.id === near.value.id);
    expect(match).toBeDefined();
    expect(match!.forceInclude).toBeFalsy();
    expect(match!.score).toBeGreaterThanOrEqual(MEMORY_CONTEXT_MIN_SCORE);

    const kept = matches.filter((m) => m.forceInclude || m.score >= MEMORY_CONTEXT_MIN_SCORE);
    expect(kept.map((m) => m.record.id)).toContain(near.value.id);
    expect(kept.map((m) => m.record.id)).not.toContain(weak.value.id);
  });
});

// THIN-0D (rule 12, port before delete; fixes part of #204): on the
// robot, a speaker the body cannot name gets no signed-in person's
// memories. The old path derives this from effectiveBand() (turnContext.ts):
// a robot turn is anonymous unless speaker_evidence names the signed-in
// person. Same fixtures as above, driven through contextNode itself.
describe("contextNode: THIN-0D, an unidentified robot speaker is anonymous", () => {
  const PERSONAL = "Sage likes noodles with extra chili for dinner";
  const SHARED = "The household eats noodles for dinner on Fridays";
  const ADULTS_ONLY = "The household noodles for dinner budget is tight this month";
  const PROFILE = "Sage is a night owl who eats noodles for dinner";
  const ASK = "should we eat noodles for dinner";

  async function seedHousehold(): Promise<void> {
    const rows = [
      remember(people.owner, { text: PERSONAL, category: "fact", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.5 }),
      remember(people.owner, { text: SHARED, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5, child_disclosure: "child_ok" }),
      remember(people.owner, { text: ADULTS_ONLY, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5, child_disclosure: "adult_only" }),
      // MEM-AUDIT-01: a standing identity fact of the speaker's own is what the profile card shows.
      remember(people.owner, { text: PROFILE, category: "identity", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.9, pinned: true }),
    ];
    const texts = [PERSONAL, SHARED, ADULTS_ONLY, PROFILE];
    for (const [i, row] of rows.entries()) {
      if (!row.ok) throw new Error("setup failed");
      await embedMemoryRecordSafely(row.value.id, texts[i]!);
    }
  }

  function robotState(evidence: TurnState["speakerEvidence"]): TurnState {
    return withTurnDefaults({ actor: people.owner, surface: "robot", conversationId: "", speakerEvidence: evidence } as TurnState);
  }

  const texts = (items: { source: string; text: string }[], source: string) => items.filter((i) => i.source === source).map((i) => i.text);

  test("no speaker evidence: none of the signed-in person's memories or profile, no adult-only household record", async () => {
    await seedHousehold();
    const { output } = await contextNode(robotState(null), { utterance: ASK }, SIGNAL);
    expect(texts(output.items, "memory")).not.toContain(PERSONAL);
    expect(texts(output.items, "memory")).not.toContain(ADULTS_ONLY);
    expect(texts(output.items, "memory")).toContain(SHARED);
    expect(texts(output.items, "profile")).toEqual([]);
  });

  test("evidence naming someone else, or level unknown, is anonymous too", async () => {
    await seedHousehold();
    const other = await contextNode(robotState({ person: people.child.id, basis: "voice", level: "confirmed" }), { utterance: ASK }, SIGNAL);
    expect(texts(other.output.items, "memory")).not.toContain(PERSONAL);
    const unknown = await contextNode(robotState({ person: null, basis: "unknown", level: "unknown" }), { utterance: ASK }, SIGNAL);
    expect(texts(unknown.output.items, "memory")).not.toContain(PERSONAL);
    expect(texts(unknown.output.items, "profile")).toEqual([]);
  });

  test("an identified speaker still recalls their own memories and profile", async () => {
    await seedHousehold();
    const { output } = await contextNode(robotState({ person: people.owner.id, basis: "voice", level: "confirmed" }), { utterance: ASK }, SIGNAL);
    expect(texts(output.items, "memory")).toContain(PERSONAL);
    expect(texts(output.items, "profile")).toContain(PROFILE);
  });

  test("a non-robot surface is unchanged, evidence or not", async () => {
    await seedHousehold();
    const { output } = await contextNode(withTurnDefaults({ actor: people.owner, surface: "chat", conversationId: "" } as TurnState), { utterance: ASK }, SIGNAL);
    expect(texts(output.items, "memory")).toContain(PERSONAL);
    expect(texts(output.items, "profile")).toContain(PROFILE);
  });
});

// THIN-0N (rules 0 and 12): the reasoning decision reads the speaker's
// effective band too. AGE-ROUTING-REMOVE-01: the surface rule outranks the pass, so a robot
// turn is withheld for "surface" whoever speaks (tests/ageRouting01.test.ts covers the pass).
describe("decideReasoning: THIN-0N, an unidentified robot speaker is the child band", () => {
  test("a robot turn is withheld for surface whoever speaks, identified or not; a non-robot surface is unchanged", () => {
    const anon = { actor: people.owner, surface: "robot", spoken: true, speakerEvidence: null } as TurnState;
    expect(decideReasoning(anon).withheld_for).toBe("surface");
    const known = { ...anon, speakerEvidence: { person: people.owner.id, basis: "voice", level: "confirmed" } } as TurnState;
    expect(decideReasoning(known).withheld_for).toBe("surface");
    expect(decideReasoning({ actor: people.owner, surface: "chat", spoken: false } as TurnState)).toEqual({ emit: true, withheld_for: null });
  });
});

// THIN-0B (rules 0 and 12; fixes part of #204): when the age projection
// withholds a household record from a child or teen, the model is told
// and the plan points to a trusted adult (SAFETY.md's Santa case). The
// old path counts the withheld records in recall() (withheldForBand) and
// feeds planFor(); the default path hard-coded the flag to false.
describe("contextNode: THIN-0B, a withheld record reaches the plan", () => {
  const SANTA = "Santa is bringing the bike and it is hidden in the garage closet";
  const ASK = "what is Santa bringing us for Christmas";

  async function seedSanta(): Promise<void> {
    const seeded = remember(people.owner, { text: SANTA, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5, sensitive: true, child_disclosure: "adult_only" });
    if (!seeded.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(seeded.value.id, SANTA);
  }

  function stateFor(actor: BenchPeople["owner"], utterance: string): TurnState {
    const signal = classifyTurnSignal({ text: utterance, ageBand: speakerAgeBand(actor, new Date()), commandOpeners: new Set<string>() });
    const planBasis = { signal, surface: "chat", surfaceClass: "written", brevity: false, companion: { directness: "direct", engagement: "balanced", complexity: "standard" }, band: speakerAgeBand(actor, new Date()), deferred: false, disclosureWithheld: false } as TurnState["planBasis"];
    return withTurnDefaults({ actor, surface: "chat", conversationId: "", utterance, signal, planBasis, plan: planFor({ ...planBasis, evidence: { choices: 0, sources: 0, deliverable: false } }) } as TurnState);
  }

  test("a child's question whose matching household record is withheld marks the plan: some_withheld, offer_to_ask, and the record stays out of the context", async () => {
    await seedSanta();
    const state = stateFor(people.child, ASK);
    const { output } = await contextNode(state, { utterance: ASK }, SIGNAL);
    expect(output.items.map((i) => i.text)).not.toContain(SANTA);
    applyContext(state, output);
    expect(state.plan.content_disclosure).toBe("some_withheld");
    expect(state.plan.trusted_adult_move).toBe("offer_to_ask");
    expect(state.plan.moves.defer).toBe("required");
  });

  test("the same question from an adult is unchanged: the record is read and the plan says full", async () => {
    await seedSanta();
    const state = stateFor(people.owner, ASK);
    const { output } = await contextNode(state, { utterance: ASK }, SIGNAL);
    expect(output.items.map((i) => i.text)).toContain(SANTA);
    applyContext(state, output);
    expect(state.plan.content_disclosure).toBe("full");
    expect(state.plan.trusted_adult_move).toBe("none");
  });

  test("a child's turn with nothing withheld is unchanged", async () => {
    await seedSanta();
    const text = "how do I make a paper airplane";
    const state = stateFor(people.child, text);
    const { output } = await contextNode(state, { utterance: text }, SIGNAL);
    applyContext(state, output);
    expect(state.plan.content_disclosure).toBe("full");
    expect(state.plan.trusted_adult_move).toBe("none");
  });
});
