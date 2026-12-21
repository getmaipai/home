import { expect, test } from "bun:test";
import { closedPushNeeded } from "@/lib/closedPushNeeded";

const now = Date.parse("2026-12-21T12:00:00Z");

test("push only when the person opted a device in and no page of theirs was seen lately", () => {
  expect(closedPushNeeded(1, null, now)).toBe(true);
  expect(closedPushNeeded(0, null, now)).toBe(false);
  expect(closedPushNeeded(2, "2026-12-21T11:59:30Z", now)).toBe(false);
  expect(closedPushNeeded(2, "2026-12-21T11:58:00Z", now)).toBe(true);
  expect(closedPushNeeded(2, "not a date", now)).toBe(true);
});
