// ROBOT-NET-08 (Home half): one named test per Home-enforced row of the robot threat model.
// Rows covered by name elsewhere: gateway stamp narrows only (devices.test.ts "the gateway device stamp can
// only narrow a session"), announced capabilities grant no routes (robotCapabilityScope.test.ts), single-use
// enrollment code (robotHost.test.ts "gateway creation returns address, control port and single-use code"),
// no secrets in pairing logs (pairingNoSecretsInLogs.test.ts). Gateway rows: commons bot-host tests/test_gateway_security.py.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
});

async function ownerPerson(): Promise<{ client: TestClient; personId: string }> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  return { client, personId: person.id };
}

async function pairedRobot(personId: string, name: string) {
  const { token, deviceId } = issueDeviceToken(personId, "robot", name);
  storeRobotCredential(deviceId, "test-host", "pollen", "rotated-test-password");
  const robot = new TestClient();
  await robot.post("/api/auth/devices/redeem", { token });
  return { robot, token, deviceId };
}

describe("robot network security (Home)", () => {
  test("a revoked robot is refused while a second robot keeps working", async () => {
    const { client: admin, personId } = await ownerPerson();
    const first = await pairedRobot(personId, "Reachy");
    const second = await pairedRobot(personId, "Other");
    expect((await first.robot.get("/api/devices/me/hub-endpoints")).status).toBe(200);
    expect((await admin.request(`/api/devices/${first.deviceId}`, { method: "DELETE" })).status).toBe(200);
    expect((await first.robot.get("/api/devices/me/hub-endpoints")).status).toBe(401);
    expect((await second.robot.get("/api/devices/me/hub-endpoints")).status).toBe(200);
  });

  test("a robot session is refused on every route off its list, for every method", async () => {
    const { personId } = await ownerPerson();
    const { robot } = await pairedRobot(personId, "Reachy");
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      for (const path of ["/api/settings", "/api/people", "/api/devices", "/api/auth/sessions"]) {
        const res = await robot.request(path, { method });
        // 403 where the route exists, 404 where it has no such method: never a 2xx.
        expect([403, 404], `${method} ${path}`).toContain(res.status);
        if (method === "GET") expect(res.status, path).toBe(403);
      }
    }
  });

  test("a device token in a query string is not a credential", async () => {
    const { personId } = await ownerPerson();
    const { token } = await pairedRobot(personId, "Reachy");
    const stranger = new TestClient();
    for (const path of ["/api/devices/me/hub-endpoints", "/api/devices/me/vision"]) {
      const res = await stranger.request(`${path}?token=${encodeURIComponent(token)}&session=${encodeURIComponent(token)}`, { method: path.endsWith("vision") ? "POST" : "GET" });
      expect(res.status, path).toBe(401);
    }
  });

  test("one robot's gateway stamp cannot be used with another robot's session", async () => {
    const { personId } = await ownerPerson();
    const first = await pairedRobot(personId, "Reachy");
    const second = await pairedRobot(personId, "Other");
    const res = await second.robot.get("/api/devices/me/hub-endpoints", { "x-maipai-gateway-device": first.deviceId });
    expect(res.status).toBe(403);
  });

  test("a person's own session cannot carry a gateway stamp", async () => {
    const { client: admin, personId } = await ownerPerson();
    const { deviceId } = await pairedRobot(personId, "Reachy");
    expect((await admin.get("/api/devices", { "x-maipai-gateway-device": deviceId })).status).toBe(403);
  });
});
