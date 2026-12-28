// Matrix row 8: the context meter for a Codex session, and the line shown when it is nearly full. Recorded real adapter (fixture `start`: used 16354 of 258400).
import { describe, expect, test } from "bun:test";
import { codexContextLine } from "@/lib/codingAcpCodex";
import { contextMeterOf } from "@/lib/codingOutside";
import { codexRig, recorded, updatesOf } from "./fixture";

describe("Codex row 8: context", () => {
  test("the session's meter holds the adapter's last reading of the turn", async () => {
    const rig = codexRig("start"); await rig.turn("make out.txt", undefined, "csess-row8aa");
    const meter = contextMeterOf("csess-row8aa")!;
    const real = updatesOf(recorded("start")).filter((u) => u.sessionUpdate === "usage_update");
    expect(real.some((u) => u.used === meter.used && u.size === meter.size)).toBe(true);
    expect(meter.size).toBeGreaterThan(meter.used);
  }, 30_000);
  test("nothing is said below 90 percent; near the limit the line says what happens and what to do", () => {
    expect(codexContextLine({ used: 16354, size: 258400 })).toBeNull();
    expect(codexContextLine(null)).toBeNull();
    const line = codexContextLine({ used: 240000, size: 258400 })!;
    expect(line).toContain("almost full"); expect(line).toContain("start a new session");
  });
});
