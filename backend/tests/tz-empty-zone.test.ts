// The household time zone setting defaults to an empty string ("use the hub's own zone"); the daily caps and the child rest windows must not throw on it.
import { describe, expect, test } from "bun:test";
import { usageDay } from "@/lib/unattendedUsage";

describe("tz-empty-zone: an empty household time zone never breaks a day key", () => {
  test("usageDay with the real household zone setting at its empty default returns a date", () => {
    expect(usageDay(new Date("2026-12-25T12:00:00Z"))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
