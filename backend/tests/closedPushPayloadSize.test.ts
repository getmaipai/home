import { expect, test } from "bun:test";
import { pushTtlSeconds } from "@/lib/pushTtlSeconds";

test("an approval push lives as long as its card, other pushes a day", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  expect(pushTtlSeconds("2026-12-21T12:05:00Z", now)).toBe(300);
  expect(pushTtlSeconds("2026-12-21T11:00:00Z", now)).toBe(0);
  expect(pushTtlSeconds(null, now)).toBe(86400);
  expect(pushTtlSeconds("junk", now)).toBe(86400);
  expect(pushTtlSeconds("2027-01-30T00:00:00Z", now)).toBe(86400);
});
