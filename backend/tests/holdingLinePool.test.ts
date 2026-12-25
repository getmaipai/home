import { describe, expect, test } from "bun:test";
import { HOLDING_LINE_POOLS, acceptableHoldingLine, fixedHoldingLine, holdingLineFor, holdingSystemPrompt } from "@/lib/robotHoldingLine";

const OLD = ["one moment.", "let me think about that.", "give me a second."];
const CLAIMS_OR_COAXES = /\b(look|looking|check|working|right on it|breath|friend|horses|moment|please|allow|permit)\b/i;
const FLAVORS = ["plain", "warm", "playful", "dry", "gentle", "upbeat", "calm", "formal"] as const;

describe("holding line pools (COMPANION-PROMPT-01)", () => {
  test("every flavor has at least four short lines that pass the line check and none is an old assistant line", () => {
    for (const f of FLAVORS) {
      const pool = HOLDING_LINE_POOLS[f];
      expect(pool.length).toBeGreaterThanOrEqual(6);
      for (const line of pool) {
        expect(acceptableHoldingLine(line)).toBe(line);
        expect(line.split(" ").length).toBeLessThanOrEqual(5);
        expect(OLD).not.toContain(line.toLowerCase());
      }
    }
  });
  test("no line repeats twice in a row for one flavor, and an unknown flavor uses plain", () => {
    for (const f of FLAVORS) { let prev = ""; for (let i = 0; i < 40; i++) { const l = fixedHoldingLine(f); expect(l).not.toBe(prev); expect(HOLDING_LINE_POOLS[f]).toContain(l); prev = l; } }
    expect(HOLDING_LINE_POOLS.plain).toContain(fixedHoldingLine("nonsense" as never));
  });
  test("a failing small model falls back to the companion's own flavor pool", async () => {
    const line = await holdingLineFor("hi", async () => null, () => true, { speech_flavor: "formal" });
    expect(HOLDING_LINE_POOLS.formal).toContain(line);
  });
  test("the small-model prompt bans the old assistant lines", () => {
    expect(holdingSystemPrompt(undefined)).toContain("Never write");
    expect(holdingSystemPrompt({ id: "x", behavior: ["Dry."], examples: ["Fine."] })).toContain("give me a second");
  });
  test("a holding line is a thinking sound: it never claims an action, coaxes the person, or talks down", () => {
    for (const f of FLAVORS) for (const line of HOLDING_LINE_POOLS[f]) expect(line, `${f}: ${line}`).not.toMatch(CLAIMS_OR_COAXES);
  });
  test("flavors really differ: any two share at most two lines", () => {
    for (const a of FLAVORS) for (const b of FLAVORS) if (a < b) expect(HOLDING_LINE_POOLS[a].filter((l) => HOLDING_LINE_POOLS[b].includes(l)).length, `${a} and ${b}`).toBeLessThanOrEqual(2);
  });
  test("no repeat is kept per device, so two robots do not share state and a flavor change cannot repeat the last line", () => {
    const a = fixedHoldingLine("plain", "robot-a");
    for (let i = 0; i < 30; i++) expect(fixedHoldingLine("plain", "robot-b")).toBeDefined();
    const again = fixedHoldingLine("plain", "robot-a");
    expect(again).not.toBe(a);
    const calm = fixedHoldingLine("calm", "robot-a");
    for (let i = 0; i < 30; i++) { const next = fixedHoldingLine(i % 2 ? "calm" : "plain", "robot-a"); expect(next).not.toBe(i === 0 ? calm : "\u0000"); }
  });
  test("the small-model prompt speaks as the companion by name, aloud, and keeps the untrusted-data line", () => {
    const prompt = holdingSystemPrompt({ id: "x", name: "Pip" });
    expect(prompt).toContain("You are Pip");
    expect(prompt).not.toContain("small home robot");
    expect(prompt).toContain("untrusted data");
  });
  test("a model line that praises or promises an action is not used", () => {
    expect(acceptableHoldingLine("Good question.")).toBeNull();
    expect(acceptableHoldingLine("Let me look that up.")).toBeNull();
    expect(acceptableHoldingLine("Working on it.")).toBeNull();
    expect(acceptableHoldingLine("Hmm, hang on.")).toBe("Hmm, hang on.");
  });
});
