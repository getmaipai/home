import { describe, expect, test } from "bun:test";
import { activityRunningLabel } from "./ActivityBell";
import { activityPopoverItems } from "./ActivityBell";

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
});
