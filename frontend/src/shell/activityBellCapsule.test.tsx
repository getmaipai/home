import { describe, expect, test } from "bun:test";
import { activityRunningLabel, activityPopoverItems, activityMetersFromSummary, activityBlocked } from "./ActivityBell";

describe("activity bell capsule labels", () => {
  test("normalizes fractional and whole-number progress", () => {
    expect(activityRunningLabel(0.42)).toBe("Making 42%");
    expect(activityRunningLabel(42)).toBe("Making 42%");
  });

  test("omits an unknown percentage", () => {
    expect(activityRunningLabel(undefined)).toBe("Making");
  });

  test("running jobs use capsule mode and report the first job progress", () => {
    const items = activityPopoverItems([{ id: "run", state: "making", percent: 0.42 } as never]);
    expect(items[0]).toMatchObject({ state: "running", progress: 0.42 });
    expect({ trigger: "capsule", label: activityRunningLabel(items[0]?.progress) }).toEqual({ trigger: "capsule", label: "Making 42%" });
  });

  test("maps the live computer reading to popover meters", () => {
    expect(activityMetersFromSummary({ current: { total: 100, used: 40, avail: 60, pressure: 0.4, temperature: 62, load: 27, disk: 71 } })).toEqual({ memory: { used: 40, total: 100 }, temperature: 62, load: 27, disk: 71 });
  });

  test("only adult viewers see the blocked capsule", () => {
    expect(activityBlocked(true, "adult", "offline")).toBe(true);
    expect(activityBlocked(true, "child", "offline")).toBe(false);
    expect(activityBlocked(true, "teen", "degraded")).toBe(true);
    expect(activityBlocked(true, "adult", "online")).toBe(false);
  });
});
