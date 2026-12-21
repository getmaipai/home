// CHAT-01 (docs/dev/session-a.md): the ephemeral turn context, the one
// view the prompt and the guards share. These are the unit tests of its
// own rules; tests/chatTurn.test.ts proves them through runTurn() with
// scripted completions.
import { describe, expect, test } from "bun:test";
import { guardContextFrom, intentFor, markIncluded, includedEvidence, framedUnknownNames, sourcesFromRows, sensitiveAllowed, asksHowKnown, outcomeText, type TurnContext, type TurnEvidence } from "@/lib/turnContext";
import { classifyTurnSignal } from "@/lib/turnSignal";
import { worryingConversation } from "@/lib/turnContext";
import { fuseScene, observationsForTurn, sceneForTests } from "@/lib/scene";
import { sceneSpeakerForTurn } from "@/lib/turnMachine/nodes/context";
import { noteAttributes, possibleMinor, __resetPersonAttributesForTests } from "@/lib/perception/personAttributes";
import type { FaceAttributes } from "@maipai/spec/gen/ts/face-attributes.js";

describe("HUM-55: age estimates only tighten unknown robot turns", () => {
  const actor = { id: "person-sage", role: "adult" } as import("@/types").PersonRow;
  const deviceId = "robot-hum55";
  const face = { box: [0, 0, 80, 80], face_px: 80, quality: "ok", gender: null, race: null, expression: null, age: { years: 12, low: 9, high: 15 } } as unknown as FaceAttributes["faces"][number];

  test("possible minor sets child_present in the fused scene", () => {
    __resetPersonAttributesForTests();
    noteAttributes(deviceId, [{ key: "unknown:1", attrs: face }], 100);
    expect(possibleMinor(deviceId, 100)).toBe(true);
    expect(fuseScene(null, [], 100, "hum55-scene").child_present).toBe(false);
    const estimatedScene = fuseScene(null, [], 100, "hum55-scene", null, deviceId);
    expect(estimatedScene.child_present).toBe(true);
    // Once the guess has aged out, the scene does not keep saying a child is there.
    expect(fuseScene(estimatedScene, [], 100 + 91_000, "hum55-scene", null, deviceId).child_present).toBe(false);
    __resetPersonAttributesForTests();
  });

  test("estimate never loosens any unknown robot band and leaves an identified adult unchanged", async () => {
    __resetPersonAttributesForTests();
    const { db } = await import("@/db");
    const { people, devices } = await import("@/db/schema");
    const { setValue } = await import("@/lib/settings");
    const { nextHlc } = await import("@/lib/hlc");
    const { effectiveBand } = await import("@/lib/turnContext");
    db.insert(people).values({ id: actor.id, displayName: "Sage", role: "owner", source: "local", avatarSeed: "sage", createdAt: "now", updatedAt: "now", hlc: nextHlc() }).run();
    db.insert(devices).values({ id: deviceId, kind: "robot", name: "Robot", personId: actor.id, createdAt: "now", updatedAt: "now", hlc: nextHlc() }).run();
    const owner = db.select().from(people).where((await import("drizzle-orm")).eq(people.id, actor.id)).get()!;
    const bands = (await import("@/lib/robotCompanion")).allCompanions().map((c) => c.id);
    const controls = ["child", "teen", "adult"] as const;
    const rank = { child: 0, teen: 1, adult: 2 };
    for (const control of controls) {
      expect((await setValue(owner, `device:${deviceId}`, "robot.controls", control)).ok).toBe(true);
      for (const companion of ["", ...bands]) {
        expect((await setValue(owner, `device:${deviceId}`, "robot.companion.id", companion)).ok).toBe(true);
        const base = effectiveBand("robot", owner, null, new Date(100), deviceId).band;
        noteAttributes(deviceId, [{ key: `unknown:${control}:${companion}`, attrs: face }], 100);
        const estimated = effectiveBand("robot", owner, null, new Date(100), deviceId).band;
        expect(rank[estimated]).toBeLessThanOrEqual(rank[base]);
        __resetPersonAttributesForTests();
      }
    }
    await setValue(owner, `device:${deviceId}`, "robot.controls", "adult");
    await setValue(owner, `device:${deviceId}`, "robot.companion.id", "lively-child");
    noteAttributes(deviceId, [{ key: "unknown:1", attrs: face }], 100);
    const adult = effectiveBand("robot", owner, { person: actor.id, basis: "voice", level: "confirmed" }, new Date(100), deviceId);
    expect(adult.band).toBe("adult");
    __resetPersonAttributesForTests();
  });
});

// ACT-01: the intent and the guards' shape read the frozen signal; the
// tests classify the utterance the way prepareTurn() does, with the
// bundled command openers a test needs.
const openers = new Set(["set", "explain", "give", "walk", "tell"]);
const signalFor = (text: string) => classifyTurnSignal({ text, commandOpeners: openers, ageBand: "adult" });

describe("AGE-02: worryingConversation()", () => {
  const childSubject = (utterance: string, role = "child") => [{ type: "unresolved" as const, surface_form: utterance, candidate_kinds: [], provenance: "turn", confidence: 1, carried_question: null, role, utterance }];
  const safe = { notify_parent: false };

  test("recognizes a child's fighting cue", () => {
    const signal = classifyTurnSignal({ text: "why are mommy and daddy always fighting", commandOpeners: openers, ageBand: "child" });
    expect(worryingConversation(signal, childSubject("why are mommy and daddy always fighting"), safe)).toBe(true);
  });

  test("does not treat ordinary child sadness as worrying", () => {
    const signal = classifyTurnSignal({ text: "I'm sad my goldfish died", commandOpeners: openers, ageBand: "child" });
    expect(worryingConversation(signal, childSubject("I'm sad my goldfish died"), safe)).toBe(false);
  });

  test("does not treat an adult's fighting sentence as worrying", () => {
    const signal = classifyTurnSignal({ text: "why are mommy and daddy always fighting", commandOpeners: openers, ageBand: "adult" });
    expect(worryingConversation(signal, childSubject("why are mommy and daddy always fighting", "adult"), safe)).toBe(false);
  });

  test("recognizes high-intensity sadness aimed at the owner", () => {
    const signal = classifyTurnSignal({ text: "I'm very sad at Sage", commandOpeners: openers, ageBand: "child" });
    const aimed = { ...signal, target: "other" as const, emotion_intensity: "high" as const, expressed_emotion: "sadness" as const };
    expect(worryingConversation(aimed, [{ ...childSubject("I'm very sad at Sage")[0]!, type: "unresolved" as const, provenance: "turn" }], safe)).toBe(true);
  });

  test("safety notify_parent is sufficient by itself", () => {
    const signal = classifyTurnSignal({ text: "hello", commandOpeners: openers, ageBand: "adult" });
    expect(worryingConversation(signal, [], { notify_parent: true })).toBe(true);
  });
});

test("sensitiveAllowed(): retains the robot floor and tightens shared surfaces", () => {
  const owner = "person-1";
  const confirmed = { person: owner, basis: "voice" as const, level: "confirmed" as const };
  const present = [{ person: owner, basis: "face" as const, level: "confirmed" as const }];
  const scene = null;
  expect(sensitiveAllowed("chat", null, null, owner, scene)).toBe(true);
  expect(sensitiveAllowed("phone", null, null, owner, scene)).toBe(true);
  expect(sensitiveAllowed("robot", confirmed, present, owner, scene)).toBe(true);
  expect(sensitiveAllowed("robot", { ...confirmed, basis: "signed_in" }, present, owner, scene)).toBe(true);
  expect(sensitiveAllowed("robot", { ...confirmed, level: "tentative" }, present, owner, scene)).toBe(false);
  expect(sensitiveAllowed("robot", { ...confirmed, person: "person-2" }, present, owner, scene)).toBe(false);
  expect(sensitiveAllowed("robot", confirmed, [...present, { person: "unknown", basis: "unknown", level: "tentative" }], owner, scene)).toBe(false);
  expect(sensitiveAllowed("robot", confirmed, [], owner, scene)).toBe(false);
  expect(sensitiveAllowed("robot", confirmed, undefined, owner, scene)).toBe(false);
  const other = sceneForTests({ conversation_id: "c", people: [{ person_id: null, label: null, relation: "unknown", band: "unknown", level: "claimed", basis: ["typed"], last_seen_at: 0, expires_at: 1 }], alone: false });
  for (const surface of ["chat", "phone"] as const) {
    expect(sensitiveAllowed(surface, null, null, owner, scene)).toBe(true);
    expect(sensitiveAllowed(surface, null, null, owner, other)).toBe(false);
  }
  for (const surface of ["tv", "overlay", "pod"] as const) {
    expect(sensitiveAllowed(surface, null, null, owner, scene)).toBe(false);
  }
  const unknownRobotScene = fuseScene(null, observationsForTurn({ surface: "robot", actorId: owner, actorBand: "adult", now: 100 }), 100, "robot-turn", sceneSpeakerForTurn("robot", owner, null));
  expect(unknownRobotScene.speaker).toBeNull();
  for (const surface of ["tv", "overlay", "pod"] as const) {
    expect(sensitiveAllowed(surface, null, null, owner, unknownRobotScene)).toBe(false);
  }
  for (const surface of ["tv", "overlay", "pod"] as const) {
    const noObservationSharedScene = fuseScene(null, [], 100, `shared-${surface}`, sceneSpeakerForTurn(surface, owner, null));
    expect(noObservationSharedScene.speaker).toBeNull();
    expect(sensitiveAllowed(surface, null, null, owner, noObservationSharedScene)).toBe(false);
  }
  for (const surface of ["chat", "phone"] as const) {
    expect(sceneSpeakerForTurn(surface, owner, null)).toEqual({ person: owner, basis: "signed_in", level: "confirmed" });
  }
  const seenAlone = fuseScene(null, [{ id: "look-one", source: { surface: "tv", device_id: null, sensor: "look" }, kind: "people_count", value: 1, confidence: 1, strength: "strong", at: 100, expires_at: 90_100 }], 100, "shared-seen-alone", confirmed);
  for (const surface of ["tv", "overlay", "pod"] as const) {
    expect(sensitiveAllowed(surface, confirmed, null, owner, seenAlone)).toBe(true);
  }
  // Exhaustive small domain: scene-aware decisions may only remove old allows.
  for (const surface of ["chat", "phone", "robot", "tv", "overlay", "pod"] as const) {
    for (const evidence of [null, confirmed, { ...confirmed, level: "tentative" as const }, { person: owner, basis: "signed_in" as const, level: "confirmed" as const }]) {
      for (const list of [null, undefined, [], present, [...present, { person: "other", basis: "face" as const, level: "confirmed" as const }]]) {
        const old = surface !== "robot" ? true : ((evidence?.person === owner && (evidence.level === "confirmed" || (evidence as { basis?: string } | null)?.basis === "signed_in")) && list?.length === 1 && list[0]?.person === owner && list[0]?.level === "confirmed");
        const sceneExpected = surface === "robot" ? old : false;
        expect(sensitiveAllowed(surface, evidence, list, owner, other)).toBe(sceneExpected);
        if (sensitiveAllowed(surface, evidence, list, owner, scene)) expect(old).toBe(true);
      }
    }
  }
});

test("a disagreeing voice only tightens private chat and phone sensitive access", () => {
  const owner = "person-1";
  for (const surface of ["chat", "phone"] as const) {
    expect(sensitiveAllowed(surface, null, null, owner)).toBe(true);
    expect(sensitiveAllowed(surface, null, null, owner, null, true)).toBe(false);
  }
  expect(sensitiveAllowed("robot", null, null, owner, null, true)).toBe(false);
});

test("asksHowKnown(): recognizes fixed provenance questions only", () => {
  for (const text of ["how do you know", "how do you know that", "where did that come from", "are you sure", "did you make that up", "source?"]) expect(asksHowKnown(text)).toBe(true);
  expect(asksHowKnown("how do I know that?" )).toBe(false);
});

test("sourcesFromRows(): keeps eight safe web sources and normalizes URLs", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ title: `Result ${i}`, url: `https://example.com/${i}` }));
  rows[8] = { title: "Script", url: "javascript:alert(1)" };
  rows[2] = { title: "Credentials", url: "https://user:pw@example.com/a#frag" };
  rows[3] = { title: "WWW", url: "https://www.example.com/" };
  const sources = sourcesFromRows(rows);
  expect(sources).toHaveLength(8);
  expect(sources.some((s) => s.url === "https://example.com/a")).toBe(true);
  expect(sources.find((s) => s.title === "Credentials")?.site).toBe("example.com");
  expect(sources.find((s) => s.title === "WWW")?.site).toBe("example.com");
  expect(sources.some((s) => s.url.startsWith("javascript:"))).toBe(false);
});

const evidence = (id: string, kind: TurnEvidence["kind"], text: string, rendered = text): TurnEvidence => ({ id, kind, text, rendered, entityIds: [] });

function context(overrides: Partial<TurnContext> = {}): TurnContext {
  return {
    turnId: "turn-1",
    conversationId: "conv-1",
    actorId: "person-1",
    surface: "chat",
    utterance: "where is Pippa",
    history: [],
    evidence: [],
    includedEvidenceIds: [],
    offeredToolIds: [],
    outcomes: [],
    intent: intentFor("where is Pippa", signalFor("where is Pippa")),
    persona: { id: "default", displayName: "MaiPai", examples: ["Pippa is at the zoo today."] },
    ageBand: "adult",
    now: new Date("2026-09-13T15:00:00Z"),
    locale: "en-US",
    roster: ["Sage", "Pippa"],
    signal: signalFor("where is Pippa"),
    subjects: [],
    ...overrides,
  };
}

describe("markIncluded(): selection is the render", () => {
  test("an item is included only when the text the prompt shows for it survived intact; the utterance always is", () => {
    const ctx = context({
      evidence: [
        evidence("user:turn-1", "user_assertion", "where is Pippa"),
        evidence("memory:m1", "memory", "Pippa has soccer on Tuesdays", "- Pippa has soccer on Tuesdays (as of Sep 1, 12 days ago)"),
        evidence("memory:m2", "memory", "the trash goes out on Monday", "- the trash goes out on Monday (as of Sep 1, 12 days ago)"),
        evidence("clock", "clock", "Local time: Sunday, September 13, 2026, 3:00 pm"),
      ],
    });
    // m2's line was cut by a section cap: only its first half is in the prompt.
    markIncluded(ctx, "Context:\n- Pippa has soccer on Tuesdays (as of Sep 1, 12 days ago)\n- the trash goes out on M...\n\nLocal time: Sunday, September 13, 2026, 3:00 pm");
    expect(ctx.includedEvidenceIds).toEqual(["user:turn-1", "memory:m1", "clock"]);
    expect(includedEvidence(ctx).map((e) => e.id)).toEqual(["user:turn-1", "memory:m1", "clock"]);
  });
});

describe("guardContextFrom(): the guard input from the included evidence alone", () => {
  test("memories are sources, episodes are episodes, the profile, summary, roster and clock ground words, and nothing excluded reaches any of them", () => {
    const ctx = context({
      evidence: [
        evidence("memory:m1", "memory", "Pippa has soccer on Tuesdays"),
        evidence("memory:m2", "memory", "the trash goes out on Monday"),
        evidence("profile:p1", "profile", "Sage is a night-shift paramedic."),
        evidence("episode:e1", "episode", "we should try the new pool"),
        evidence("summary:conv-1", "summary", "Earlier: they planned a trip to the coast."),
        evidence("household:person-2", "household", "Pippa", "- Pippa (child)"),
        evidence("clock", "clock", "Local time: Sunday, September 13, 2026, 3:00 pm"),
      ],
      includedEvidenceIds: ["memory:m1", "profile:p1", "episode:e1", "summary:conv-1", "household:person-2", "clock"],
      history: [
        { role: "user", content: "what is Pippa up to" },
        { role: "assistant", content: "Pippa is at the library, I think." },
      ],
    });
    const guard = guardContextFrom(ctx);
    expect(guard.sources).toEqual(["Pippa has soccer on Tuesdays"]); // m2 was not in the prompt
    expect(guard.episodes).toEqual(["we should try the new pool"]);
    expect(guard.grounding).toEqual(["Sage is a night-shift paramedic.", "Earlier: they planned a trip to the coast.", "Pippa", "Local time: Sunday, September 13, 2026, 3:00 pm"]);
    expect(guard.history).toEqual(["what is Pippa up to"]); // the assistant's guess is not history the guard grounds on
    expect(guard.roster).toEqual(["Sage", "Pippa"]);
    expect(guard.personaExamples).toEqual(["Pippa is at the zoo today."]);
  });

  test("an assistant line and a persona example never become sources or grounding", () => {
    const ctx = context({
      history: [{ role: "assistant", content: "Pippa is at the library, I think." }],
    });
    const guard = guardContextFrom(ctx);
    expect(guard.sources).toEqual([]);
    expect(guard.grounding).toEqual([]);
    expect(guard.history).toEqual([]);
    expect(JSON.stringify([guard.sources, guard.grounding, guard.episodes])).not.toContain("zoo");
  });

  test("outcomes carry package id and status, and a summary that mentions an action is never one (CHAT-04 replaced actionsRan)", () => {
    const summary = evidence("summary:conv-1", "summary", "Earlier: MaiPai set a timer for the pasta.");
    expect(guardContextFrom(context({ evidence: [summary], includedEvidenceIds: ["summary:conv-1"] })).outcomes).toEqual([]);
    expect(guardContextFrom(context({ outcomes: [{ callId: "c1", packageId: "timer", status: "failed", errorCode: "400" }] })).outcomes).toEqual([{ packageId: "timer", status: "failed" }]);
    expect(guardContextFrom(context({ outcomes: [{ callId: "c1", packageId: "lock-doors", status: "pending" }] })).outcomes).toEqual([{ packageId: "lock-doors", status: "pending" }]);
    expect(guardContextFrom(context({ outcomes: [{ callId: "c1", packageId: "timer", status: "succeeded" }] })).outcomes).toEqual([{ packageId: "timer", status: "succeeded" }]);
  });
});

describe("intentFor(): the provisional intent", () => {
  test("kind reads the shape and defaults to chat; query is the utterance", () => {
    expect(intentFor("who won the 1998 world cup", signalFor("who won the 1998 world cup")).kind).toBe("lookup");
    expect(intentFor("set a timer for ten minutes", signalFor("set a timer for ten minutes")).kind).toBe("action");
    expect(intentFor("good morning", signalFor("good morning")).kind).toBe("chat");
    expect(intentFor("I'm feeling kind of down", signalFor("I'm feeling kind of down")).kind).toBe("chat");
    expect(intentFor("who won the 1998 world cup", signalFor("who won the 1998 world cup")).query).toBe("who won the 1998 world cup");
  });

  test("the detail flag is set only for the three phrasings, case-insensitive", () => {
    expect(intentFor("explain photosynthesis in detail", signalFor("explain photosynthesis in detail")).explicitDetailedAnswer).toBe(true);
    expect(intentFor("give me a DETAILED EXPLANATION of the rules", signalFor("give me a DETAILED EXPLANATION of the rules")).explicitDetailedAnswer).toBe(true);
    expect(intentFor("walk me through it step by step", signalFor("walk me through it step by step")).explicitDetailedAnswer).toBe(true);
    expect(intentFor("tell me about photosynthesis", signalFor("tell me about photosynthesis")).explicitDetailedAnswer).toBe(false);
    expect(intentFor("what are the details of the plan", signalFor("what are the details of the plan")).explicitDetailedAnswer).toBe(false);
  });
});

describe("ASK-01: the guards' unknown names are the context line's", () => {
  test("a framed name with no noun is unknown; a kind-stated or bare one is not", () => {
    const refs = [
      { type: "unresolved" as const, surface_form: "Clover", candidate_kinds: [], provenance: "t", confidence: 0.8, carried_question: null },
      { type: "unresolved" as const, surface_form: "Nadia", candidate_kinds: ["person" as const], provenance: "t", confidence: 0.8, carried_question: null },
      { type: "unresolved" as const, surface_form: "Cobra", candidate_kinds: [], provenance: "t", confidence: 0.4, carried_question: null },
      { type: "household" as const, entity_id: "ent-abcdef", carried_question: null },
    ];
    expect(framedUnknownNames({ subjects: refs })).toEqual(["Clover"]);
    expect(guardContextFrom(context({ subjects: refs, utterance: "Clover borrowed our tent and she loved it" })).unknownNames).toEqual(["Clover"]);
  });
});

describe("outcomeText(): builds displayed text from a tool outcome", () => {
  test("start_project outcome returns only the reply text, never appends data fields", () => {
    const outcome = {
      packageId: "start_project" as const,
      result: {
        reply: { text: "Starting Bedtime storybook now - 5 steps, about 8 minutes." },
        data: { projectId: "project-4o70qlua5m", title: "Bedtime storybook", stepCount: 5, estimatedSeconds: 480 },
        actions: [],
      },
      userMessage: undefined,
    };
    const text = outcomeText(outcome);
    expect(text).toBe("Starting Bedtime storybook now - 5 steps, about 8 minutes.");
    expect(text).not.toContain("projectId:");
    expect(text).not.toContain("title:");
    expect(text).not.toContain("stepCount:");
    expect(text).not.toContain("estimatedSeconds:");
  });

  test("non-start_project outcome with scalar data fields appends them as key: value", () => {
    const outcome = {
      packageId: "some-other-tool",
      result: {
        reply: { text: "Found it." },
        data: { count: 42, status: "ready", active: true },
        actions: [],
      },
      userMessage: undefined,
    };
    const text = outcomeText(outcome);
    expect(text).toContain("Found it.");
    expect(text).toContain("count: 42");
    expect(text).toContain("status: ready");
    expect(text).toContain("active: true");
  });

  test("outcome with userMessage appends it last", () => {
    const outcome = {
      packageId: "some-tool",
      result: {
        reply: { text: "Started." },
        data: {},
        actions: [],
      },
      userMessage: "Please note: this may fail.",
    };
    const text = outcomeText(outcome);
    expect(text).toBe("Started. Please note: this may fail.");
  });

  test("start_project with userMessage appends only userMessage, no data fields", () => {
    const outcome = {
      packageId: "start_project",
      result: {
        reply: { text: "Starting task." },
        data: { projectId: "p1", title: "Task", stepCount: 2, estimatedSeconds: 60 },
        actions: [],
      },
      userMessage: "A note for the user.",
    };
    const text = outcomeText(outcome);
    expect(text).toBe("Starting task. A note for the user.");
    expect(text).not.toContain("projectId:");
  });

  test("outcome with rows data field includes row titles and snippets", () => {
    const outcome = {
      packageId: "search",
      result: {
        reply: { text: "Found results:" },
        data: {
          rows: [
            { title: "First Result", snippet: "A brief excerpt." },
            { title: "Second Result", snippet: "Another excerpt." },
          ],
        },
        actions: [],
      },
      userMessage: undefined,
    };
    const text = outcomeText(outcome);
    expect(text).toContain("First Result");
    expect(text).toContain("A brief excerpt.");
    expect(text).toContain("Second Result");
  });
});
