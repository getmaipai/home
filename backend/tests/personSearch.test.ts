// A named household member is searched for by face, when anyone asks, and nothing is stored.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { app } from "@/app";
import { db } from "@/db";
import { biometricPrints, memoryRecords, people } from "@/db/schema";
import { createBiometricPrint } from "@/lib/biometricPrints";
import { SFACE_MODEL_ID } from "@/lib/faceModelPins";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { addDeviceCapability } from "@/lib/devices";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { listPlaces } from "@/lib/placeMemory";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { __setFaceModelForTests } from "@/lib/robotFaces";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as voiceMatch from "@/lib/voiceMatch";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const geometry = { hfov_deg: 60, vfov_deg: 45, yaw_min_deg: 0, yaw_max_deg: 120, pitch_min_deg: -30, pitch_max_deg: 30 };
const vector = (at: number) => Array.from({ length: 128 }, (_, i) => (i === at ? 1 : 0));
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => { resetDb(); setHouseholdSettingValue("home.robots.enabled", true); __setPicturedForTests(async (bytes) => bytes); });
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); __setFaceModelForTests(null); __setPicturedForTests(null); });

async function setup() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  setHouseholdSettingValue("home.robots.enabled", true);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const now = new Date().toISOString();
  db.insert(people).values({ id: "person-olivert01", displayName: "Oliver", role: "adult", avatarSeed: "o", source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
  expect(createBiometricPrint(owner, { person_id: "person-olivert01", model_id: SFACE_MODEL_ID, embedding: vector(0) }).ok).toBe(true);
  const { token, deviceId } = issueDeviceToken(owner.id, "robot", "Rivet");
  addDeviceCapability(deviceId, "camera");
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  setValue(owner, `device:${deviceId}`, "robot.vision", "continual");
  return { owner, deviceId, robot };
}

/** Says the line through the real gate, then searches, rendering a face only when the head points at 120 degrees. */
async function ask(line: string, voice: "agree" | null) {
  const { owner, deviceId, robot } = await setup();
  spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue(voice as never));
  let yaw = 0;
  __setFaceModelForTests({
    toPng: async (bytes) => new Uint8Array(await sharp(Buffer.from(bytes)).png().toBuffer()),
    detect: async () => (Math.abs(yaw - 120) > 0.001 ? [] : [{ bbox: [45, 40, 10, 20], score: 0.9 } as never]),
    embed: async () => Float32Array.from(vector(0)),
  });
  const jpeg = new Uint8Array(await sharp({ create: { width: 100, height: 100, channels: 3, background: "#777" } }).jpeg().toBuffer());
  const deps = makeDuplexDeps(owner, undefined, deviceId);
  deps.setGeometry?.(geometry);
  await deps.safetyFirstGate!({ text: line, clip: new Float32Array(16000) });
  const said: string[] = [];
  const search = deps.searchTarget?.(line, async (message) => {
    if (message instanceof Uint8Array || message.type !== "command" || message.name !== "aim") return;
    yaw = message.yaw_deg ?? yaw;
    await robot.postBytes(`/api/devices/me/vision?purpose=find&aim_id=${message.aim_id}&yaw=${yaw}&pitch=${message.pitch_deg ?? 0}&body_yaw=0.0&settled=1&clamped=1`, jpeg, "image/jpeg");
  }, () => false, (text) => said.push(text));
  return { deps, search, said };
}

test("asking for Oliver sweeps to their face and stores nothing extra (plan P49)", async () => {
  const before = { prints: 1, memory: db.select().from(memoryRecords).all().length, places: listPlaces().length };
  const { deps, search, said } = await ask("Rivet, find Oliver", "agree");
  expect(deps.isPersonSearch?.("Rivet, find Oliver")).toBe(true);
  expect(await search!).toBe("Found Oliver.");
  expect(said).toContain("Looking for Oliver.");
  expect(db.select().from(biometricPrints).all().length).toBe(before.prints);
  expect(db.select().from(memoryRecords).all().length).toBe(before.memory);
  expect(listPlaces().length).toBe(before.places);
});

test("anyone may ask, so an unrecognized voice gets the search too (plan P49)", async () => {
  const { search } = await ask("Rivet, where is Oliver?", null);
  expect(await search!).toBe("Found Oliver.");
});

test("a name with no face print, and a guest or child robot camera setting off, are not searched (plan P49)", async () => {
  const { owner, deviceId } = await setup();
  const deps = makeDuplexDeps(owner, undefined, deviceId);
  expect(deps.isPersonSearch?.("find Marlow")).toBe(false);
  expect(deps.isPersonSearch?.("don't look for Oliver")).toBe(false);
  setValue(owner, `device:${deviceId}`, "robot.camera.watch_level", "off");
  expect(deps.isPersonSearch?.("find Oliver")).toBe(false);
});
