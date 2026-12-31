// SHB-03: the pure guard behind locks on a bot. A yes counts once and only in a later turn; the code is masked out of the words,
// stored only as a salted hash, and three wrong tries pause it for five minutes.
import { describe, expect, test } from "bun:test";
import { createVoiceGuard, hashUnlockCode, isUnlockHash, takeSpokenCodes, unlockCodeMatches, validUnlockCode } from "../../src/lib/house/voiceGuard.js";

describe("the stored code", () => {
  test("is four to eight digits, stored as a salted hash that never holds the digits", () => {
    expect([validUnlockCode("4712"), validUnlockCode("12345678"), validUnlockCode("123"), validUnlockCode("123456789"), validUnlockCode("47a2"), validUnlockCode(4712)]).toEqual([true, true, false, false, false, false]);
    const stored = hashUnlockCode("4712");
    expect(isUnlockHash(stored)).toBe(true);
    expect(stored).not.toContain("4712");
    expect(hashUnlockCode("4712")).not.toBe(stored);
    expect([unlockCodeMatches("4712", stored), unlockCodeMatches("4713", stored), unlockCodeMatches("4712", "4712"), unlockCodeMatches("4712", "")]).toEqual([true, false, false, false]);
  });
});

describe("taking the code out of the words", () => {
  test("digits, spaced digits and number words are masked and returned apart", () => {
    expect(takeSpokenCodes("unlock the front door, code 4712")).toEqual({ text: "unlock the front door, code [code]", codes: ["4712"] });
    expect(takeSpokenCodes("open the garage 4 7 1 2 please")).toEqual({ text: "open the garage [code] please", codes: ["4712"] });
    expect(takeSpokenCodes("Four seven one two. Unlock the door")).toEqual({ text: "[code]. Unlock the door", codes: ["4712"] });
    expect(takeSpokenCodes("code is oh one two three")).toEqual({ text: "code is [code]", codes: ["0123"] });
  });
  test("short and long numbers and ordinary words are left alone", () => {
    expect(takeSpokenCodes("set the light to 50 for one hour")).toEqual({ text: "set the light to 50 for one hour", codes: [] });
    expect(takeSpokenCodes("call 123456789 now")).toEqual({ text: "call 123456789 now", codes: [] });
    expect(takeSpokenCodes("turn on the kitchen light")).toEqual({ text: "turn on the kitchen light", codes: [] });
  });
});

describe("a spoken yes", () => {
  test("counts once, for the same action, in a later turn, within a minute", () => {
    let t = 0; const guard = createVoiceGuard(() => t);
    expect(guard.takeYes("bot", "lock|lock.front", "turn-2")).toBe("none");
    guard.askYes("bot", "lock|lock.front", "turn-1");
    expect(guard.takeYes("bot", "lock|lock.front", "turn-1")).toBe("same_turn");
    expect(guard.takeYes("bot", "lock|lock.back", "turn-2")).toBe("none");
    expect(guard.takeYes("other", "lock|lock.front", "turn-2")).toBe("none");
    expect(guard.takeYes("bot", "lock|lock.front", "turn-2")).toBe("ok");
    expect(guard.takeYes("bot", "lock|lock.front", "turn-3")).toBe("none");
    guard.askYes("bot", "lock|lock.front", "turn-4"); t = 61_000;
    expect(guard.takeYes("bot", "lock|lock.front", "turn-5")).toBe("expired");
  });
});

describe("the spoken code", () => {
  const stored = hashUnlockCode("4712");
  test("a right code is good for one request", () => {
    const guard = createVoiceGuard(() => 0);
    expect(guard.hearCodes("bot", ["4712"], stored)).toBe("ok");
    expect(guard.takeCode("bot")).toBe("ok");
    expect(guard.takeCode("bot")).toBeNull();
    expect(guard.takeCode("other")).toBeNull();
  });
  test("no stored code, or no digits said, is nothing", () => {
    const guard = createVoiceGuard(() => 0);
    expect(guard.hearCodes("bot", ["4712"], "")).toBeNull();
    expect(guard.hearCodes("bot", [], stored)).toBeNull();
  });
  test("three wrong tries pause the code for five minutes, even for the right code, and a right code clears earlier misses", () => {
    let t = 0; const guard = createVoiceGuard(() => t);
    expect(guard.hearCodes("bot", ["1111"], stored)).toBe("wrong");
    expect(guard.hearCodes("bot", ["4712"], stored)).toBe("ok");
    expect([guard.hearCodes("bot", ["1111"], stored), guard.hearCodes("bot", ["2222"], stored), guard.hearCodes("bot", ["3333"], stored)]).toEqual(["wrong", "wrong", "paused"]);
    expect(guard.hearCodes("bot", ["4712"], stored)).toBe("paused");
    guard.takeCode("bot");
    expect(guard.takeCode("bot")).toBe("paused");
    t = 5 * 60_000 + 1;
    expect(guard.hearCodes("bot", ["4712"], stored)).toBe("ok");
  });
  test("a verdict older than a minute is not used", () => {
    let t = 0; const guard = createVoiceGuard(() => t);
    guard.hearCodes("bot", ["4712"], stored); t = 61_000;
    expect(guard.takeCode("bot")).toBeNull();
  });
});
