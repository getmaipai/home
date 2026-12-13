import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { createHostedRobot } from "@/lib/devices";
import { getRobotCheckin } from "@/lib/robotCheckin";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const robotsDir = join(dataDir, "robots");
let deviceId = "";
let owner: TestClient;
let robot: TestClient;

function payload(overrides: Record<string, unknown> = {}) {
  return { device_id: deviceId, board: "m5stack-stack-chan", online: true, last_seen: "2026-10-21T12:00:00.000Z", connected_since: "2026-10-21T11:59:00.000Z", ip: "192.168.1.8", firmware_version: "0.2.24", bot_version: "0.2.24", rssi: -48, signal: "strong", free_heap_internal: 10000, free_heap_min: 9000, psram_free: 20000, boot_reason: 1, crash_resets: 0, battery_level: 87, charging: false, ...overrides };
}

beforeEach(async () => {
  resetDb();
  rmSync(robotsDir, { recursive: true, force: true });
  owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Owner", secret: "correcthorse" });
  const personId = db.select({ id: people.id }).from(people).where(eq(people.displayName, "Owner")).get()!.id;
  setHouseholdSettingValue("home.robots.enabled", true);
  const device = createHostedRobot("Activity robot", personId);
  deviceId = device.id;
  mkdirSync(join(robotsDir, deviceId), { recursive: true });
  writeFileSync(join(robotsDir, deviceId, "host.json"), JSON.stringify({ deviceId, label: device.name, personId, ports: { voice: 10001, avatar: 10002, vision: 10003 }, createdAt: new Date().toISOString() }));
  const { token } = issueDeviceToken(personId, "robot", "Activity robot", ["no_vendor_login"], deviceId);
  robot = new TestClient();
  await robot.post("/api/auth/devices/redeem", { token });
});

afterEach(() => rmSync(robotsDir, { recursive: true, force: true }));

describe("robot activity", () => {
  test("keeps the reported activity next to battery facts and shows it on the software route", async () => {
    expect((await robot.put("/api/devices/me/checkin", payload({ activity: "asleep" }))).status).toBe(204);
    expect(getRobotCheckin(deviceId)).toMatchObject({ activity: "asleep" });
    const software = await owner.get(`/api/robots/hosts/${deviceId}/software`);
    expect(await software.json()).toMatchObject({ checkin: { activity: "asleep" } });
    expect((await robot.put("/api/devices/me/checkin", payload({ activity: "awake" }))).status).toBe(204);
    expect(getRobotCheckin(deviceId)).toMatchObject({ activity: "awake" });
    expect(await (await owner.get(`/api/robots/hosts/${deviceId}/software`)).json()).toMatchObject({ checkin: { activity: "awake" } });
  });

  test("an odd activity value becomes null instead of failing the check-in", async () => {
    expect((await robot.put("/api/devices/me/checkin", payload({ activity: "sleeping" }))).status).toBe(204);
    expect(getRobotCheckin(deviceId)).toMatchObject({ activity: null });
    expect((await robot.put("/api/devices/me/checkin", payload())).status).toBe(204);
    expect(await (await owner.get(`/api/robots/hosts/${deviceId}/software`)).json()).toMatchObject({ checkin: { activity: null } });
  });
});