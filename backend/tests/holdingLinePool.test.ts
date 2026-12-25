import { describe, expect, test } from "bun:test";
import { HOLDING_LINE_POOLS, acceptableHoldingLine, fixedHoldingLine, holdingLineFor, holdingSystemPrompt } from "@/lib/robotHoldingLine";

const OLD = ["one moment.", "let me think about that.", "give me a second."];
const FLAVORS = ["plain", "warm", "playful", "dry", "gentle", "upbeat", "calm", "formal"] as const;

describe("holding line pools (COMPANION-PROMPT-01)", () => {
  test("every flavor has at least four short lines that pass the line check and none is an old assistant line", () => {
    for (const f of FLAVORS) {
      const pool = HOLDING_LINE_POOLS[f];
      expect(pool.length).toBeGreaterThanOrEqual(4);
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
});
