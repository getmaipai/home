// Owner, 2027-01-02, after a line with his name was read and still set aside (turn tr-476b42938d: name_no_face, src:screen, no face):
// the wake phrase is answered whatever the source label, the place map, a loudspeaker suspicion or what the robot saw. A bare name keeps
// the older rules.
import { describe, expect, test } from "bun:test";
import { decideByRules, fromWakePhrase, hasWakePhrase, type AddressedInput } from "@/lib/robotAddressed";
import { decideSoftWord } from "@/lib/robotSoftWord";

const names = ["Reachy Mini"];
const input = (text: string, extra: Partial<AddressedInput> = {}): AddressedInput => ({ text, names, nowMs: 100_000, lastSpokeAtMs: null, recent: [], ...extra } as AddressedInput);

describe("the wake phrase is answered wherever it comes from", () => {
  test("it counts anywhere in the line, in the spellings the name check accepts, and a bare name does not", () => {
    for (const said of ["Hey Reachy, turn off the light", "and now the weather for tonight hey reachy turn off the dining room light", "OK Richie turn it off", "so he said hello reachie and left"]) expect(hasWakePhrase(said, names)).toBe(true);
    for (const said of ["Reachy, come here", "Richie, get over here", "hey, turn off the light", "what a reach that was"]) expect(hasWakePhrase(said, names)).toBe(false);
  });
  test("the request is the line from the last wake phrase on", () => {
    expect(fromWakePhrase("and now the weather for tonight hey reachy turn off the dining room light", names)).toBe("hey reachy turn off the dining room light");
    expect(fromWakePhrase("Hey Reachy, stop. Hey Reachy, turn off the light", names)).toBe("Hey Reachy, turn off the light");
    expect(fromWakePhrase("turn off the light", names)).toBe("turn off the light");
  });
  test("the owner's turn: a loudspeaker's place, no face at the voice, still answered", () => {
    expect(decideByRules(input("Hey Reachy, turn off the dining room light", { loudspeakerSuspected: true, noFaceAtVoice: true }))).toEqual({ verdict: "answer", reason: "name_address" });
    expect(decideByRules(input("tonight on the news hey richie turn off the dining room light", { loudspeakerSuspected: true, noFaceAtVoice: true, faceElsewhere: true }))).toEqual({ verdict: "answer", reason: "name_address" });
  });
  test("the bare name used to address the robot is answered from a loudspeaker's place too, at the start or the end of the request", () => {
    for (const said of ["Reachy, turn on the fan", "turn on the fan Reachy", "turn on the fan, Richie"]) expect(decideByRules(input(said, { loudspeakerSuspected: true, noFaceAtVoice: true }))).toEqual({ verdict: "answer", reason: "name_address" });
    expect(decideByRules(input("I told you about Reachy yesterday", { loudspeakerSuspected: true }))?.verdict).not.toBe("answer");
  });
  test("a kept clip that calls the robot wakes it from any direction with nobody seen or known; a clip that only talks about it does not", () => {
    const clip = { overheard: { secondsBeforeLook: 1 } } as Partial<AddressedInput>;
    expect(decideSoftWord(input("Hey Reachy, turn off the light", { ...clip, loudspeakerSuspected: true, noFaceAtVoice: true }), null, "low")).toMatchObject({ verdict: "answer", reason: "overheard_answer" });
    for (const said of ["Reachy, turn on the fan", "turn on the fan Reachy"]) expect(decideSoftWord(input(said, { ...clip, loudspeakerSuspected: true, noFaceAtVoice: true }), null, "low")).toMatchObject({ verdict: "answer", reason: "overheard_answer" });
    expect(decideSoftWord(input("I told you about Reachy yesterday", clip), null, "low")).toMatchObject({ verdict: "ignore" });
  });
});
