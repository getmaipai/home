import { describe, expect, test } from "bun:test";
import { getRegistry } from "@/lib/settingsRegistry";
import { getSettingsAreas, placeSetting, type SettingsViewer } from "@/lib/settingsAreas";
import { minorVisibleSettingKeys } from "@/lib/settingsMinorSnapshot";

const viewer = (role: SettingsViewer["role"], capabilities: string[] = []): SettingsViewer => ({ role, band: role === "teen" ? "teen" : role === "child" ? "child" : "adult", capabilities: new Set(capabilities) });
const ROLES = ["owner", "admin", "adult", "teen", "child"] as const;
const keysIn = (group: string) => getRegistry().filter((key) => key.lives_in === group && key.level !== "expert");

describe("settings page gates", () => {
  for (const role of ROLES) {
    test(`${role}: system Telegram messages are an owner's or admin's, coding ones need coding access`, () => {
      const admin = role === "owner" || role === "admin";
      for (const key of keysIn("person.telegram_system")) expect(placeSetting(key, viewer(role)) !== undefined).toBe(admin);
      for (const key of keysIn("person.telegram_coding")) {
        expect(placeSetting(key, viewer(role))).toBeUndefined();
        expect(placeSetting(key, viewer(role, ["coding.allowed_for_me"])) !== undefined).toBe(true);
      }
    });
  }

  // A page of rows only must have a row for everyone its gates let in. Privacy's enrollment page draws the voice card itself.
  test("no role is let into a page that would open empty", () => {
    const settings = getSettingsAreas().areas.find((area) => area.id === "settings")!;
    const order = ["owner", "admin", "adult", "teen", "child"];
    const empty: string[] = [];
    for (const role of ["teen", "child"] as const) {
      const minor = minorVisibleSettingKeys(role)!;
      for (const section of settings.sections) for (const page of section.pages ?? []) {
        const gate = page as { min_role?: string; bands?: string[]; needs?: string[]; view?: string };
        if (gate.view || gate.needs?.length || (gate.min_role && order.indexOf(role) > order.indexOf(gate.min_role)) || (gate.bands && !gate.bands.includes(role))) continue;
        if (!["mail-alerts", "brief", "synths"].includes(page.id)) continue;
        const rows = (page.cards ?? []).flatMap((card) => keysIn((card as { group?: string }).group ?? "")).filter((key) => minor.has(key.key));
        if (!rows.length) empty.push(`${role} ${section.id}/${page.id}`);
      }
    }
    expect(empty).toEqual([]);
  });
});
