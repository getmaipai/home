import { expect, test } from "bun:test";
import { waitedFor } from "@/lib/waitedFor";

test("how long a card has waited, in plain words", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  expect(waitedFor("2026-12-21T11:59:30Z", now)).toBe("less than a minute");
  expect(waitedFor("2026-12-21T11:59:00Z", now)).toBe("1 minute");
  expect(waitedFor("2026-12-21T11:15:00Z", now)).toBe("45 minutes");
  expect(waitedFor("2026-12-21T10:00:00Z", now)).toBe("2 hours");
  expect(waitedFor("2026-12-19T12:00:00Z", now)).toBe("2 days");
  expect(waitedFor("junk", now)).toBeNull();
});
