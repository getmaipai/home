import { describe, expect, test } from "bun:test";
import { discretionEnabled } from "./flag";
import { DISCRETION_SETTINGS_KEYS } from "@/settings/discretionKeys";

describe("discretion flag", () => {
  test("flag defaults off", () => {
    expect(DISCRETION_SETTINGS_KEYS[0]!.default).toBe(false);
    expect(discretionEnabled({ get: () => undefined })).toBe(false);
    expect(discretionEnabled({ get: () => null })).toBe(false);
    expect(discretionEnabled({ get: () => "yes" })).toBe(false);
    expect(discretionEnabled({ get: (k: string) => (k === "discretion.enabled" ? true : undefined) })).toBe(true);
  });
});
