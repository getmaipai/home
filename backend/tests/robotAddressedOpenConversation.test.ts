// Three owner reports from one evening on the robot, driven through the real gate: in an open conversation an unsure judge and a person
// looking at the robot is an answer; a mis-heard name counts by its sound, never by a list; and "judge failed" came from a second judge
// call queued behind the early one on the judge's one slot.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate, type AddressedGate } from "@/lib/robotAddressedGate";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import type { AddressedJudge, JudgeContext, JudgeReading } from "@/lib/robotAddressed";
import type { EvidenceSummary } from "@/lib/robotSourceEvidence";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";

const DEVICE = "open-conversation-robot";
const scope = `device:${DEVICE}`;
const A = 0.5;
let now = 1_000_000;
let judged: JudgeContext[] = [];

const looking: EvidenceSummary = { samples: 5, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false };
const notLooking: EvidenceSummary = { samples: 5, faceAtVoice: false, looked: false, noFaceAtVoice: false, faceElsewhere: false };
/** A line too long for the rules to call a follow-up, so the judge decides it. */
const LONG = "I was thinking we could maybe do that other thing again some time later on";

const says = (over: Partial<JudgeReading>): AddressedJudge => async (ctx) => { judged.push(ctx); return { style: "conversation", could_be_for_me: "unsure", name_use: "none", ...over }; };
const gate = (judge: AddressedJudge, name = "Reachy"): AddressedGate => makeAddressedGate({ deviceId: DEVICE, names: () => [name], judge, now: () => now, log: () => {}, judgeTimeoutMs: 200, personId: "person" });
/** The robot says something that is not a question, so no reply is expected by rule. */
const robotSpoke = (g: AddressedGate): void => { g.robotReplying(); g.robotReplied("Here is the forecast."); now += 2000; };

function clear(): void { db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run(); __resetSettingsCacheForTests(); }
beforeEach(() => {
  resetOfferStates(); clearAttentionStates(); clear(); now = 1_000_000; judged = [];
  db.insert(settingsValues).values({ scope, key: ROBOT_ADDRESSED_KEY, value: "true", setBy: null, hlc: "20261214T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() }).run();
  __resetSettingsCacheForTests();
});
afterEach(() => { clearAttentionStates(); clear(); });

describe("an open conversation with a person looking at the robot", () => {
  test("an unsure judge answers", async () => {
    const g = gate(says({}));
    robotSpoke(g);
    expect(await g.decide({ text: LONG, directionRad: A, evidence: looking })).toMatchObject({ verdict: "answer", reason: "follow_up_looking" });
  });
  for (const [what, evidence] of [["not looking", notLooking], ["no evidence", undefined], ["evidence with no samples", { ...looking, samples: 0 }]] as const) {
    test(`${what} is not looking`, async () => {
      const g = gate(says({}));
      robotSpoke(g);
      expect((await g.decide({ text: LONG, directionRad: A, ...(evidence ? { evidence } : {}) }))?.verdict).toBe("ignore");
    });
  }
  test("before the robot has spoken, looking changes nothing", async () => {
    expect((await gate(says({})).decide({ text: LONG, directionRad: A, evidence: looking }))?.verdict).toBe("ignore");
  });
  test("long after the robot spoke, looking changes nothing", async () => {
    const g = gate(says({}));
    robotSpoke(g);
    now += 120_000;
    expect((await g.decide({ text: LONG, directionRad: A, evidence: looking }))?.verdict).toBe("ignore");
  });
  for (const over of [{ style: "broadcast" }, { could_be_for_me: "no" }, { name_use: "about" }] as const) {
    test(`a judge that says ${Object.values(over)[0]} is obeyed`, async () => {
      const g = gate(says(over));
      robotSpoke(g);
      expect((await g.decide({ text: LONG, directionRad: A, evidence: looking }))?.verdict).toBe("ignore");
    });
  }
});

describe("a mis-heard name counts by its sound", () => {
  test("another robot's name heard with the same sound is its name", async () => {
    expect(await gate(says({}), "Rivet").decide({ text: "Hey Rivett.", directionRad: A })).toMatchObject({ verdict: "answer", reason: "name_address" });
  });
  test("a looser hearing said to the robot is answered", async () => {
    expect(await gate(says({ name_use: "to" })).decide({ text: "Rishi can you hear me", directionRad: A })).toMatchObject({ verdict: "answer", reason: "judge_to" });
    expect(judged[0]?.names).toContain("rishi");
  });
  test("a looser hearing talked about is not answered", async () => {
    expect(await gate(says({ name_use: "about" })).decide({ text: "Rishi is acting weird today", directionRad: A })).toMatchObject({ verdict: "notice", reason: "judge_about" });
  });
  test("a looser hearing from a television is not answered", async () => {
    expect((await gate(says({ name_use: "to", style: "broadcast" })).decide({ text: "Rishi can you hear me", directionRad: A }))?.verdict).not.toBe("answer");
  });
  test("a word that only rhymes is not the name", async () => {
    expect((await gate(says({ name_use: "to" })).decide({ text: "Peachy can you hear me", directionRad: A }))?.verdict).not.toBe("answer");
  });
});

describe("the early judge call does not make the real one time out", () => {
  /** One slot, as the judge engine has: each call waits for the one in front, unless that one is cancelled. */
  function oneSlot(ms: number): { judge: AddressedJudge; calls: () => number; cancelled: () => number } {
    let tail: Promise<unknown> = Promise.resolve();
    let calls = 0, cancelled = 0;
    const judge: AddressedJudge = (_ctx, signal) => {
      calls += 1;
      const run = tail.then(() => new Promise<JudgeReading | null>((resolve) => {
        if (signal?.aborted) { resolve(null); return; }
        const timer = setTimeout(() => resolve({ style: "conversation", could_be_for_me: "no", name_use: "none" }), ms);
        signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(null); });
      }));
      signal?.addEventListener("abort", () => { cancelled += 1; });
      tail = run;
      return run;
    };
    return { judge, calls: () => calls, cancelled: () => cancelled };
  }
  test("a line that only aged since the early call reuses it", async () => {
    const slot = oneSlot(120);
    const g = gate(slot.judge);
    await g.decide({ text: "He said the bus was late again today", directionRad: A });
    now += 3000;
    g.prefetch(LONG, A);
    now += 1500;
    expect((await g.decide({ text: LONG, directionRad: A }))?.reason).toBe("judge_not_for_me");
    expect(slot.calls()).toBe(2);
  });
  test("an early call for other words is cancelled, so the real one is not queued behind it", async () => {
    const slot = oneSlot(120);
    const g = gate(slot.judge);
    g.prefetch("I was thinking we could", A);
    expect((await g.decide({ text: LONG, directionRad: A }))?.reason).toBe("judge_not_for_me");
    expect(slot.cancelled()).toBe(1);
  });
});
