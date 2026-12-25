// Talk timing, step 3: the addressed gate shows its doubt with the robot's body. A talked-about line earns a glance, a could-be line
// earns a turn and a head tilt, and the offered line is answered when the same voice keeps talking to the robot. No words either way.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { gateOutcome, makeAddressedGate } from "@/lib/robotAddressedGate";
import type { AddressedJudge, JudgeReading } from "@/lib/robotAddressed";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import { summarizeEvidence } from "@/lib/robotSourceEvidence";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { evidenceSamples } from "./fixtures/robotAddressedScript";

const DEVICE = "addressed-offer-robot";
const scope = `device:${DEVICE}`;
const A = 0.5;
const TV = 4.0;

function setOff(): void {
  setOn();
  db.update(settingsValues).set({ value: "false" }).where(eq(settingsValues.scope, scope)).run();
  __resetSettingsCacheForTests();
}
function setOn(): void {
  db.insert(settingsValues).values({ scope, key: ROBOT_ADDRESSED_KEY, value: "true", setBy: null, hlc: "20261214T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: "true" } }).run();
  __resetSettingsCacheForTests();
}
function clearDevice(): void {
  db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run();
  __resetSettingsCacheForTests();
}

const couldBe: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "none" };
const sideTalk: JudgeReading = { style: "conversation", could_be_for_me: "no", name_use: "none" };
const broadcast: JudgeReading = { style: "broadcast", could_be_for_me: "no", name_use: "none" };

let now = 1_000_000;
let logs: string[] = [];
let readings = new Map<string, JudgeReading>();
const judge: AddressedJudge = async (ctx) => readings.get(ctx.text) ?? couldBe;
const gate = () => makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], judge, now: () => now, log: (line) => logs.push(line), judgeTimeoutMs: 200, personId: "person" });

beforeEach(() => { now = 1_000_000; logs = []; readings = new Map(); clearAttentionStates(); resetOfferStates(); clearDevice(); setOn(); });
afterEach(() => { clearAttentionStates(); resetOfferStates(); clearDevice(); });

describe("the offer", () => {
  test("a could-be line sends the offer cue toward the voice and is not answered", async () => {
    const d = await gate().decide({ text: "Is it going to rain today?", directionRad: A });
    expect(d?.verdict).toBe("offer");
    expect(d?.cues).toEqual([{ type: "cue", cue: "offer", bearing_rad: A }]);
    expect(d?.offer).toBe("offer");
    expect(d?.answerText).toBeUndefined();
    expect(logs.at(-1)).toContain(" offer=offer cue=offer");
    expect(logs.at(-1)).not.toContain("rain");
  });

  test("the same voice talking to it again within the window answers both lines and relaxes the head", async () => {
    const g = gate();
    await g.decide({ text: "Is it going to rain today?", directionRad: A });
    now += 2000;
    const d = await g.decide({ text: "Tomorrow I mean.", directionRad: A });
    expect(d?.verdict).toBe("answer");
    expect(d?.answerText).toBe("Is it going to rain today? Tomorrow I mean.");
    expect(d?.cues).toEqual([{ type: "cue", cue: "relax" }]);
    expect(d?.offer).toBe("offer_accepted");
    expect(logs.at(-1)).toContain("verdict=answer");
    expect(logs.at(-1)).toContain(" offer=offer_accepted cue=relax");
  });

  test("an accepted offer makes that voice the one being answered, so its next line is a follow-up", async () => {
    const g = gate();
    await g.decide({ text: "Is it going to rain today?", directionRad: A });
    now += 2000;
    await g.decide({ text: "Tomorrow I mean.", directionRad: A });
    g.robotReplying();
    g.robotReplied("No rain tomorrow.");
    now += 3000;
    readings.set("And on Friday?", sideTalk);
    const d = await g.decide({ text: "And on Friday?", directionRad: A });
    expect(d?.verdict).toBe("answer");
    expect(d?.reason).toBe("follow_up");
  });

  test("nobody takes it: the line is never answered, and a second offer waits out the 20 seconds", async () => {
    const g = gate();
    await g.decide({ text: "Is it going to rain today?", directionRad: A });
    now += 8000;
    const d = await g.decide({ text: "Did you feed the cat?", directionRad: A });
    expect(d?.verdict).toBe("offer");
    expect(d?.offer).toBe("offer_gap");
    expect(d?.cues).toBeUndefined();
    expect(d?.answerText).toBeUndefined();
    expect(logs.at(-1)).toContain(" offer=offer_gap cue=none");
  });

  test("a next line that is not for the robot does not accept, and ends the offer", async () => {
    const g = gate();
    await g.decide({ text: "Is it going to rain today?", directionRad: A });
    now += 2000;
    readings.set("No, the other one.", sideTalk);
    const d = await g.decide({ text: "No, the other one.", directionRad: A });
    expect(d?.verdict).toBe("ignore");
    expect(d?.offer).toBe("broadcast");
    expect(d?.answerText).toBeUndefined();
    now += 500;
    const late = await g.decide({ text: "Tomorrow I mean.", directionRad: A });
    expect(late?.verdict).toBe("offer");
    expect(late?.offer).toBe("offer_gap");
    expect(late?.answerText).toBeUndefined();
  });

  test("a next line from a place the robot looked at and found empty does not accept", async () => {
    const g = gate();
    await g.decide({ text: "Is it going to rain today?", directionRad: A });
    now += 2000;
    const d = await g.decide({ text: "Tomorrow I mean.", directionRad: A, evidence: summarizeEvidence(evidenceSamples("empty")) });
    expect(d?.verdict).not.toBe("answer");
    expect(d?.answerText).toBeUndefined();
    expect(d?.offer).toBe("broadcast");
  });

  test("a voice from somewhere else does not accept", async () => {
    const g = gate();
    await g.decide({ text: "Is it going to rain today?", directionRad: A });
    now += 2000;
    const d = await g.decide({ text: "I think so.", directionRad: 2.5 });
    expect(d?.verdict).toBe("offer");
    expect(d?.offer).toBe("offer_pending");
    expect(d?.cues).toBeUndefined();
    expect(d?.answerText).toBeUndefined();
  });

  test("a TV that keeps sounding like a question gets two tilts and then none, and never an answer", async () => {
    const g = gate();
    const seen: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const d = await g.decide({ text: `Who wants to win big tonight, round ${i}?`, directionRad: TV });
      expect(d?.verdict).not.toBe("answer");
      seen.push(d?.cues?.map((c) => c.cue).join(",") ?? "none");
      now += 25_000;
    }
    expect(seen).toEqual(["offer", "offer", "none", "none", "none", "none", "none", "none"]);
    expect(logs[2]).toContain(" offer=direction_muted cue=none");
  });

  test("a broadcast line right after the tilt ends the offer", async () => {
    const g = gate();
    await g.decide({ text: "Who wants to win big tonight?", directionRad: TV });
    now += 2000;
    readings.set("We will be right back after these messages.", broadcast);
    const d = await g.decide({ text: "We will be right back after these messages.", directionRad: TV });
    expect(d?.verdict).toBe("ignore");
    expect(d?.offer).toBe("broadcast");
    expect(d?.cues).toBeUndefined();
  });

  test("the rules-only path offers too", () => {
    const d = gate().decideSync({ text: "Reachy is that right", directionRad: A });
    expect(d?.verdict).toBe("offer");
    expect(d?.cues).toEqual([{ type: "cue", cue: "offer", bearing_rad: A }]);
  });
});

describe("the notice", () => {
  test("talked about: one glance toward the voice, no reply, and no second glance for 30 seconds", async () => {
    const g = gate();
    const first = await g.decide({ text: "Ask Reachy later.", directionRad: A });
    expect(first?.verdict).toBe("notice");
    expect(first?.cues).toEqual([{ type: "cue", cue: "notice", bearing_rad: A }]);
    expect(logs.at(-1)).toContain(" offer=notice cue=notice");
    now += 5000;
    const second = await g.decide({ text: "Reachy's battery is low.", directionRad: A });
    expect(second?.verdict).toBe("notice");
    expect(second?.offer).toBe("notice_gap");
    expect(second?.cues).toBeUndefined();
    now += 30_000;
    const third = await g.decide({ text: "Ask Reachy later.", directionRad: A });
    expect(third?.cues).toEqual([{ type: "cue", cue: "notice", bearing_rad: A }]);
  });
});

describe("what does not change", () => {
  test("a line addressed by name is answered as before, with no cue and no joined text", async () => {
    const d = await gate().decide({ text: "Reachy, what time is it?", directionRad: A });
    expect(d?.verdict).toBe("answer");
    expect(d?.reason).toBe("name_address");
    expect(d?.cues).toBeUndefined();
    expect(d?.answerText).toBeUndefined();
    expect(d?.offer).toBe("addressed");
  });

  test("with the switch off nothing is decided and no offer is kept", async () => {
    clearDevice();
    setOff();
    const g = gate();
    expect(await g.decide({ text: "Is it going to rain today?", directionRad: A })).toBeNull();
    setOn();
    now += 2000;
    const d = await g.decide({ text: "Tomorrow I mean.", directionRad: A });
    expect(d?.verdict).toBe("offer");
    expect(d?.answerText).toBeUndefined();
  });
});

describe("what the duplex session is told", () => {
  test("gateOutcome turns a decision into the session's instruction", () => {
    expect(gateOutcome(null)).toBe("allow");
    expect(gateOutcome({ verdict: "answer", reason: "name_address" })).toBe("allow");
    // TURN-LINE-01: a drop carries the gate's reason so the turn's log line can say why the robot stayed quiet; the session reads only `action`.
    expect(gateOutcome({ verdict: "ignore", reason: "judge_not_for_me" })).toEqual({ action: "drop", reason: "judge_not_for_me" });
    expect(gateOutcome({ verdict: "offer", reason: "judge_could_be", cues: [{ type: "cue", cue: "offer", bearing_rad: A }] })).toEqual({ action: "drop", reason: "judge_could_be", cues: [{ type: "cue", cue: "offer", bearing_rad: A }] });
    expect(gateOutcome({ verdict: "answer", reason: "judge_could_be", answerText: "One. Two.", cues: [{ type: "cue", cue: "relax" }] })).toEqual({ action: "allow", text: "One. Two.", cues: [{ type: "cue", cue: "relax" }] });
  });

  test("both duplex gates hand the decision to gateOutcome", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "duplexDeps.ts"), "utf8");
    const sync = source.slice(source.indexOf("function utteranceGate"), source.indexOf("async function safetyFirstGate"));
    const asyncGate = source.slice(source.indexOf("async function safetyFirstGate"), source.indexOf("async function* reply"));
    expect(sync).toContain("return gateOutcome(");
    expect(asyncGate).toContain("return gateOutcome(");
  });
});
