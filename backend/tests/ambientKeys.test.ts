import { describe, expect, test } from "bun:test";
import { AMBIENT_SETTINGS_KEYS, ambientAllowedFor } from "@/settings/ambientKeys";
import { people } from "@/db/schema";

describe("ambient settings", () => {
  test("registers opt-in defaults and gates allowed devices to adults", () => {
    expect(AMBIENT_SETTINGS_KEYS.map((x) => [x.key, x.default])).toEqual([["device.ambient", "none"], ["house.ambient.enabled", true]]);
    const adult = { id: "x", role: "adult", controls: null } as typeof people.$inferSelect;
    const child = { ...adult, role: "child" } as typeof people.$inferSelect;
    const options = { householdEnabled: true, deviceMode: "continual", deviceKind: "robot" };
    expect(ambientAllowedFor("d", adult, options)).toBe(true);
    expect(ambientAllowedFor("d", child, options)).toBe(false);
    expect(ambientAllowedFor("d", adult, { ...options, deviceKind: "phone" })).toBe(false);
  });
});
