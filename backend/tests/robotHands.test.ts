import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setValue } from "@/lib/settings";
import { robotSessionMayReach } from "@/middleware/auth";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { startStackFixture } from "./stackFixture";
import { getDeviceSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const LANDMARKS = { hands: [{ points: Array.from({ length: 21 }, () => [0.25, 0.5]), score: 0.9 }] };

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  setHouseholdSettingValue("house.ambient.enabled", true);
  __setStackClientForTests(null);
});

async function setup() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  setHouseholdSettingValue("home.robots.enabled", true);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(actor.id, "robot", "StackChan", ["mic", "speaker", "screen", "camera"]);
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "test-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  expect(setValue(actor, `device:${deviceId}`, "robot.vision", "continual").ok).toBe(true);
  expect(setValue(actor, `device:${deviceId}`, "device.ambient", "continual").ok).toBe(true);
  return { owner, actor, deviceId, robot };
}

describe("robot hand landmarks", () => {
  test("is reachable only to a robot session and defaults disabled", async () => {
    expect(robotSessionMayReach("POST", "/api/devices/me/hands", [])).toBe(false);
    expect(robotSessionMayReach("POST", "/api/devices/me/hands", ["camera"])).toBe(true);
    const { owner, robot, deviceId } = await setup();
    expect(getDeviceSettingValue(deviceId, "robot.hand_gestures")).toBe(true);
    expect((await owner.postBytes("/api/devices/me/hands", JPEG, "image/jpeg")).status).toBeGreaterThanOrEqual(401);
    expect((await new TestClient().postBytes("/api/devices/me/hands", JPEG, "image/jpeg")).status).toBe(401);
    expect((await robot.postBytes("/api/devices/me/hands", JPEG, "image/jpeg")).status).toBe(503);
  });

  test("camera capability admits the vision route and its absence returns 403", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
    const noCamera = issueDeviceToken(actor.id, "robot", "No camera", ["mic", "speaker"]).token;
    const withCamera = issueDeviceToken(actor.id, "robot", "Camera", ["mic", "speaker", "camera"]).token;
    storeRobotCredential(db.select({ id: devices.id }).from(devices).where(eq(devices.name, "No camera")).get()!.id, "192.0.2.11", "pollen", "rotated");
    storeRobotCredential(db.select({ id: devices.id }).from(devices).where(eq(devices.name, "Camera")).get()!.id, "192.0.2.12", "pollen", "rotated");
    const noCameraClient = new TestClient();
    const cameraClient = new TestClient();
    await noCameraClient.post("/api/auth/devices/redeem", { token: noCamera });
    await cameraClient.post("/api/auth/devices/redeem", { token: withCamera });
    expect((await noCameraClient.postBytes("/api/devices/me/hands", JPEG, "image/jpeg")).status).toBe(403);
    expect((await cameraClient.postBytes("/api/devices/me/hands", JPEG, "image/jpeg")).status).toBe(503);
  });

  test("returns only the hands after all gates pass", async () => {
    const { actor, deviceId, robot } = await setup();
    expect(setValue(actor, `device:${deviceId}`, "robot.hand_gestures", true).ok).toBe(true);
    const calls: string[] = [];
    const fixture = startStackFixture({ "POST /v1/images/hands/landmarks": async (req) => {
      calls.push(`${req.method} ${new URL(req.url).pathname}`);
      expect(req.headers.get("content-type")).toContain("multipart/form-data");
      return Response.json({ ...LANDMARKS, debug: "must not escape" });
    } });
    __setStackClientForTests(fixture.client);
    try {
      const response = await robot.postBytes("/api/devices/me/hands", JPEG, "image/jpeg");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(LANDMARKS);
      expect(calls).toEqual(["POST /v1/images/hands/landmarks"]);
    } finally { fixture.stop(); __setStackClientForTests(null); }
  });

  test("camera off, ambient disabled, guest, bad type and oversized body are refused", async () => {
    const { actor, deviceId, robot } = await setup();
    expect(setValue(actor, `device:${deviceId}`, "robot.hand_gestures", true).ok).toBe(true);
    expect(setValue(actor, `device:${deviceId}`, "robot.vision", "none").ok).toBe(true);
    expect((await robot.postBytes("/api/devices/me/hands", JPEG, "image/jpeg")).status).toBe(403);
    expect(setValue(actor, `device:${deviceId}`, "robot.vision", "continual").ok).toBe(true);
    setHouseholdSettingValue("house.ambient.enabled", false);
    expect((await robot.postBytes("/api/devices/me/hands", JPEG, "image/jpeg")).status).toBe(403);
    setHouseholdSettingValue("house.ambient.enabled", true);
    expect((await robot.postBytes("/api/devices/me/hands", new TextEncoder().encode("no"), "image/jpeg")).status).toBe(415);
    const big = new Uint8Array(600 * 1024); big[0] = 0xff; big[1] = 0xd8;
    expect((await robot.postBytes("/api/devices/me/hands", big, "image/jpeg")).status).toBe(413);
  });

  test("a missing Stack model uses the not-installed response shape", async () => {
    const { actor, deviceId, robot } = await setup();
    expect(setValue(actor, `device:${deviceId}`, "robot.hand_gestures", true).ok).toBe(true);
    const fixture = startStackFixture({ "POST /v1/images/hands/landmarks": async () => Response.json({ error: "hand model not installed", state: "notInstalled" }, { status: 404 }) });
    __setStackClientForTests(fixture.client);
    try {
      const response = await robot.postBytes("/api/devices/me/hands", JPEG, "image/jpeg");
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "not_installed" });
    } finally { fixture.stop(); __setStackClientForTests(null); }
  });
});
