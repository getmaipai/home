import { expect, test } from "bun:test";
import { watchDue } from "@/lib/watchDue";

const now = new Date(2026, 2, 2, 12, 0, 0);
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
test("a daytime watch runs every N hours, never at night", () => {
  expect(watchDue(null, 3, now)).toBe(true);
  expect(watchDue(ago(4), 3, now)).toBe(true);
  expect(watchDue(ago(2), 3, now)).toBe(false);
  expect(watchDue("nonsense", 3, now)).toBe(true);
  expect(watchDue(ago(0.5), 0, now)).toBe(false);
  expect(watchDue(null, 3, new Date(2026, 2, 2, 23, 0, 0))).toBe(false);
  expect(watchDue(null, 3, new Date(2026, 2, 2, 6, 59, 0))).toBe(false);
});
