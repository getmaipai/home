// PLACE-03: the robot's survey routes and the admin's place routes (RULES.md Place memory P5, P6).
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __resetSurveysForTests, __setSurveyDepsForTests } from "@/lib/placeSurvey";
import { listPlaces } from "@/lib/placeMemory";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const SHA = "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetSurveysForTests();
  __setSurveyDepsForTests({
    look: async () => ({ objects: [{ label: "couch", score: 0.9, box: [0.4, 0.4, 0.6, 0.6] }] }),
    fingerprint: async () => ({ vector: [1, 0, 0], model_id: "image-tool-dinov2-base", model_sha256: SHA }),
  });
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(ownerRow.id, "robot", "Reachy", ["camera"]);
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { owner, ownerRow, deviceId, robot };
}

describe("the robot's survey routes", () => {
  test("frames then finish make a place, and the answer carries the name and counts only", async () => {
    const { robot } = await household();
    const first = await robot.postBytes("/api/devices/me/survey/s1/frame?yaw=-45&pitch=0&light=bright", JPEG, "image/jpeg");
    expect(first.status).toBe(200);
    const second = await robot.postBytes("/api/devices/me/survey/s1/frame?yaw=45&pitch=0&light=bright", JPEG, "image/jpeg");
    expect(await second.json()).toEqual({ ok: true, frames: 2, recognized: false });
    await robot.postBytes("/api/devices/me/survey/s1/frame?yaw=90&pitch=0&light=bright", JPEG, "image/jpeg");
    const done = await robot.post("/api/devices/me/survey/s1/finish", {});
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ ok: true, verdict: "unsure", place_id: null, say: null });
    expect(listPlaces()).toHaveLength(0);
    for (const yaw of [-45, 45, 90]) await robot.postBytes(`/api/devices/me/survey/s2/frame?yaw=${yaw}&pitch=0&light=bright`, JPEG, "image/jpeg");
    expect(await (await robot.post("/api/devices/me/survey/s2/finish", {})).json()).toMatchObject({ verdict: "new", place_name: "The room with the couch" });
    expect(listPlaces()).toHaveLength(1);
  });

  test("a frame says when the room is already recognized, so the robot can stop looking", async () => {
    const { robot } = await household();
    const look = (survey: string, yaw: number) => robot.postBytes(`/api/devices/me/survey/${survey}/frame?yaw=${yaw}&pitch=0&light=bright`, JPEG, "image/jpeg");
    await look("s1", 0);
    await look("s1", 20);
    await look("s1", -20);
    await robot.post("/api/devices/me/survey/s1/finish", {});
    expect(await (await look("s2", 0)).json()).toEqual({ ok: true, frames: 1, recognized: false });   // one glance is not enough
    expect(await (await look("s2", 40)).json()).toEqual({ ok: true, frames: 2, recognized: false });
    await look("s2", -40);
    await robot.post("/api/devices/me/survey/s2/finish", {});
    expect(await (await look("s3", 0)).json()).toEqual({ ok: true, frames: 1, recognized: false });
    expect(await (await look("s3", 40)).json()).toEqual({ ok: true, frames: 2, recognized: true });
  });

  test("a person's session, no session and a bad type are refused", async () => {
    const { owner, robot } = await household();
    expect((await owner.postBytes("/api/devices/me/survey/s1/frame?yaw=0&pitch=0&light=dim", JPEG, "image/jpeg")).status).toBeGreaterThanOrEqual(401);
    expect((await new TestClient().postBytes("/api/devices/me/survey/s1/frame?yaw=0&pitch=0&light=dim", JPEG, "image/jpeg")).status).toBe(401);
    expect((await robot.postBytes("/api/devices/me/survey/s1/frame?yaw=0&pitch=0&light=dim", new TextEncoder().encode("not a jpeg"), "image/jpeg")).status).toBe(415);
    expect(listPlaces()).toEqual([]);
  });

  test("robot.vision none stops surveys, and finishing an empty survey is a clear error", async () => {
    const { ownerRow, deviceId, robot } = await household();
    expect((await robot.post("/api/devices/me/survey/empty/finish", {})).status).toBe(400);
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.vision", "none").ok).toBe(true);
    expect((await robot.postBytes("/api/devices/me/survey/s1/frame?yaw=0&pitch=0&light=dim", JPEG, "image/jpeg")).status).toBe(403);
  });
});

describe("the admin's place routes", () => {
  async function withPlace() {
    const h = await household();
    for (const survey of ["s1", "s2"]) {
      for (let i = 0; i < 3; i++) await h.robot.postBytes(`/api/devices/me/survey/${survey}/frame?yaw=0&pitch=0&light=bright`, JPEG, "image/jpeg");
      await h.robot.post(`/api/devices/me/survey/${survey}/finish`, {});
    }
    return { ...h, place: listPlaces()[0]! };
  }

  test("an admin lists places with their things and no fingerprints, and can rename one", async () => {
    const { owner, place } = await withPlace();
    const listed = await owner.get("/api/place-memory");
    expect(listed.status).toBe(200);
    const body = await listed.json() as { places: Array<{ id: string; name: string; things: Array<{ label: string }> }> };
    expect(body.places[0]!.things[0]!.label).toBe("couch");
    expect(JSON.stringify(body)).not.toContain("embedding");
    expect((await owner.put(`/api/place-memory/${place.id}`, { name: "Living room" })).status).toBe(200);
    expect(listPlaces()[0]!.name).toBe("Living room");
  });

  test("a non-admin cannot see or change places", async () => {
    const { owner, place } = await withPlace();
    const kid = await owner.post("/api/people", { displayName: "Pippa", role: "adult", secret: "adultpin1" });
    expect(kid.status).toBe(201);
    const id = ((await kid.json()) as { id: string }).id;
    const other = new TestClient();
    await other.post("/api/auth/verify-secret", { personId: id, secret: "adultpin1" });
    expect((await other.get("/api/place-memory")).status).toBe(403);
    expect((await other.delete(`/api/place-memory/${place.id}`)).status).toBe(403);
    expect(listPlaces().length).toBe(1);
  });

  test("an admin forgets one thing, one place, then everything", async () => {
    const { owner, robot, place } = await withPlace();
    expect((await owner.delete(`/api/place-memory/things/${place.things[0]!.id}`)).status).toBe(204);
    expect(listPlaces()[0]!.things).toEqual([]);
    expect((await owner.delete(`/api/place-memory/${place.id}`)).status).toBe(204);
    expect(listPlaces()).toEqual([]);
    expect((await owner.delete(`/api/place-memory/${place.id}`)).status).toBe(404);
    await robot.postBytes("/api/devices/me/survey/s2/frame?yaw=0&pitch=0&light=bright", JPEG, "image/jpeg");
    await robot.post("/api/devices/me/survey/s2/finish", {});
    expect((await owner.delete("/api/place-memory")).status).toBe(204);
    expect(listPlaces()).toEqual([]);
  });
});
