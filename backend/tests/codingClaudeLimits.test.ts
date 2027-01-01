// A Claude Code turn's own limit readings reach the store the sidebar's usage bars read (limitsFor), as Codex's already do.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetLimitsForTests, limitsFor, recordLimits } from "@/lib/codingAccounts";
import { acpLimitsSink } from "@/lib/codingRuntime";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { startRig } from "./codingRig";
import { claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";

let base: ReturnType<typeof startRig>; let sage: PersonRow;
beforeEach(async () => {
  setSystemTime(new Date("2026-12-20T12:00:00Z")); // before the recordings' reset time, so their windows are still open
  base = startRig(); __resetLimitsForTests();
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
});
afterEach(() => { __resetLimitsForTests(); base.restore(); setSystemTime(); });

describe("Claude Code limit readings", () => {
  test("a turn's weekly reading is kept for the person", async () => {
    await runTurn(claudeRig("resume", { personId: sage.id, onLimits: acpLimitsSink("claude-code") }), seenHost().host);
    expect(limitsFor(sage).claude_code?.seven_day?.used_percent).toBe(29);
  });
  test("a turn the limit stopped still records it", async () => {
    await expect(runTurn(claudeRig("limit", { personId: sage.id, onLimits: acpLimitsSink("claude-code") }), seenHost().host)).rejects.toMatchObject({ reason: "outside_quota" });
    expect(limitsFor(sage).claude_code?.seven_day?.used_percent).toBe(100);
  });
  test("a reading with only one window does not erase the other", () => {
    const at = Math.floor(Date.now() / 1000) + 3600;
    recordLimits(sage, "claude_code", { rate_limits: { five_hour: { used_percentage: 41, resets_at: at } } });
    acpLimitsSink("claude-code")!(sage.id, [{ window: "seven_day", used_percent: 12, resets_at: new Date(at * 1000).toISOString() }, { window: "seven_day_opus", used_percent: 99 }]);
    expect(limitsFor(sage).claude_code).toMatchObject({ five_hour: { used_percent: 41 }, seven_day: { used_percent: 12 } });
  });
});
