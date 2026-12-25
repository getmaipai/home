// OVERHEARD-01: a robot that heard a person speak, then was looked at by that person, may take the heard clip as the start of the turn.
// The settings, and the judgement of the clip (answer, ask, or drop). Age, quiet hours, media and may-address gates still apply.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import type { AddressedJudge, JudgeContext, JudgeReading } from "@/lib/robotAddressed";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { summarizeEvidence } from "@/lib/robotSourceEvidence";
import { evidenceSamples } from "./fixtures/robotAddressedScript";
import { OVERHEARD_ENABLED_KEY, OVERHEARD_WINDOW_KEY } from "@/settings/robotOverheardKeys";

const DEVICE = "overheard-test-robot";
const scope = `device:${DEVICE}`;

function setDevice(key: string, value: unknown): void {
  const text = JSON.stringify(value);
  db.insert(settingsValues).values({ scope, key, value: text, setBy: null, hlc: "20261223T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: text } }).run();
  __resetSettingsCacheForTests();
}
function clearDevice(): void {
  db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run();
  __resetSettingsCacheForTests();
}

let now = 1_000_000;
let judged: JudgeContext[] = [];
const reading = (could: JudgeReading["could_be_for_me"], style: JudgeReading["style"] = "conversation"): AddressedJudge => async (ctx) => {
  judged.push(ctx);
  return { style, could_be_for_me: could, name_use: "none" };
};
const gate = (judge: AddressedJudge) => makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], judge, now: () => now, log: () => undefined, judgeTimeoutMs: 200, personId: "person" });
const adult = { secondsBeforeLook: 2, speakerKnown: true, speakerAdult: true };

beforeEach(() => { resetOfferStates(); now = 1_000_000; judged = []; clearAttentionStates(); clearDevice(); setDevice(ROBOT_ADDRESSED_KEY, true); });
afterEach(() => { clearAttentionStates(); clearDevice(); });

describe("the overheard settings", () => {
  test("the switch is a device setting, on by default (rule D1), shown in the robot's settings", () => {
    const key = getRegistryKey(OVERHEARD_ENABLED_KEY);
    expect(OVERHEARD_ENABLED_KEY).toBe("robot.overheard.enabled");
    expect(key?.scope).toBe("device");
    expect(key?.selector).toBe("boolean");
    expect(key?.default).toBe(true);
    expect(key?.label).toBe("Answer what you said just before you looked at it");
    expect(key?.lives_in).toBe("robot.hello");
    expect(key?.honoured_by).toEqual(["home", "bot"]);
  });

  test("the window is 1 to 10 seconds, default 4", () => {
    const key = getRegistryKey(OVERHEARD_WINDOW_KEY);
    expect(OVERHEARD_WINDOW_KEY).toBe("robot.overheard.window_seconds");
    expect(key?.scope).toBe("device");
    expect(key?.selector).toBe("number");
    expect(key?.default).toBe(4);
    expect(key?.range).toMatchObject({ min: 1, max: 10, step: 1 });
    expect(key?.lives_in).toBe("robot.hello");
    expect(key?.honoured_by).toEqual(["home", "bot"]);
  });
});

describe("judging an overheard clip", () => {
  test("a weather question from a known adult is answered, and the judge is told it was overheard and how long before the look", async () => {
    const g = gate(reading("yes"));
    const decision = await g.decide({ text: "Is it supposed to rain tomorrow?", overheard: adult });
    expect(decision?.verdict).toBe("answer");
    expect(decision?.reason).toBe("overheard_answer");
    expect(judged[0]!.overheard).toEqual({ secondsBeforeLook: 2 });
  });

  test("talk about a call, said to someone else, is dropped silently", async () => {
    const g = gate(reading("no"));
    const decision = await g.decide({ text: "I told him I would call.", overheard: adult });
    expect(decision?.verdict).toBe("ignore");
    expect(decision?.reason).toBe("overheard_drop");
    expect(decision?.cues).toBeUndefined();
  });

  test("a murmur the judge cannot place makes the robot ask", async () => {
    const g = gate(reading("unsure"));
    const judged = await g.decide({ text: "Hmm, maybe the, uh, thing.", overheard: adult });
    expect(judged?.cues).toBeUndefined(); // judging alone does nothing
    const decision = judged?.commit ? judged.commit() : judged;
    expect(decision?.verdict).toBe("offer");
    expect(decision?.reason).toBe("overheard_ask");
    expect(decision?.cues?.map((cue) => cue.cue)).toEqual(["offer"]);
  });

  test("a broadcast voice is dropped, and a judge that fails never answers", async () => {
    expect((await gate(reading("yes", "broadcast")).decide({ text: "Is it going to rain tomorrow?", overheard: adult }))?.verdict).toBe("ignore");
    const failing: AddressedJudge = async () => null;
    expect((await gate(failing).decide({ text: "Is it going to rain tomorrow?", overheard: adult }))?.verdict).toBe("ignore");
  });

  test("a child or an unknown speaker is never answered straight off: a clear question only asks, anything else is dropped", async () => {
    const unknown = { secondsBeforeLook: 2, speakerKnown: false, speakerAdult: false };
    const child = { secondsBeforeLook: 2, speakerKnown: true, speakerAdult: false };
    for (const overheard of [unknown, child]) {
      resetOfferStates(); // a dropped clip no longer touches a pending offer, so each speaker starts clean
      expect((await gate(reading("yes")).decide({ text: "Is it going to rain tomorrow?", overheard }))?.verdict).toBe("offer");
      expect((await gate(reading("unsure")).decide({ text: "Hmm, the thing.", overheard }))?.verdict).toBe("ignore");
    }
    // Seen facing the robot at the voice (the strict test a normal wake faces), a child or an unknown voice may be answered.
    const seen = summarizeEvidence(evidenceSamples("face"));
    for (const overheard of [unknown, child]) {
      expect((await gate(reading("yes")).decide({ text: "Is it going to rain tomorrow?", overheard, evidence: seen }))?.verdict).toBe("answer");
    }
  });

  test("the name still answers, even from an unknown voice's clip only as an ask", async () => {
    const g = gate(reading("unsure"));
    expect((await g.decide({ text: "Reachy, what time is it?", overheard: adult }))?.verdict).toBe("answer");
    const strict = await gate(reading("unsure")).decide({ text: "Reachy, what time is it?", overheard: { secondsBeforeLook: 1, speakerKnown: false, speakerAdult: false } });
    expect(strict?.verdict).toBe("offer");
  });

  test("the clip never spends the wake: the line the person says next is still taken", async () => {
    const g = gate(reading("no"));
    g.woke();
    expect((await g.decide({ text: "I told him I would call.", overheard: adult }))?.verdict).toBe("ignore");
    expect(g.wokePending()).toBe(true);
    expect((await g.decide({ text: "what is the weather" }))?.reason).toBe("woke");
  });

  test("the address switch off for the robot decides nothing", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, false);
    expect(await gate(reading("yes")).decide({ text: "Is it going to rain tomorrow?", overheard: adult })).toBeNull();
  });
});
