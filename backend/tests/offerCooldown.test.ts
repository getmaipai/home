import { expect, test } from "bun:test";
import { offerAllowedAgain } from "@/lib/offerAllowedAgain";

test("a declined offer stays quiet for thirty days", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  expect(offerAllowedAgain(null, now)).toBe(true);
  expect(offerAllowedAgain("2026-12-20T12:00:00Z", now)).toBe(false);
  expect(offerAllowedAgain("2026-11-21T12:00:00Z", now)).toBe(true);
  expect(offerAllowedAgain("junk", now)).toBe(false);
});
