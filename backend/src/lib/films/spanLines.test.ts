import { describe, expect, test } from "bun:test";
import { spanLongLines, splitSpoken } from "./spanLines";

const sentence = "Today I want to explain how a small daily habit can make your mornings calmer, and then show you three easy steps to start tomorrow.";

describe("spanLongLines", () => {
  test("a 25 word line over an 8 s ceiling becomes consecutive shots of the same framing whose words rejoin to the sentence", () => {
    const shot = { id: "s1", framing: "medium close-up", still: "Maya speaks.", motion: "slow push in", seconds: 10, line: sentence };
    const out = spanLongLines([shot], 8);
    expect(out.length).toBeGreaterThanOrEqual(2);
    expect(out.every((s) => s.framing === shot.framing && s.still === shot.still)).toBe(true);
    expect(out.map((s) => s.line).join(" ")).toBe(sentence);
    for (const s of out) {
      const words = s.line!.split(/\s+/).length;
      expect(s.seconds).toBeLessThanOrEqual(8);
      expect(s.seconds).toBeGreaterThanOrEqual(Math.ceil(words * 0.4));
    }
  });
  test("every spanned shot has its own id (the first keeps the planned one)", () => {
    const out = spanLongLines([{ id: "shot-1", framing: "medium", seconds: 10, line: sentence }], 8);
    expect(out[0]!.id).toBe("shot-1");
    expect(new Set(out.map((s) => s.id)).size).toBe(out.length);
  });
  test("breaks at the comma when one is near the middle", () => {
    expect(splitSpoken(sentence, 16)[0]!.endsWith("calmer,")).toBe(true);
  });
  test("a short line, an exchange and a silent shot pass through untouched", () => {
    const short = { seconds: 4, line: "Hello there." }, exchange = { seconds: 6, lines: [{ speaker: "A", text: "x ".repeat(30).trim() }] }, silent = { seconds: 5 };
    expect(spanLongLines([short, exchange, silent], 8)).toEqual([short, exchange, silent]);
  });
});
