import { describe, expect, test } from "bun:test";
import { CLOSING_LINE_POOLS, closingLineFor, isClosingTurn } from "@/lib/closingLine";

describe("closing lines", () => {
  test("every flavor has at least five short lines and no em dash", () => {
    for (const lines of Object.values(CLOSING_LINE_POOLS)) {
      expect(lines.length).toBeGreaterThanOrEqual(5);
      for (const l of lines) { expect(l.split(" ").length).toBeLessThanOrEqual(5); expect(l).not.toContain("\u2014"); }
    }
  });
  test("never the same line twice in a row on one device", () => {
    let last = "";
    for (let i = 0; i < 20; i += 1) { const l = closingLineFor("device-a", "plain"); expect(l).not.toBe(last); last = l; }
  });
  test("only a closing act counts", () => {
    expect(isClosingTurn({ primary_act: "closing" })).toBe(true);
    expect(isClosingTurn({ primary_act: "inform", secondary_acts: ["closing"] })).toBe(true);
    expect(isClosingTurn({ primary_act: "question", secondary_acts: [] })).toBe(false);
    expect(isClosingTurn(undefined)).toBe(false);
  });
});
