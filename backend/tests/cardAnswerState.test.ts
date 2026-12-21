import { expect, test } from "bun:test";
import { cardAnswerState } from "@/lib/cardAnswerState";

const now = Date.parse("2026-12-21T12:00:00Z");

test("a card is open, already answered, or expired", () => {
  const pending = { turnId: "t1", expiresAt: "2026-12-21T12:05:00Z" };
  expect(cardAnswerState(pending, "t1", now)).toBe("open");
  expect(cardAnswerState(null, "t1", now)).toBe("answered");
  expect(cardAnswerState({ turnId: "t2" }, "t1", now)).toBe("answered");
  expect(cardAnswerState({ turnId: "t1", expiresAt: "2026-12-21T12:00:00Z" }, "t1", now)).toBe("expired");
  expect(cardAnswerState({ turnId: "t1", expiresAt: "not a date" }, "t1", now)).toBe("expired");
  expect(cardAnswerState({ turnId: "t1" }, "t1", now)).toBe("open");
});
