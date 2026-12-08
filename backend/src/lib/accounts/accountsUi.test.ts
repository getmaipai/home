import { describe, expect, test } from "bun:test";
import { ACCOUNT_CLIENT_SETTINGS_KEYS } from "@/settings/accountClientKeys";
import { getRegistry } from "@/lib/settingsRegistry";

describe("account client keys", () => {
  test("six household secrets are declared", () => {
    expect(ACCOUNT_CLIENT_SETTINGS_KEYS.length).toBe(6);
  });

  test("every key is a household secret present in the merged registry", () => {
    const registry = getRegistry();
    for (const entry of ACCOUNT_CLIENT_SETTINGS_KEYS) {
      expect(entry.secret).toBe(true);
      expect(entry.scope).toBe("household");
      const found = registry.find((key) => key.key === entry.key);
      expect(found).toBeDefined();
    }
  });
});
