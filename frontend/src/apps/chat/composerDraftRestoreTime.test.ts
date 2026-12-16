import { describe, expect, test } from "bun:test";
import { formatDateTime } from "@/lib/format";

describe("the unsent-draft line", () => {
  test("shows a date a person reads, not a machine stamp", () => {
    const words = formatDateTime("2026-12-16T20:07:51.843Z", { year: undefined, timeZone: "UTC" });
    expect(words).not.toContain("T20");
    expect(words).toContain("Dec 16");
  });
});
