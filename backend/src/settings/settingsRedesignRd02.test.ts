import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { getRegistry } from "@/lib/settingsRegistry";
import { setValue } from "@/lib/settings";
import { resetDb } from "../../tests/reset-db";
import { TestClient } from "../../tests/client";

beforeEach(() => resetDb());

const movedGroups: Record<string, string> = {
  "home.base_url": "household.integrations",
  "home.access_token": "household.integrations",
  "home.refresh_token": "household.integrations_advanced",
  "home.token_expires_at": "household.integrations_advanced",
  "safety.alarm.sensors": "household.integrations",
  "integrations.undo_retention_days": "household.service_other",
  "integrations.reply_guard_unlinked": "household.service_mail",
  "mail.blocklist_refresh": "household.service_mail",
  "household.immich.url": "household.service_media",
  "household.plex.url": "household.service_media",
  "household.plex.owner_token": "household.service_media",
  "household.overseerr.url": "household.service_media",
  "household.frigate.url": "household.service_cameras",
  "household.frigate.login": "household.service_cameras",
  "household.frigate.tls_pin": "household.service_cameras",
  "household.frigate.no_signin": "household.service_cameras",
  "household.frigate.mqtt_url": "household.service_cameras",
  "household.frigate.mqtt_login": "household.service_cameras",
  "household.family_files.url": "household.service_storage",
  "household.storage.url": "household.service_storage",
  "household.storage.login": "household.service_storage",
  "household.places.enabled": "household.service_other",
  "household.paddy.url": "household.service_other",
  "perception.cameras": "household.notice",
  "perception.camera_rooms": "household.notice",
  "perception.thing_memory": "household.notice",
  "care.enabled": "household.notice_care",
  "care.door_sensors": "household.notice_care",
  "care.stove_sensors": "household.notice_care",
  "care.person_sensors": "household.notice_care",
  "care.posture_cameras": "household.notice_care",
  "care.away_watch": "household.notice_care",
  "care.recipients": "household.notice_care",
  "urgent.enabled": "household.notice",
  "people.learn_at_home": "household.notice_learning",
  "people.infer_likes": "household.notice_learning",
  "learning.enabled": "household.notice_learning",
  "learning.curiosity": "household.notice_learning",
  "learning.consolidation.enabled": "household.notice_learning",
  "learning.lookups": "household.notice_learning",
  "learning.kinds.enabled": "household.notice_learning",
};

describe("SETTINGS-RD-02 service groups", () => {
  test("every moved key keeps household scope, level and owner/admin write access", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    await client.post("/api/people", { displayName: "Admin", role: "admin", secret: "correcthorse2" });
    await client.post("/api/people", { displayName: "Marlow", role: "teen" });
    await client.post("/api/people", { displayName: "Nova", role: "child" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const admin = db.select().from(people).where(eq(people.displayName, "Admin")).get()!;
    const teen = db.select().from(people).where(eq(people.displayName, "Marlow")).get()!;
    const child = db.select().from(people).where(eq(people.displayName, "Nova")).get()!;
    const registry = getRegistry();

    expect(Object.keys(movedGroups)).toHaveLength(41);
    for (const [key, group] of Object.entries(movedGroups)) {
      const definition = registry.find((entry) => entry.key === key);
      expect(definition, key).toBeDefined();
      expect(definition, key).toMatchObject({ scope: "household", lives_in: group });
      const basicKeys = new Set(["safety.alarm.sensors", "integrations.undo_retention_days", "mail.blocklist_refresh"]);
      expect(definition!.level, key).toBe(basicKeys.has(key) ? "basic" : "advanced");
      expect(setValue(owner, "household", key, definition!.default).ok, `${key}: owner`).toBe(true);
      expect(setValue(admin, "household", key, definition!.default).ok, `${key}: admin`).toBe(true);
      expect(setValue(teen, "household", key, definition!.default).ok, `${key}: teen`).toBe(false);
      expect(setValue(child, "household", key, definition!.default).ok, `${key}: child`).toBe(false);
    }
  });
});
