import { expect, test } from "bun:test";
import { unchangedStreak } from "@/lib/unchangedStreak";

test("counts the latest run of yes answers with nothing changed", () => {
  const yes = { answer: "yes" as const, edited: false };
  expect(unchangedStreak([])).toBe(0);
  expect(unchangedStreak([yes, yes, yes])).toBe(3);
  expect(unchangedStreak([yes, { answer: "no", edited: false }, yes, yes])).toBe(2);
  expect(unchangedStreak([yes, { answer: "yes", edited: true }])).toBe(0);
});
