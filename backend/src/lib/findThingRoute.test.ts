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
import { __setCaptionForTests, __setLookForTests, filterNameableNames, sceneFor, setFaceHooks, tellableFaces } from "@/lib/robotVision";
import { describesFaces, enrolledFaces, recognizeFaces, remembersUnnamed, speakingFrame, stillNameable } from "@/lib/robotFaces";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { noteFinishedSurvey } from "@/lib/placeRoom";
import { TestClient } from "../../tests/client";
import { resetDb } from "../../tests/reset-db";
import type { PersonRow } from "@/types";
import { __setCameraFetchForTests } from "@/lib/perception/cameraSource";
import { __recordWhereSighting, __resetWhereIsForTests } from "@/lib/whereIs";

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
    find: async () => ({ state: "ok", objects: [{ query: "tv", score: .95, box: [.45, .4, .55, .7] }] }),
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


test("vision returns Mind observations only when mind=1 on an accepted scene", async () => {
  const { person, deviceId, robot } = await setup();
  noteFinishedSurvey({ deviceId, verdict: "known", placeId: "place-mind-test", placeName: "Kitchen", seenAgain: 1, added: 0, dropped: 0, survey: { views: [], things: [] } });
  __setLookForTests(async () => ({ objects: [{ label: "mug", count: 2, score: .9, uncertain: false, box: [.1, .2, .3, .4] }], scene: { light: "bright", tags: [], colours: [] }, cost: { ms: 1, tier: "fast" } }));
  __setCaptionForTests(async () => "A mug.");
  __setPicturedForTests(async (bytes) => bytes);
  let liveNameable = true;
  setFaceHooks({
    enrolled: () => [{ personId: "person-mind", name: "Ari", watch: "identify", embedding: new Float32Array([1]) }],
    remembers: () => false,
    describes: () => false,
    recognize: async () => ({ names: [{ personId: "person-mind", name: "Ari" }], unknown: 2 }),
    stillNameable: () => liveNameable,
    speaking: async () => {},
  });
  const on = await robot.postBytes("/api/devices/me/vision?purpose=scene&mind=1", jpeg, "image/jpeg");
  expect(on.status).toBe(200);
  expect(await on.json()).toMatchObject({ seen: { objects: [{ label: "mug", count: 2, uncertain: false, box: [.1, .2, .3, .4] }], names: ["Ari"], unknown: 2, room: "Kitchen" } });
  // A second picture this soon is refused as too fast, so the two refusals are checked on the scene the first one left.
  const scene = sceneFor(deviceId)!;
  expect(setValue(person, `device:${deviceId}`, "robot.camera.watch_level", "off").ok).toBe(true);
  expect(tellableFaces(deviceId, scene)).toEqual({ names: [], unknown: 0 });
  expect(setValue(person, `device:${deviceId}`, "robot.camera.watch_level", "identify").ok).toBe(true);
  liveNameable = false;
  expect(tellableFaces(deviceId, scene)).toEqual({ names: [], unknown: 2 });
  setFaceHooks({ enrolled: enrolledFaces, remembers: remembersUnnamed, describes: describesFaces, recognize: recognizeFaces, stillNameable, speaking: speakingFrame });
  __setPicturedForTests(null);
  __setLookForTests(null);
  __setCaptionForTests(null);
});

test("mind=0 does not add observations", async () => {
  const { robot } = await setup();
  const response = await robot.postBytes("/api/devices/me/vision?purpose=scene&mind=0", jpeg, "image/jpeg");
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("seen");
});

test("a normal session cannot post a robot vision frame", async () => {
  const response = await new TestClient().postBytes("/api/devices/me/vision?mind=1", jpeg, "image/jpeg");
  expect(response.status).toBe(401);
});

test("mind=1 also answers an asked picture", async () => {
  const { robot } = await setup();
  __setLookForTests(async () => ({ objects: [], scene: { light: "bright", tags: [], colours: [] }, cost: { ms: 1, tier: "fast" } }));
  __setCaptionForTests(async () => "A room.");
  const response = await robot.postBytes("/api/devices/me/vision?purpose=ask&mind=1", jpeg, "image/jpeg");
  expect(await response.json()).toHaveProperty("seen.objects");
  __setLookForTests(null);
  __setCaptionForTests(null);
});

test("a no-longer-nameable print removes its name from scene observations", () => {
  expect(filterNameableNames([{ personId: "live", name: "Ari" }, { personId: "gone", name: "Bea" }], (personId) => personId === "live")).toEqual([{ personId: "live", name: "Ari" }]);
});
test("phase2 any word reaches the Stack find path through the duplex runtime", async () => {
  const { person, deviceId, robot } = await setup();
  let finds = 0;
  const deps = makeDuplexDeps(person, undefined, deviceId, undefined, {
    look: async () => [{ label: "dog", score: .95, box: [.48, .48, .52, .52] }],
    find: async (_jpeg, queries) => { finds++; expect(queries).toContain("lamp"); return { state: "ok", objects: [{ query: "lamp", score: .9, box: [.48, .48, .52, .52] }] }; },
  });
  deps.setGeometry?.({ ...geometry, yaw_min_deg: 0, yaw_max_deg: 0 });
  const result = deps.searchTarget?.("turn to the lamp", async (message) => {
    if (!(message instanceof Uint8Array) && message.type === "command" && message.name === "aim") {
      await robot.postBytes(`/api/devices/me/vision?purpose=find&aim_id=${message.aim_id}&yaw=0&pitch=0&body_yaw=0&settled=1`, jpeg, "image/jpeg");
    }
  }, () => false, () => {});
  expect(result).toBeInstanceOf(Promise);
  expect(await result).toBe("Found it.");
  expect(finds).toBeGreaterThan(0);
});

test("phase4 robot voice answers recent dog sightings without moving, then aims when unknown", async () => {
  const { person, deviceId, robot } = await setup();
  let cameraFetches = 0;
  __setCameraFetchForTests(async () => { cameraFetches++; return new Response(jpeg, { headers: { "content-type": "image/jpeg" } }); });
  const deps = makeDuplexDeps(person, undefined, deviceId, undefined, {
    look: async () => [{ label: "dog", score: .95, box: [.48, .48, .52, .52] }],
    find: async (_jpeg, queries) => ({ state: "ok", objects: [{ query: queries[0]!, score: .95, box: [.48, .48, .52, .52] }] }),
  });
  deps.setGeometry?.({ ...geometry, yaw_min_deg: 0, yaw_max_deg: 0 });
  const aim = async (message: any) => {
    if (!(message instanceof Uint8Array) && message.type === "command" && message.name === "aim") {
      await robot.postBytes(`/api/devices/me/vision?purpose=find&aim_id=${message.aim_id}&yaw=0&pitch=0&body_yaw=0&settled=1`, jpeg, "image/jpeg");
    }
  };
  __recordWhereSighting("dog", "camera.den");
  let aims = 0;
  expect(await deps.searchTarget?.("where's the dog", async (message) => { if (!(message instanceof Uint8Array) && message.type === "command" && message.name === "aim") aims++; await aim(message); }, () => false, () => {})).toBe("I see the dog in the camera now.");
  expect(aims).toBe(0); expect(cameraFetches).toBe(0);
  __resetWhereIsForTests();
  expect(await deps.searchTarget?.("where's the dog", async (message) => { if (!(message instanceof Uint8Array) && message.type === "command" && message.name === "aim") aims++; await aim(message); }, () => false, () => {})).toBe("Found it.");
  expect(aims).toBeGreaterThan(0);
  __setCameraFetchForTests(null); __resetWhereIsForTests();
});
