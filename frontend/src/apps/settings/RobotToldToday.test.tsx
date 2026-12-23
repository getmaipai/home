import { describe, expect, test } from "bun:test";
import { toldLine } from "@/apps/settings/RobotToldToday";
import type { ProactiveItem } from "@/lib/api";

const base: ProactiveItem = { fingerprint: "f", at: "2026-12-23T18:00:00Z", label: "Flood warning", tier: 2, telling: "first", heard: true, acknowledged: false, dismissed: false };
describe("RobotToldToday lines", () => {
  test("says plainly why an item was said again, or why it went quiet", () => {
    expect(toldLine(base)).toContain("Said at");
    expect(toldLine({ ...base, telling: "update" })).toContain("because it changed");
    expect(toldLine({ ...base, telling: "follow_up" })).toContain("because nobody answered");
    expect(toldLine({ ...base, heard: false })).toContain("Nobody seemed to be there");
    expect(toldLine({ ...base, acknowledged: true })).toContain("Someone answered it");
    expect(toldLine({ ...base, dismissed: true })).toContain("stop telling you");
  });
});
