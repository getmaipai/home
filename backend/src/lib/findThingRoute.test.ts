import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { addDeviceCapability } from "@/lib/devices";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { TestClient } from "../../tests/client";
import { resetDb } from "../../tests/reset-db";
import type { PersonRow } from "@/types";

const geometry = { hfov_deg: 60, vfov_deg: 45, yaw_min_deg: -160, yaw_max_deg: 160, pitch_min_deg: -30, pitch_max_deg: 30 };
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

beforeEach(() => { resetDb(); setHouseholdSettingValue("home.robots.enabled", true); });
async function setup() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  setHouseholdSettingValue("home.robots.enabled", true);
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const { token, deviceId } = issueDeviceToken(person.id, "robot", "Rivet");
  addDeviceCapability(deviceId, "camera");
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  setValue(person, `device:${deviceId}`, "robot.vision", "continual");
  return { person, deviceId, robot };
}

test("the real find path aims, receives only its answer, and reports a centered TV", async () => {
  const { person, deviceId, robot } = await setup();
  let yaw = 0;
  const renderedAt: number[] = [];
  const deps = makeDuplexDeps(person, undefined, deviceId, undefined, {
    look: async () => {
      if (Math.abs(yaw - 120) > 0.001) return [];
      renderedAt.push(yaw);
      return [{ label: "tv", score: .95, box: [.45, .4, .55, .7] }];
    },
  });
  deps.setGeometry?.({ ...geometry, yaw_min_deg: 0, yaw_max_deg: 120 });
  const lines: string[] = [];
  const found = deps.searchTarget?.("turn to the TV", async (message) => {
    if (message instanceof Uint8Array || message.type !== "command" || message.name !== "aim") return;
    yaw = message.yaw_deg ?? yaw;
    const response = await robot.postBytes(`/api/devices/me/vision?purpose=find&aim_id=${message.aim_id}&yaw=${yaw}&pitch=${message.pitch_deg ?? 0}&body_yaw=0.0&settled=1&clamped=1`, jpeg, "image/jpeg");
    expect(response.status).toBe(200);
  }, () => false, (line) => lines.push(line));
  expect(found).toBeInstanceOf(Promise);
  expect(await found).toBe("Found it.");
  expect(renderedAt.length).toBeGreaterThan(0);
  expect(renderedAt.every((angle) => angle === 120)).toBe(true);
  expect(lines).toContain("Looking for the TV.");
});

test("a held find answer gets the fixed safe line", async () => {
  const { person, deviceId, robot } = await setup();
  const deps = makeDuplexDeps(person, undefined, deviceId);
  deps.setGeometry?.(geometry);
  const result = deps.searchTarget?.("look for the TV", async (message) => {
    if (!(message instanceof Uint8Array) && message.type === "command" && message.name === "aim") {
      const response = await robot.request(`/api/devices/me/vision?purpose=find&aim_id=${message.aim_id}&blocked=held`, { method: "POST" });
    expect(response.status).toBe(200);
    }
  }, () => false, () => {});
  expect(result).toBeInstanceOf(Promise);
  expect(await result).toBe("Put me down and I'll look.");
});

test("find is unavailable when robot vision is none", async () => {
  const { person, deviceId } = await setup();
  setValue(person, `device:${deviceId}`, "robot.vision", "none");
  const deps = makeDuplexDeps(person, undefined, deviceId);
  deps.setGeometry?.(geometry);
  expect(deps.searchTarget?.("turn to the TV", () => {}, () => false, () => {})).toBeNull();
});
