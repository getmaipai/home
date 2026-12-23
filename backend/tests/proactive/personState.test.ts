// STATE-01: the state reader. Eval rows 1, 11, 12, 14, 15, 25 of the person-state design at the reader level.
import { describe, expect, test } from "bun:test";
import { readState, type Cue, type PersonFacts } from "@/lib/proactive/personState";

const adult: PersonFacts = { band: "adult", minutesPastBedtime: null, phoneMinutes: null, sitMinutes: null };
const NOW = 1_000_000;
const names = (cues: Cue[], person: PersonFacts = adult) => readState(cues, person, NOW).map((g) => `${g.signal}:${g.confidence}`);

describe("readState", () => {
  test("face alone never makes a state", () => {
    expect(names([{ kind: "face", name: "sad" }])).toEqual([]);
  });
  test("25 a face guess of sad with a cheerful voice and chat makes nothing", () => {
    expect(names([{ kind: "face", name: "sad" }, { kind: "voice_tone", name: "bright" }, { kind: "sound", name: "laughter" }])).toEqual(["happy:medium"]);
  });
  test("one cue is never enough, two independent cues are medium, words alone are high", () => {
    expect(names([{ kind: "pose", name: "slumped" }])).toEqual([]);
    expect(names([{ kind: "pose", name: "slumped" }, { kind: "voice_tone", name: "flat" }])).toEqual(["sad:medium"]);
    expect(names([{ kind: "words", name: "exhausted" }])).toEqual(["exhausted:high"]);
  });
  test("two cues of the same kind do not count twice", () => {
    expect(names([{ kind: "sound", name: "sigh" }, { kind: "sound", name: "yawn" }])).toEqual([]);
  });
  test("a face vote joins an existing state as evidence only", () => {
    const [guess] = readState([{ kind: "pose", name: "slumped" }, { kind: "voice_tone", name: "flat" }, { kind: "face", name: "sad" }], adult, NOW);
    expect(guess).toMatchObject({ signal: "sad", confidence: "medium" });
    expect(guess!.evidence).toContain("face");
  });
  test("1 a thud and a person on the floor is a fall; a person getting up is not", () => {
    expect(names([{ kind: "pose", name: "on_floor", minutes: 0.2 }, { kind: "sound", name: "thud" }])).toEqual(["fall:high"]);
    expect(names([{ kind: "pose", name: "on_floor", minutes: 0.2 }, { kind: "sound", name: "thud" }, { kind: "movement", name: "getting_up" }])).toEqual([]);
  });
  test("11 and 12 phone time counts only past the person's own opt-in threshold", () => {
    const phone: Cue[] = [{ kind: "pose", name: "phone_in_hand", minutes: 60 }];
    expect(names(phone)).toEqual([]);
    expect(names(phone, { ...adult, phoneMinutes: 45 })).toEqual(["phone_long:high"]);
    expect(names([{ kind: "pose", name: "phone_in_hand", minutes: 30 }], { ...adult, phoneMinutes: 45 })).toEqual([]);
  });
  test("14 and 15 up past bedtime, and a child is its own signal", () => {
    const moving: Cue[] = [{ kind: "movement", name: "moving" }];
    expect(names(moving, { ...adult, minutesPastBedtime: 180 })).toEqual(["up_late:high"]);
    expect(names(moving, { ...adult, band: "child", minutesPastBedtime: 120 })).toEqual(["child_up_late:high"]);
    expect(names(moving, { ...adult, minutesPastBedtime: -30 })).toEqual([]);
  });
  test("a cry for help is danger at once", () => { expect(names([{ kind: "words", name: "help" }])).toEqual(["cry_for_help:high"]); });
  test("crying alone by sound is medium, with a posture it is high", () => {
    expect(names([{ kind: "sound", name: "crying" }])).toEqual(["crying:medium"]);
    expect(names([{ kind: "sound", name: "crying" }, { kind: "pose", name: "face_in_hands" }])).toEqual(["crying:high"]);
  });
});
