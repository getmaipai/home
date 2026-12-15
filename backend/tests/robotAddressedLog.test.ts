import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { robotAddressedDecisions } from "@/db/schema";
import { __resetDecisionLogPruneForTests, countsPerDay, labelRecordedDecision, recordDecision, resetTuning, tunedOffsetMs } from "@/lib/robotAddressedLog";

const DEVICE = "log-test-robot";
const DAY = 24 * 60 * 60_000;
const base = Date.parse("2026-12-10T12:00:00Z");
const rec = (nowMs: number, reason = "follow_up", step: "answer" | "ignore" = "answer") =>
  recordDecision({ deviceId: DEVICE, nowMs, step, reason, cues: ["follow_up_window"], judged: false, decisionMs: 3, followUpMs: 8000 });

beforeEach(() => { db.delete(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).run(); });

describe("the decision log", () => {
  test("record keeps numbers and codes with id, provenance and clock stamp, and no words", () => {
    const id = rec(base);
    const row = db.select().from(robotAddressedDecisions).where(eq(robotAddressedDecisions.id, id)).get()!;
    expect(row.provenance.length).toBeGreaterThan(0);
    expect(row.hlc.length).toBeGreaterThan(0);
    expect(Object.keys(row).sort()).not.toContain("text");
    expect(JSON.stringify(row)).not.toMatch(/transcript|audio/);
  });
  test("labels and counts per day", () => {
    labelRecordedDecision(rec(base), "false_reply", base + 1000);
    labelRecordedDecision(rec(base + 5000, "judge_unsure", "ignore"), "miss", base + 6000);
    rec(base + DAY);
    const days = countsPerDay(DEVICE, 14, base + 2 * DAY);
    expect(days.map((d) => d.day)).toEqual(["2026-12-11", "2026-12-10"]);
    expect(days[1]).toMatchObject({ decisions: 2, answers: 1, falseReplies: 1, misses: 1 });
  });
  test("the tuner offset follows the labels and a reset drops them", () => {
    labelRecordedDecision(rec(base), "miss", base);
    labelRecordedDecision(rec(base + 1), "miss", base);
    expect(tunedOffsetMs(DEVICE)).toBe(300);
    expect(resetTuning(DEVICE)).toBe(2);
    expect(tunedOffsetMs(DEVICE)).toBe(0);
    expect(countsPerDay(DEVICE, 14, base + DAY)[0]?.misses).toBe(2);
  });
  test("rows older than 30 days are pruned on a later write", () => {
    __resetDecisionLogPruneForTests();
    rec(base - 40 * DAY);
    rec(base + 2 * 60 * 60_000);
    expect(db.select().from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).all().length).toBe(1);
  });
});
