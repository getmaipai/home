// CODE-NOTIFY-03: every list that names the coding alert types agrees. A type added to one sibling list and missed in another fails here.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NOTIFICATION_TYPES } from "@/lib/notificationTypes";
import { CODING_ALERT_TYPES } from "@/lib/closedPushType";
import { CHILD_VISIBLE_SETTING_KEYS } from "@/lib/settingsMinorSnapshot";
import { getRegistry } from "@/lib/settingsRegistry";
import { QUIET_HOLD_CLASS } from "@/lib/quietHoldClass";

const SIBLINGS = ["coding.needs_you", "coding.session_done", "coding.session_failed"];

describe("the coding alert types", () => {
  test("the closed-phone list holds exactly the three siblings", () => { expect([...CODING_ALERT_TYPES].map(String).sort()).toEqual([...SIBLINGS].sort()); });
  test.each(SIBLINGS)("%s is declared, configurable and has its Telegram switch in the settings registry", (id) => {
    const type = NOTIFICATION_TYPES.find((t) => t.id === id)!;
    expect(type.configurable).toBe(true);
    expect(getRegistry().some((k) => k.key === `notifications.${id}.telegram`)).toBe(true);
  });
  test.each(SIBLINGS)("%s has a quiet-hours class", (id) => { expect(QUIET_HOLD_CLASS[id]).toBeDefined(); });
  test.each(SIBLINGS)("%s is on the channel list the minor snapshot keeps, like its siblings", (id) => {
    expect(CHILD_VISIBLE_SETTING_KEYS).toContain(`notifications.${id}.telegram`);
  });
  test.each(SIBLINGS)("%s is on the frontend's old-page snapshot list", (id) => {
    const text = readFileSync(join(import.meta.dir, "../../frontend/src/shell/pages/settings/settingsMatrix.test.ts"), "utf8");
    expect(text).toContain(`"${id}"`);
  });
});
