import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deviceCommands, people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { createRobotOffer, dispatchRobotOffers } from "@/lib/robotOffers";
import { trigger } from "@/lib/notifications";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { createHostedRobot } from "@/lib/devices";
import { dataDir } from "@/lib/paths";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { __resetUnpromptedForTests } from "@/lib/unpromptedBudget";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

// FEEL-6: offers, spoken notifications and attentive speaking share one per-person hourly count; alarms bypass it.
beforeEach(() => { resetDb(); __resetUnpromptedForTests(); });
afterEach(() => setSystemTime());

const NOON = new Date(2026, 9, 16, 12, 0, 0);
const at = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

async function household() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const adult = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  setHouseholdSettingValue("household.quiet_hours.from", "21:00");
  setHouseholdSettingValue("household.quiet_hours.to", "07:00");
  setHouseholdSettingValue("robot.initiative.tiers_spoken", "all");
  setHouseholdSettingValue("robot.initiative.max_offers_per_hour", 2);
  const robot = issueDeviceToken(adult.id, "robot", "Reachy Mini").deviceId;
  expect(setValue(adult, `device:${robot}`, "robot.initiative.allowed_here", true).ok).toBe(true);
  expect((await client.request("/api/settings", { method: "PUT", body: { scope: `person:${adult.id}`, key: "notifications.time_sensitive.robot", value: true } })).status).toBe(200);
  registerPackageNotificationTypes({ id: "test-budget", notifications: [
    { id: "test-budget.ready", level: "time_sensitive", audience: "person", template: "Dinner {n}", configurable: true, default_channels: ["in_app"], privacy: false },
    { id: "alarm.due", level: "time_sensitive", audience: "person", template: "Alarm", configurable: true, default_channels: ["in_app"], privacy: false },
  ] });
  return { adult, robot };
}
const notifyCommands = (robot: string) => db.select().from(deviceCommands).all().filter((row) => row.deviceId === robot && row.kind === "notify").length;

test("two spoken notices use the hour's budget, so an offer is held with rate_limit; an alarm still reaches the robot", async () => {
  setSystemTime(NOON);
  const { adult, robot } = await household();
  await trigger("test-budget.ready", { n: "1" }, { personId: adult.id });
  await trigger("test-budget.ready", { n: "2" }, { personId: adult.id });
  expect(notifyCommands(robot)).toBe(2);
  await trigger("test-budget.ready", { n: "3" }, { personId: adult.id }); // over budget: still in the list, not said
  expect(notifyCommands(robot)).toBe(2);
  const offer = createRobotOffer({ personId: adult.id, tier: 2, text: "Your package is out for delivery today.", nonPersonalLine: "I have something for you.", provenance: "heartbeat:delivery", expiresAt: at(10) } as never);
  const result = dispatchRobotOffers(at(1));
  expect(result.sent).toEqual([]);
  expect(result.held).toEqual([{ id: offer.id, hold: "rate_limit" }]);
  await trigger("alarm.due", { task: "Alarm" }, { personId: adult.id });
  expect(notifyCommands(robot)).toBe(3);
});

test("a sent offer counts toward the same budget the spoken notices draw on", async () => {
  setSystemTime(NOON);
  const { adult, robot } = await household();
  createRobotOffer({ personId: adult.id, tier: 2, text: "Your package is out for delivery today.", nonPersonalLine: "I have something for you.", provenance: "heartbeat:delivery", expiresAt: at(10) } as never);
  expect(dispatchRobotOffers(at(0)).sent).toHaveLength(1);
  await trigger("test-budget.ready", { n: "1" }, { personId: adult.id });
  await trigger("test-budget.ready", { n: "2" }, { personId: adult.id });
  expect(notifyCommands(robot)).toBe(1);
});

test("an attentive 'addressed' speak is held once the hour's budget is spent, through the real attention route", async () => {
  setSystemTime(NOON);
  const { adult } = await household();
  const robotsDir = join(dataDir, "robots");
  const hosted = createHostedRobot("Attentive robot", adult.id);
  mkdirSync(join(robotsDir, hosted.id), { recursive: true });
  writeFileSync(join(robotsDir, hosted.id, "host.json"), JSON.stringify({ deviceId: hosted.id, label: hosted.name, personId: adult.id, ports: { voice: 10001, avatar: 10002, vision: 10003 }, createdAt: new Date().toISOString() }));
  const { token } = issueDeviceToken(adult.id, "robot", "Attentive robot", ["no_vendor_login"], hosted.id);
  const robot = new TestClient();
  await robot.post("/api/auth/devices/redeem", { token });
  setHouseholdSettingValue("home.robots.enabled", true);
  expect(setValue(adult, `device:${hosted.id}`, "robot.attentive.enabled", true).ok).toBe(true);
  const ask = async () => (await (await robot.post("/api/devices/me/attention", { facing: "toward", distance_m: 1.2, face_count: 1 })).json()) as { speak: boolean; reason: string };
  try {
    expect(await ask()).toEqual({ speak: true, reason: "addressed" }); // 1 of 2
    clearAttentionStates();
    expect(await ask()).toEqual({ speak: true, reason: "addressed" }); // 2 of 2
    clearAttentionStates();
    expect(await ask()).toEqual({ speak: false, reason: "rate_limit" });
  } finally { rmSync(robotsDir, { recursive: true, force: true }); }
});
