// CHAT-03: the draft line above the composer has to fit a 375 px screen beside the Restore button, so it
// carries only what tells the days apart: the clock time for a draft saved today, the month and day otherwise.
import { describe, expect, test } from "bun:test";
import { draftSavedLabel } from "@/apps/chat/composerDraftRestore";

describe("draftSavedLabel", () => {
  const now = new Date(2026, 11, 20, 9, 30);
  test("a draft saved today reads as a clock time", () => {
    const label = draftSavedLabel(new Date(2026, 11, 20, 7, 58).toISOString(), now);
    expect(label).toContain(":");
    expect(label).not.toMatch(/Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec/);
  });
  test("an older draft reads as a month and day, with no clock time", () => {
    const label = draftSavedLabel(new Date(2026, 11, 19, 7, 58).toISOString(), now);
    expect(label).not.toContain(":");
    expect(label).toMatch(/19/);
  });
});