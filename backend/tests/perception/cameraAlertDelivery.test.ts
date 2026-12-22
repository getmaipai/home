import { afterEach, expect, spyOn, test } from "bun:test";
import * as notifications from "@/lib/notifications";
import { db } from "@/db";
import { people, cameraAlertRules } from "@/db/schema";
import { deliverRecognitionToCameraAlerts } from "@/lib/perception/frigateMqtt";
import { resetDb } from "../reset-db";

afterEach(() => resetDb());
test("an enabled rule delivers the narration once to each adult recipient", async () => {
  const now = new Date().toISOString();
  const person = { id: "person-alert-test", displayName: "Sage", nickname: null, bio: null, accent: null, birthdate: null, role: "adult", avatarSeed: "x", source: "manual", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "x", enabled: true, guestExpiresAt: null, controls: null } as any;
  db.insert(people).values(person).run();
  const rule = { id: "alert-rule-delivery-test", name: "Delivery", enabled: true, cameras: [], match: { kind: "carrier", carriers: ["amazon"] }, zones: [], when: { windows: [], home_mode: "any" }, min_confidence: 0.5, cooldown: { seconds: 0, scope: "rule" }, recipients: [person.id], channels: ["in_app"], wording: "narration" };
  db.insert(cameraAlertRules).values({ id: rule.id, rule, createdAt: now, updatedAt: now }).run();
  const sent = spyOn(notifications, "trigger").mockResolvedValue();
  await deliverRecognitionToCameraAlerts({ source_id: "source-front-door", at: now, objects: [], people: [], vehicles: [], packages: [], carriers: [{ brand: "amazon", where: "uniform", via: "vision" }], narration: "An Amazon driver is at the front door with a package.", confidence: 0.9, tiers: [], withheld: [] } as any, "event-test");
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0]?.[1]).toEqual({ text: "An Amazon driver is at the front door with a package." });
  sent.mockRestore();
});
