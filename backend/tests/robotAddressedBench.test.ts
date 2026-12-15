// The addressed bench's scoring, with a recorded judge in place of the model: the real run (scripts/bench/robot-addressed-bench.ts,
// against the Stack's judge role) prints the same report with measured latency.
import { describe, expect, test } from "bun:test";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { benchAddressed, benchReport } from "../scripts/bench/robot-addressed-bench";
import { SCRIPT } from "./fixtures/robotAddressedScript";

const byText = new Map(SCRIPT.flatMap((s) => s.lines).filter((l) => l.judge).map((l) => [l.text, l.judge!]));
const recorded: AddressedJudge = async (ctx) => byText.get(ctx.text) ?? null;

describe("addressed bench", () => {
  test("scores false replies, misses, judge agreement and latency", async () => {
    const result = await benchAddressed(recorded);
    expect(result.lines).toBe(SCRIPT.flatMap((s) => s.lines).length);
    expect(result.falseReplies).toEqual([]);
    expect(result.misses).toEqual([]);
    expect(result.judged).toBeGreaterThan(40);
    expect(result.judgeFailed).toBe(0);
    expect(result.wrongStep).toEqual([]);
    expect(result.judgeMs.p50).toBeGreaterThanOrEqual(0);
    expect(result.judgeMs.p95).toBeGreaterThanOrEqual(result.judgeMs.p50);
    expect(result.judgeMs.max).toBeGreaterThanOrEqual(result.judgeMs.p95);
    const report = benchReport(result, "recorded");
    expect(report).toContain("p50");
    expect(report).toContain("false replies: 0");
    expect(report).toContain("misses: 0");
  });

  test("a judge that fails is counted, and its lines are listed by kind, never by their words", async () => {
    const result = await benchAddressed(async () => null);
    expect(result.judgeFailed).toBe(result.judged);
    expect(result.falseReplies).toEqual([]);
    const report = benchReport(result, "failing");
    expect(report).toContain("judge failed");
  });
});
