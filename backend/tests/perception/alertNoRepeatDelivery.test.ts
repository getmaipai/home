// SHB-05 part 2: the repeat guard on the real delivery path. One car past four driveway cameras is one notification,
// leave and return is two, and what was already there at a restart is not announced.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as notifications from "@/lib/notifications";
import { db } from "@/db";
import { people, cameraAlertRules } from "@/db/schema";
import { __resetCameraAlertRepeatsForTests, deliverRecognitionToCameraAlerts, seedCameraAlertRepeats } from "@/lib/perception/frigateMqtt";
import { resetDb } from "../reset-db";

const MIN = 60_000;
const T0 = Date.parse("2026-12-31T15:00:00Z");
const iso = new Date(T0).toISOString();
const person = { id: "person-alert-repeat", displayName: "Sage", nickname: null, bio: null, accent: null, birthdate: null, role: "adult", avatarSeed: "x", source: "manual", localOnly: false, createdAt: iso, updatedAt: iso, deletedAt: null, hlc: "x", enabled: true, guestExpiresAt: null, controls: null } as any;
const rule = (over: Record<string, unknown> = {}) => ({ id: "alert-rule-driveway-car", name: "Driveway car", enabled: true, cameras: [], areas: ["driveway"], trigger: "entered", rearm_seconds: 600, match: { kind: "vehicle" }, zones: [], when: { windows: [], home_mode: "any" }, min_confidence: 0.5, cooldown: { seconds: 0, scope: "area" }, recipients: [person.id], channels: ["in_app"], wording: "narration", ...over });
const car = (camera: string) => ({ source_id: `source-frigate-${camera}`, at: iso, objects: [], people: [], vehicles: [{ kind: "car" }], packages: [], carriers: [], narration: "A car pulled into the driveway.", confidence: 0.9, tiers: [], withheld: [] }) as any;
let sent: ReturnType<typeof spyOn>;

beforeEach(() => {
  __resetCameraAlertRepeatsForTests();
  db.insert(people).values(person).run();
  sent = spyOn(notifications, "trigger").mockResolvedValue();
});
afterEach(() => { sent.mockRestore(); resetDb(); });
const save = (value: Record<string, unknown>) => db.insert(cameraAlertRules).values({ id: String(value.id), rule: value, createdAt: iso, updatedAt: iso }).run();

test("one car past four driveway cameras is one notification, with a repeat key", async () => {
  save(rule());
  for (const [index, camera] of ["street", "gate", "garage", "side"].entries()) {
    await deliverRecognitionToCameraAlerts(car(camera), `event-${camera}`, undefined, { moving: true, area: "driveway", now: T0 + index * 5_000 });
  }
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0]?.[2]).toMatchObject({ recipientId: person.id, repeatKey: "alert-rule-driveway-car:event-street" });
});

test("a rule with areas ignores a camera in another area", async () => {
  save(rule());
  await deliverRecognitionToCameraAlerts(car("patio"), "event-patio", undefined, { moving: true, area: "back_yard", now: T0 });
  await deliverRecognitionToCameraAlerts(car("nowhere"), "event-nowhere", undefined, { moving: true, area: null, now: T0 });
  expect(sent).toHaveBeenCalledTimes(0);
});

test("a parked car is silent; leaving and coming back after the quiet time alerts again", async () => {
  save(rule());
  await deliverRecognitionToCameraAlerts(car("gate"), "event-1", undefined, { moving: true, area: "driveway", now: T0 });
  for (let minute = 1; minute <= 40; minute += 3) await deliverRecognitionToCameraAlerts(car("gate"), "event-1", undefined, { moving: false, area: "driveway", now: T0 + minute * MIN });
  await deliverRecognitionToCameraAlerts(car("gate"), "event-2", undefined, { moving: true, area: "driveway", now: T0 + 45 * MIN });
  await deliverRecognitionToCameraAlerts(car("garage"), "event-3", undefined, { moving: true, area: "driveway", now: T0 + 47 * MIN });
  expect(sent).toHaveBeenCalledTimes(2);
});

test("after a restart, what was already there is not announced", async () => {
  save(rule());
  seedCameraAlertRepeats([{ eventId: "event-parked", camera: "gate", area: "driveway" }], T0);
  await deliverRecognitionToCameraAlerts(car("gate"), "event-parked", undefined, { moving: true, area: "driveway", now: T0 + 1_000 });
  await deliverRecognitionToCameraAlerts(car("side"), "event-same-car", undefined, { moving: true, area: "driveway", now: T0 + 2_000 });
  expect(sent).toHaveBeenCalledTimes(0);
  await deliverRecognitionToCameraAlerts(car("gate"), "event-later", undefined, { moving: true, area: "driveway", now: T0 + 11 * MIN });
  expect(sent).toHaveBeenCalledTimes(1);
});

test("a rule with no trigger keeps today's behavior: every matching event is sent", async () => {
  const { areas: _areas, trigger: _trigger, rearm_seconds: _rearm, ...old } = rule({ id: "alert-rule-old-style", cooldown: { seconds: 0, scope: "rule" } }) as Record<string, unknown>;
  save(old);
  await deliverRecognitionToCameraAlerts(car("gate"), "event-a", undefined, { moving: true, area: "driveway", now: T0 });
  await deliverRecognitionToCameraAlerts(car("gate"), "event-a", undefined, { moving: false, area: "driveway", now: T0 + 1_000 });
  expect(sent).toHaveBeenCalledTimes(2);
});
