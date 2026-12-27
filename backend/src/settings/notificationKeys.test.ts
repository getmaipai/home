import { describe, expect, test } from "bun:test";
import { NOTIFICATION_SETTINGS_KEYS } from "./notificationKeys";

describe("Bark notification setting labels", () => {
  test("use plain reminder, alarm, and timer names", () => {
    const labels = Object.fromEntries(NOTIFICATION_SETTINGS_KEYS.map(({ key, label }) => [key, label]));
    expect(labels["notifications.remind.due.bark"]).toBe("Send to Bark when a reminder is due");
    expect(labels["notifications.alarm.due.bark"]).toBe("Send to Bark when an alarm is due");
    expect(labels["notifications.timer.done.bark"]).toBe("Send to Bark when a timer is done");
    expect(Object.values(labels).some((label) => /remind\.due|alarm\.due|timer\.done/.test(label))).toBe(false);
  });
});
