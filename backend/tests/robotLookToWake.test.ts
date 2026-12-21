// RULES D1: look to wake is on by default, but nothing using the camera turns on by itself on a minor's or guest's robot.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { robotLookToWake } from "@/lib/robotLook";
import { setValue } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function robotOf(role: string | null) {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  let personId = sage.id;
  if (role) personId = (await (await owner.post("/api/people", { displayName: "Pippa", role })).json() as { id: string }).id;
  return { sage, deviceId: issueDeviceToken(personId, "robot", "Reachy").deviceId };
}

describe("look to wake by default", () => {
  test("is on for an adult's robot", async () => {
    expect(robotLookToWake((await robotOf(null)).deviceId)).toBe(true);
  });

  for (const role of ["child", "teen", "guest"]) {
    test(`is off for a ${role}'s robot`, async () => {
      expect(robotLookToWake((await robotOf(role)).deviceId)).toBe(false);
    });

    test(`is on for a ${role}'s robot once an admin turns it on`, async () => {
      const { sage, deviceId } = await robotOf(role);
      expect(setValue(sage, `device:${deviceId}`, "robot.wake.stare", true).ok).toBe(true);
      expect(robotLookToWake(deviceId)).toBe(true);
    });
  }

  test("an admin's off choice wins on an adult's robot", async () => {
    const { sage, deviceId } = await robotOf(null);
    expect(setValue(sage, `device:${deviceId}`, "robot.wake.stare", false).ok).toBe(true);
    expect(robotLookToWake(deviceId)).toBe(false);
  });
});
