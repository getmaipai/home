import { expect, test } from "bun:test";
import { cardAnswerState } from "@/lib/cardAnswerState";

test("approval cards settle as answered or timed out", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  expect(cardAnswerState({ turnId: "t1", expiresAt: "2026-12-21T12:05:00Z" }, "t1", now)).toBe("open");
  expect(cardAnswerState(null, "t1", now)).toBe("answered");
  expect(cardAnswerState({ turnId: "t1", expiresAt: "2026-12-21T12:00:00Z" }, "t1", now)).toBe("expired");
});
