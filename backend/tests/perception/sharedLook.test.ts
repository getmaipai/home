import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests } from "@/lib/robotVision";
import {
  clearSharedLook,
  labelSharedLook,
  noteSharedLook,
  sharedLookLine,
  sharedLookLineFor,
  __resetSharedLookForTests,
} from "@/lib/perception/sharedLook";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);

beforeEach(() => {
  __setLookForTests(null);
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __resetSharedLookForTests();
  __setCaptionForTests(async () => "A living room.");
});

describe("sharedLook memory (HUM-85)", () => {
  test("a note then the look's labels names the commonest thing that is not a person", () => {
    noteSharedLook("d1", 10, 1_000);
    labelSharedLook("d1", [{ label: "person", count: 2 }, { label: "chair", count: 3 }, { label: "tv", count: 1 }], 1_500);
    const line = sharedLookLine("d1", 2_000)!;
    expect(line).toContain("toward the chair");
    expect(line).toContain("you looked too");
    expect(line).toContain("a guess from the direction of their head");
  });

  test("with no label the line says left or right of the robot (positive bearings are to its left)", () => {
    noteSharedLook("d1", 30, 1_000);
    expect(sharedLookLine("d1", 1_500)).toContain("off to your left");
    noteSharedLook("d2", -30, 1_000);
    expect(sharedLookLine("d2", 1_500)).toContain("off to your right");
  });

  test("a look straight ahead says so, and a person alone is not a thing looked at", () => {
    noteSharedLook("d1", 0, 1_000);
    labelSharedLook("d1", [{ label: "person", count: 1 }], 1_200);
    const line = sharedLookLine("d1", 1_500)!;
    expect(line).not.toContain("person");
    expect(line).toContain("straight ahead");
  });

  test("it is gone after 60 seconds, and a clear drops it at once", () => {
    noteSharedLook("d1", 10, 1_000);
    expect(sharedLookLine("d1", 1_000 + 59_000)).not.toBeNull();
    expect(sharedLookLine("d1", 1_000 + 61_000)).toBeNull();
    noteSharedLook("d1", 10, 100_000);
    clearSharedLook("d1");
    expect(sharedLookLine("d1", 100_500)).toBeNull();
  });

  test("labels with no waiting note change nothing", () => {
    labelSharedLook("d1", [{ label: "tv", count: 1 }], 1_000);
    expect(sharedLookLine("d1", 1_200)).toBeNull();
  });

  test("a child's turn gets nothing; a teen or adult's turn gets the line", () => {
    noteSharedLook("d1", 10, 1_000);
    expect(sharedLookLineFor("d1", "child", 1_500)).toBeNull();
    expect(sharedLookLineFor("d1", "teen", 1_500)).not.toBeNull();
    expect(sharedLookLineFor("d1", "adult", 1_500)).not.toBeNull();
  });
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(ownerRow.id, "robot", "StackChan", ["no_vendor_login", "mic", "speaker", "screen", "camera"]);
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { ownerRow, deviceId, robot };
}

const tvLook = async () => ({
  objects: [{ label: "person", count: 1, score: 0.9, uncertain: false }, { label: "tv", count: 1, score: 0.9, uncertain: false }],
  scene: { light: "bright" as const, tags: [{ label: "living room", score: 0.8 }], colours: ["blue"] },
  cost: { ms: 9, tier: "fast" as const },
});

describe("the vision route takes purpose=shared_look (HUM-85)", () => {
  test("a shared_look picture is described like a scene picture and names the television", async () => {
    const { robot, deviceId } = await household();
    __setLookForTests(tvLook);
    const res = await robot.postBytes("/api/devices/me/vision?purpose=shared_look&bearing_deg=25", JPEG, "image/jpeg");
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain("tv");
    expect(sharedLookLine(deviceId, Date.now())).toContain("toward the tv");
  });

  test("a missing or impossible bearing is refused with what to send", async () => {
    const { robot } = await household();
    for (const url of ["/api/devices/me/vision?purpose=shared_look", "/api/devices/me/vision?purpose=shared_look&bearing_deg=400", "/api/devices/me/vision?purpose=shared_look&bearing_deg=abc"]) {
      const res = await robot.postBytes(url, JPEG, "image/jpeg");
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain("bearing_deg");
    }
  });

  test("a robot set to look only when asked refuses a shared_look picture", async () => {
    const { robot, ownerRow, deviceId } = await household();
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.vision", "on_demand").ok).toBe(true);
    const res = await robot.postBytes("/api/devices/me/vision?purpose=shared_look&bearing_deg=10", JPEG, "image/jpeg");
    expect(res.status).toBe(403);
    expect(sharedLookLine(deviceId, Date.now())).toBeNull();
  });

  test("turning the camera off clears what was looked at", async () => {
    const { robot, ownerRow, deviceId } = await household();
    __setLookForTests(tvLook);
    await robot.postBytes("/api/devices/me/vision?purpose=shared_look&bearing_deg=25", JPEG, "image/jpeg");
    expect(sharedLookLine(deviceId, Date.now())).not.toBeNull();
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.vision", "none").ok).toBe(true);
    expect(sharedLookLine(deviceId, Date.now())).toBeNull();
  });
});
