import { expect, test } from "bun:test";
import { watchNoticeAllowed } from "@/lib/watchNoticeAllowed";

const now = Date.parse("2026-03-02T12:00:00.000Z");
const at = (h: number) => new Date(now - h * 3_600_000).toISOString();
test("one notice per watch per run, a daily cap, never the same finding twice", () => {
  const base = { now, dailyCap: 3, sent: [] as { watchId: string; finding: string; at: string }[], watchId: "w1", finding: "price 9" };
  expect(watchNoticeAllowed(base)).toBe(true);
  expect(watchNoticeAllowed({ ...base, sent: [{ watchId: "w1", finding: "price 9", at: at(100) }] })).toBe(false);
  expect(watchNoticeAllowed({ ...base, sent: [1, 2, 3].map((i) => ({ watchId: `x${i}`, finding: "f", at: at(i) })) })).toBe(false);
  expect(watchNoticeAllowed({ ...base, sent: [1, 2, 3].map((i) => ({ watchId: `x${i}`, finding: "f", at: at(24 + i) })) })).toBe(true);
  expect(watchNoticeAllowed({ ...base, finding: "  " })).toBe(false);
  expect(watchNoticeAllowed({ ...base, dailyCap: 0 })).toBe(false);
});
