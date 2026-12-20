import { afterAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { robotAddressedDecisions } from "@/db/schema";
import { labelRecordedDecision, recordDecision } from "@/lib/robotAddressedLog";
import { addressedReplayReport, scoreRows } from "../scripts/bench/addressedReplay";

const DEVICE = "addressed-replay-test-robot";
const ids: string[] = [];
let serial = 0;

function record(step: "answer" | "ignore", label: "miss" | "false_reply" | null): void {
  const nowMs = Date.now() + serial++;
  const id = recordDecision({ deviceId: DEVICE, nowMs, step, reason: "test", cues: [], judged: false, decisionMs: 1, followUpMs: 0 });
  ids.push(id);
  if (label) labelRecordedDecision(id, label, nowMs + 1);
}

afterAll(() => {
  if (ids.length) db.delete(robotAddressedDecisions).where(and(eq(robotAddressedDecisions.deviceId, DEVICE))).run();
});

describe("addressed replay scorer", () => {
  test("scores ten stored writer rows and applies both thresholds", () => {
    for (let i = 0; i < 9; i++) record("answer", null);
    record("ignore", null);

    const rows = db.select({ step: robotAddressedDecisions.step, label: robotAddressedDecisions.label })
      .from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).all();
    const score = scoreRows(rows);
    expect(rows).toHaveLength(10);
    expect(score.answeredOfAddressed).toBe(1);
    expect(score.answeredOfNot).toBe(0);
    expect(score.verdict).toBe("PASS");
    expect(addressedReplayReport(score)).toContain("Scored stored decisions only");
    // a missed aimed line and a wrong reply push the rates the wrong way
    const bad = scoreRows([{ step: "answer", label: null }, { step: "ignore", label: "miss" }, { step: "answer", label: "false_reply" }, { step: "ignore", label: null }]);
    expect(bad.answeredOfAddressed).toBe(0.5);
    expect(bad.answeredOfNot).toBe(0.5);
    expect(bad.verdict).toBe("FAIL");
    expect(scoreRows([{ step: "ignore", label: "miss" }, ...Array.from({ length: 19 }, () => ({ step: "ignore", label: "miss" }))]).verdict).toBe("FAIL");
    expect(scoreRows([{ step: "ignore", label: null }]).verdict).toBe("FAIL");
  });
});
