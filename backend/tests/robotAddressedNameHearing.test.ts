// Hearing the robot's name. On 2026-12-16 speech-to-text wrote "Richie" for "Reachy" in 43 of 54 name-like words on the
// robot surface, and three lines in a row were ignored although the judge read the name in them: the rules knew six
// spellings and missed the one that was written. NEAR-NAME replaced the list with a match by sound. The words of an ignored line are never kept, so the fix covers every
// same-sound spelling and offers instead of ignoring when the judge hears the name spoken to the robot. The reason
// "judge_name_unheard" on the decision row counts how often that happens.
import { describe, expect, test } from "bun:test";
import { decideFromJudge, nameUse, nameVariants, type AddressedInput, type JudgeReading } from "@/lib/robotAddressed";

const input = (text: string, extra: Partial<AddressedInput> = {}): AddressedInput => ({ text, names: ["Reachy"], nowMs: 1_000_000, recent: [], lastSpokeAtMs: null, followUpMs: 8000, ...extra });
const reading = (over: Partial<JudgeReading>): JudgeReading => ({ style: "conversation", could_be_for_me: "unsure", name_use: "none", ...over });

describe("spellings of the same sound", () => {
  const spellings = ["richie", "ritchie", "reechy", "reachie", "richy", "reachi", "richey", "ritchey", "ritchy", "reechie", "reachey", "reechi", "richi", "ritchi", "reachee", "richee", "reechee"];
  for (const word of spellings) {
    test(`"Hey ${word}." is the robot's name`, () => {
      expect(nameVariants(["Reachy"], word)).toContain(word);
      expect(nameUse(`Hey ${word}.`, ["Reachy"])).toBe("address");
    });
  }
  // Owner, 2027-01-02: right after a greeting, "rich", "reach" and "ricky" are now taken as the name (robotWakePhraseSpellings.test.ts).
  // Said with no greeting they are still ordinary words.
  const others = ["richer", "peachy", "preachy", "teach", "reaching", "richard"];
  for (const word of others) {
    test(`"${word}" is an ordinary word, not the name`, () => {
      expect(nameUse(`Hey ${word}.`, ["Reachy"])).toBe("none");
    });
  }
  for (const word of ["rich", "reach", "ricky", ...others]) {
    test(`"${word}" with no greeting is an ordinary word, not the name`, () => {
      expect(nameUse(`${word}, over here.`, ["Reachy"])).toBe("none");
    });
  }
  test("another robot name gets no borrowed spellings", () => {
    expect(nameVariants(["Rover"])).toEqual(["rover"]);
  });
});

describe("the judge hears the name where the rules did not", () => {
  test("spoken to the robot in conversation: the robot offers instead of ignoring", () => {
    const decision = decideFromJudge(input("Reggie can you hear me right now"), reading({ name_use: "to" }));
    expect(decision).toEqual({ verdict: "offer", reason: "judge_name_unheard", judged: true });
  });
  test("a loudspeaker or a broadcast line is still ignored", () => {
    expect(decideFromJudge(input("Reggie can you hear me right now", { loudspeakerSuspected: true }), reading({ name_use: "to" })).verdict).toBe("ignore");
    expect(decideFromJudge(input("Reggie can you hear me right now"), reading({ name_use: "to", style: "broadcast" })).verdict).toBe("ignore");
  });
  test("a judge that says it is not for the robot is still obeyed", () => {
    expect(decideFromJudge(input("Reggie can you hear me right now"), reading({ name_use: "to", could_be_for_me: "no" })).verdict).toBe("ignore");
  });
  test("talked about, with no name the rules know: ignored as before", () => {
    expect(decideFromJudge(input("Reggie is acting weird today"), reading({ name_use: "about" }))).toEqual({ verdict: "ignore", reason: "judge_unsure", judged: true });
  });
});
