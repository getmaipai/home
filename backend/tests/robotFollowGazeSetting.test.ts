import { describe, expect, test } from "bun:test";
import { ROBOT_SETTINGS_KEYS } from "../src/settings/robotSettingsKeys.js";

describe("robot.follow_gaze (HUM-83)", () => {
  test("is a device boolean that defaults off", () => {
    const key = ROBOT_SETTINGS_KEYS.find((entry) => entry.key === "robot.follow_gaze");
    expect(key).toBeDefined();
    expect(key?.scope).toBe("device");
    expect(key?.selector).toBe("boolean");
    expect(key?.default).toBe(false);
  });
});
