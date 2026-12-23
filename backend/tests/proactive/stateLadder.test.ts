// STATE-02: the ladder. Rows from the person-state eval table that the ladder decides.
import { describe, expect, test } from "bun:test";
import { stateStep, STATE_SOURCES, type LadderInput } from "@/lib/proactive/stateLadder";
import { SOURCE_TIERS } from "@/lib/proactive/governor";
import type { StateGuess, StateSignal } from "@/lib/proactive/personState";

const guess = (signal: StateSignal, confidence: StateGuess["confidence"] = "medium"): StateGuess => ({ signal, confidence, since: 0, evidence: ["pose", "voice_tone"] });
const input = (signal: StateSignal, over: Partial<LadderInput> = {}, confidence: StateGuess["confidence"] = "medium"): LadderInput => ({
  guess: guess(signal, confidence), band: "adult", lookout: "gentle", optIns: { phone: false, sitting: false, meals: false, medicine: false }, othersPresent: false, waveOff: false, checkedThisStretch: false, ignoredToday: 0, engaged: false, remarksAllowed: true, ...over });

describe("the look-out ladder", () => {
  test("guest present caps at body language and the room", () => {
    expect(stateStep(input("sad", { othersPresent: true }))).toBe(2);
    expect(stateStep(input("sick", { othersPresent: true }))).toBe(2);
  });
  test("an adult's sad evening gets one indirect line, no more", () => { expect(stateStep(input("sad"))).toBe(3); });
  test("'I'm fine' or an earlier check drops it to nothing", () => {
    expect(stateStep(input("sad", { waveOff: true }))).toBe(0);
    expect(stateStep(input("sad", { checkedThisStretch: true }))).toBe(0);
  });
  test("crying and anger stay at body or room, never words", () => {
    expect(stateStep(input("crying", {}, "high"))).toBe(2);
    expect(stateStep(input("angry", {}, "high"))).toBe(2);
  });
  test("12 phone time without an opt-in is nothing; with it, one line; plainly only on 'tell me straight'", () => {
    expect(stateStep(input("phone_long", {}, "high"))).toBe(0);
    const on = { optIns: { phone: true, sitting: false, meals: false, medicine: false } };
    expect(stateStep(input("phone_long", on, "high"))).toBe(3);
    expect(stateStep(input("phone_long", { ...on, lookout: "straight", engaged: true }, "high"))).toBe(4);
  });
  test("'just company' stays at body language", () => { expect(stateStep(input("sad", { lookout: "company" }))).toBe(1); });
  test("low confidence is body only; two ignored lines drop to the room for the day", () => {
    expect(stateStep(input("sad", {}, "low"))).toBe(1);
    expect(stateStep(input("sad", { ignoredToday: 2 }))).toBe(2);
  });
  test("a child gets body and room only, except a child up past a parent's bedtime", () => {
    expect(stateStep(input("sad", { band: "child" }))).toBe(1);
    expect(stateStep(input("child_up_late", { band: "child" }, "high"))).toBeGreaterThanOrEqual(3);
  });
  test("danger skips the ladder: a fall asks (4), no answer or a cry for help acts (5), whatever the dial or guests", () => {
    for (const lookout of ["company", "gentle"] as const) {
      expect(stateStep(input("fall", { lookout, othersPresent: true, remarksAllowed: false }, "high"))).toBe(4);
      expect(stateStep(input("no_answer", { lookout, band: "child", remarksAllowed: false }, "high"))).toBe(5);
      expect(stateStep(input("cry_for_help", { lookout }, "high"))).toBe(5);
    }
  });
  test("with the remark switch off a state is capped at the room; on (RULES I17), an indirect line is allowed", () => {
    expect(stateStep(input("sad", { remarksAllowed: false }))).toBe(2);
    expect(stateStep({ ...input("sad"), remarksAllowed: undefined })).toBe(3);
    expect(stateStep(input("sad", { band: "child" }))).toBeLessThanOrEqual(1);
  });
  test("every signal has a governor source with a tier, and danger is tier 1", () => {
    for (const source of Object.values(STATE_SOURCES)) expect(SOURCE_TIERS[source]).toBeDefined();
    expect(SOURCE_TIERS[STATE_SOURCES.fall]).toBe(1);
    expect(SOURCE_TIERS[STATE_SOURCES.sad]).toBe(5);
  });
});
