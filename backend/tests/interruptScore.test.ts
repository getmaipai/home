import { expect, test } from "bun:test";
import { interruptScore } from "@/lib/interruptScore";

test("interrupt quality counts wrong interruptions double", () => {
  expect(interruptScore([])).toEqual({ total: 0, right: 0, falseInterrupts: 0, missed: 0, score: 0 });
  expect(interruptScore([{ expected: true, got: true }, { expected: false, got: false }])).toEqual({ total: 2, right: 2, falseInterrupts: 0, missed: 0, score: 1 });
  expect(interruptScore([{ expected: false, got: true }, { expected: true, got: false }, { expected: true, got: true }, { expected: false, got: false }])).toEqual({ total: 4, right: 2, falseInterrupts: 1, missed: 1, score: 0.25 });
  expect(interruptScore([{ expected: false, got: true }]).score).toBe(0);
});
