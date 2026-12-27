import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AreasFile } from "@maipai/spec/settings/areas-check.js";
import { getRegistry } from "@/lib/settingsRegistry";
import { getSettingsAreas } from "@/lib/settingsAreas";
import { checkSettingsPages, type SettingsPageBreak } from "@/settings/settingsPageCheck";

const runtimeAreas = getSettingsAreas();
const areas = {
  ...runtimeAreas,
  // News owns its package card; it is intentionally absent from Home's runtime area map.
  not_placed: [...runtimeAreas.not_placed, { scope: "household" as const, group: "household.news", reason: "Owned and drawn by the News package settings area." }],
};
const allowlist = JSON.parse(readFileSync(join(import.meta.dir, "../src/settings/settingsPageCheck.allowlist.json"), "utf8")) as SettingsPageBreak[];

describe("settings page check", () => {
  test("the real areas and registry have exactly the documented breaks", () => {
    const actual = checkSettingsPages(areas, getRegistry());
    const actualById = new Map(actual.map((entry) => [entry.id, entry]));
    const allowedById = new Map(allowlist.map((entry) => [entry.id, entry]));
    expect(actual.filter((entry) => !allowedById.has(entry.id))).toEqual([]);
    expect(allowlist.filter((entry) => !actualById.has(entry.id))).toEqual([]);
    for (const entry of allowlist) expect(actualById.get(entry.id)).toEqual(entry);
  });

  test("flags all four break types in a small fixture", () => {
    const fixture = {
      areas: [{ id: "settings", title: "Settings", audience: { min_role: "guest" }, groups: [{ label: "Main", sections: ["main"] }], sections: [{ id: "main", label: "Main", icon: "gear", kind: "keys", scope: "household", cards: [{ label: "A", group: "household.a", scope: "household" }, { label: "B", group: "household.b", scope: "household" }] }] }],
      not_placed: [], device_cards: [],
    } as unknown as AreasFile;
    const registry = [
      { key: "a.one", scope: "household", level: "basic", lives_in: "household.a", label: "Same", help: "Say remind.due", options: [] },
      { key: "a.two", scope: "household", level: "basic", lives_in: "household.a", label: "Same", options: [] },
      { key: "remind.due", scope: "household", level: "basic", lives_in: "household.a", label: "Reminder due", options: [] },
      ...Array.from({ length: 9 }, (_, index) => ({ key: `b.${index}`, scope: "household", level: "basic", lives_in: "household.b", label: `B ${index}`, options: [] })),
      { key: "missing.key", scope: "person", level: "basic", lives_in: "person.missing", label: "Missing", options: [] },
    ] as Parameters<typeof checkSettingsPages>[1];
    const rules = new Set(checkSettingsPages(fixture, registry).map((entry) => entry.rule));
    expect(rules).toEqual(new Set(["unplaced", "row-cap", "duplicate-label", "raw-token"]));
  });

  test("counts link rows and child pages toward the ten row limit", () => {
    const fixture = { areas: [{ id: "settings", title: "Settings", audience: { min_role: "guest" }, groups: [{ label: "Main", sections: ["main"] }], sections: [{ id: "main", label: "Main", icon: "gear", kind: "keys", scope: "household", cards: [{ label: "Links", links: Array.from({ length: 6 }, (_, i) => ({ label: `Link ${i}`, href: "/" })) }], pages: Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, label: `Page ${i}` })) }] }], not_placed: [], device_cards: [] } as unknown as AreasFile;
    expect(checkSettingsPages(fixture, []).map((entry) => entry.id)).toEqual(["row-cap:settings/main"]);
  });
});
