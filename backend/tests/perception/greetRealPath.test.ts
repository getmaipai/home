// HUM-GREET-03: the real path. A robot's scene frames go through recognition (the face models come through the test seam), the
// recognized name reaches the arrival detector, and the governor sends one announce to the robot, with every setting at its default.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { newBiometricPrintId } from "@/lib/id";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { noteRobotTurn } from "@/lib/attentiveListening";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __setProposeSleepForTests } from "@/lib/proactive/propose";
import { __setFaceModelForTests, type FaceModelSeam } from "@/lib/robotFaces";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame } from "@/lib/robotVision";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { __resetStrangersForTests } from "@/lib/perception/greetOnArrival";
import { __resetArrivalsForTests } from "@/lib/perception/arrivals";
import { __resetUnpromptedForTests } from "@/lib/unpromptedBudget";
import { __resetSceneAutoStatesForTests } from "@/lib/sceneAutoStates";
import { encryptSecret } from "@/lib/secrets";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

setDefaultTimeout(30_000);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const SAGE_PRINT = Array.from({ length: 128 }, (_, i) => i / 128);
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await Bun.sleep(30); };

let row: PersonRow;
let deviceId: string;
let spoken: Array<{ text: string }> = [];
let logs: string[] = [];
let showFace = true;
let stranger = false;
let gestures: Array<{ gesture: string }> = [];
let infoSpy: ReturnType<typeof spyOn> | undefined;
const T0 = Date.now();

const seam: FaceModelSeam = {
  async toPng(jpeg) { return jpeg; },
  async detect() { return showFace ? [{ bbox: [0, 0, 16, 16], rightEye: [4, 6], leftEye: [12, 6], nose: [8, 10], rightMouth: [5, 13], leftMouth: [11, 13], score: 0.9 }] : []; },
  async embed() { return stranger ? Float32Array.from(SAGE_PRINT, (_, i) => (i === 64 ? 1 : 0)) : Float32Array.from(SAGE_PRINT); },
};

function enroll(personId: string): void {
  const now = new Date().toISOString();
  db.insert(biometricPrints).values({ id: newBiometricPrintId(), personId, modality: "face", modelId: "sface-2021dec", modelSha256: "test-sha256", dim: 128, embeddingEncrypted: encryptSecret(JSON.stringify(SAGE_PRINT)), capturedBy: null, consentAt: now, consentedByPersonId: personId, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1700000000000:0:greet" }).run();
}
const frame = (now: number) => acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now });

beforeEach(async () => {
  __setLookForTests(null); __setPicturedForTests(async (bytes) => bytes);
  resetDb(); __resetRobotVisionForTests(); __resetArrivalsForTests(); __resetStrangersForTests(); __resetUnpromptedForTests(); __resetSceneAutoStatesForTests();
  __setCaptionForTests(async () => "A tidy living room.");
  __setProposeSleepForTests(async () => {});
  setHouseholdSettingValue("home.robots.enabled", true);
  spoken = []; logs = []; showFace = true; stranger = false; gestures = [];
  expect((await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  deviceId = issueDeviceToken(row.id, "robot", "Pip").deviceId;
  expect(setValue(row, `person:${row.id}`, "person.vision.watch", "identify").ok).toBe(true);
  enroll(row.id);
  __setFaceModelForTests(seam);
  let handlers: ReturnType<typeof deviceCommandWebSocket>;
  const ws = { readyState: 1, close: () => {}, send: (raw: string) => {
    const event = JSON.parse(raw);
    if (event.kind === "notify_gesture") { gestures.push(event.payload); return; }
    if (event.kind !== "announce") return;
    spoken.push(event.payload);
    queueMicrotask(() => handlers.onMessage!({ data: JSON.stringify({ type: "ack", id: event.id, result: "said", heard_by_someone: true }) } as never, ws as never));
  } };
  handlers = deviceCommandWebSocket(deviceId);
  handlers.onOpen!(new Event("open"), ws as never);
  noteRobotTurn(deviceId, Date.now() - 60_000);
  infoSpy = spyOn(console, "info").mockImplementation((line: string) => { logs.push(String(line)); });
});
afterEach(() => infoSpy?.mockRestore());

describe("a recognized adult walking into view", () => {
  test("scene frames with default settings end in one announce to the robot", async () => {
    for (let i = 0; i < 4; i++) { expect((await frame(T0 + i * 5_000)).ok).toBe(true); await settle(); }
    expect(spoken).toHaveLength(1);
    expect(logs.some((line) => /^\[greeting\] said say ok$/.test(line))).toBe(true);
  });

  test("a stay that goes on does not greet again on later frames", async () => {
    for (let i = 0; i < 12; i++) { await frame(T0 + i * 5_000); await settle(); }
    expect(spoken).toHaveLength(1);
  });

  test("a held arrival logs the gate that stopped it, with no name", async () => {
    setHouseholdSettingValue("robot.initiative.enabled", false);
    for (let i = 0; i < 3; i++) { await frame(T0 + i * 5_000); await settle(); }
    expect(spoken).toHaveLength(0);
    const held = logs.filter((line) => line.startsWith("[greeting] arrival held"));
    expect(held).toEqual(["[greeting] arrival held initiative_off"]);
    expect(logs.join("\n")).not.toContain("Sage");
  });
});

describe("someone Home does not know walking into view on an adult's robot", () => {
  test("gets a look and a nod, once, and never words or a name", async () => {
    stranger = true;
    for (let i = 0; i < 6; i++) { await frame(T0 + i * 5_000); await settle(); }
    expect(spoken).toHaveLength(0);
    expect(logs.filter((line) => line === "[greeting] gesture sent stranger")).toHaveLength(1);
    expect(gestures).toEqual([{ gesture: "arrival" }]);
  });

  test("a mode set to off keeps even the nod away", async () => {
    stranger = true;
    setHouseholdSettingValue("robot.greetings.mode", "off");
    for (let i = 0; i < 6; i++) { await frame(T0 + i * 5_000); await settle(); }
    expect(logs.filter((line) => line.includes("stranger"))).toHaveLength(0);
  });

  test("quiet hours hold the nod too (21:00 to 07:00 stored)", async () => {
    stranger = true;
    setHouseholdSettingValue("household.quiet_hours.from", "21:00");
    setHouseholdSettingValue("household.quiet_hours.to", "07:00");
    expect(setValue(row, `person:${row.id}`, "time.time_zone", "UTC").ok).toBe(true);
    const night = Date.UTC(2026, 11, 25, 3, 0, 0);
    for (let i = 0; i < 6; i++) { await frame(night + i * 5_000); await settle(); }
    const { quietHours } = await import("@/lib/notifications");
    expect(gestures).toHaveLength(0);
    expect(logs).toContain("[greeting] stranger held quiet_hours");
  });
});
