import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue } from "@/lib/settings";
import { MIN_FRAME_INTERVAL_MS, SCENE_FRAME_INTERVAL_MS, __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, sceneContextLine, sceneFor, sceneTiming, waitForLook } from "@/lib/robotVision";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const OLD_CAPTION = "A tidy living room with a sofa and one person standing near a window.";
const NEW_CAPTION = "Nova holds a blue cup in the kitchen.";

beforeEach(() => {
  __setLookForTests(null);
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __setCaptionForTests(async () => OLD_CAPTION);
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(ownerRow.id, "robot", "StackChan");
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  return { ownerRow, deviceId };
}

const frame = (deviceId: string, purpose: "scene" | "ask", now: number) => acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "unknown", purpose, now });
const look = (objects: { label: string; count: number }[]) => ({
  objects: objects.map((object) => ({ label: object.label, count: object.count, score: 0.9, uncertain: false })),
  scene: { light: "bright" as const, tags: [{ label: "kitchen", score: 0.8 }], colours: ["blue"] },
  cost: { ms: 9, tier: "fast" as const },
});
/** Wait until the condition holds, or for at most two seconds. */
const settleSoon = async (predicate: () => boolean) => {
  for (let waited = 0; !predicate() && waited < 200; waited++) await new Promise((resolve) => setTimeout(resolve, 10));
};
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a robot turn waits for the look in flight", () => {
  test("waitForLook resolves only after a slow description finishes, and the line then holds the new caption", async () => {
    const { deviceId } = await household();
    let release: () => void = () => {};
    __setCaptionForTests(() => new Promise((resolve) => { release = () => resolve(NEW_CAPTION); }));
    __setLookForTests(async () => look([{ label: "cup", count: 1 }]));
    const first = frame(deviceId, "scene", 1_000_000);
    await settleSoon(() => sceneContextLine(deviceId, 1_000_000) === null);
    let done = false;
    const waiting = waitForLook(deviceId).then(() => { done = true; });
    await nap(80);
    expect(done).toBe(false);
    release();
    expect((await first).ok).toBe(true);
    await waiting;
    expect(done).toBe(true);
    expect(sceneContextLine(deviceId, 1_001_000)).toContain(NEW_CAPTION);
    expect(sceneContextLine(deviceId, 1_001_000)).not.toContain(OLD_CAPTION);
  });

  test("with no look running waitForLook resolves at once, and gives up after maxMs", async () => {
    const { deviceId } = await household();
    const started = Date.now();
    await waitForLook(deviceId);
    expect(Date.now() - started).toBeLessThan(50);
    let release: () => void = () => {};
    __setCaptionForTests(() => new Promise((resolve) => { release = () => resolve(NEW_CAPTION); }));
    const first = frame(deviceId, "scene", 1_000_000);
    await settleSoon(() => sceneContextLine(deviceId, 1_000_000) === null);
    const start = Date.now();
    await waitForLook(deviceId, 30);
    expect(Date.now() - start).toBeGreaterThanOrEqual(25);
    release();
    expect((await first).ok).toBe(true);
  });

  test("an asked picture during a background look is accepted, not refused", async () => {
    const { deviceId } = await household();
    const releases: Array<() => void> = [];
    let captions = 0;
    __setCaptionForTests(() => { captions++; return new Promise((resolve) => { releases.push(() => resolve(`Description ${captions}.`)); }); });
    __setLookForTests(async () => look([{ label: "sofa", count: 1 }]));
    const first = frame(deviceId, "scene", 1_000_000);
    await settleSoon(() => captions === 1);
    const second = frame(deviceId, "ask", 1_000_000 + MIN_FRAME_INTERVAL_MS);
    for (const release of releases.splice(0)) release();
    // The asked picture joins the look in flight, so its own description starts once the background one is done.
    await settleSoon(() => captions === 2);
    for (const release of releases.splice(0)) release();
    expect((await first).ok).toBe(true);
    const asked = await second;
    expect(asked.ok).toBe(true);
    expect(asked.ok && asked.scene.caption).toBe("Description 2.");
    expect(captions).toBe(2);
  });

  test("a person never carries over into the next look", async () => {
    const { deviceId } = await household();
    __setLookForTests(async () => look([{ label: "person", count: 1 }, { label: "chair", count: 2 }]));
    expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    expect(sceneContextLine(deviceId, 1_001_000)).toContain("a person");
    __setLookForTests(async () => look([{ label: "tv", count: 1 }]));
    expect((await frame(deviceId, "scene", 1_000_000 + SCENE_FRAME_INTERVAL_MS)).ok).toBe(true);
    const line = sceneContextLine(deviceId, 1_000_000 + SCENE_FRAME_INTERVAL_MS + 1_000)!;
    expect(line).toContain("a tv");
    expect(line).not.toContain("2 chairs");   // only what is in the newest picture is said
    expect(line).not.toContain("a person");
    expect(line).not.toContain("1 people");
  });
});
describe("a description carried over from an earlier picture says how old it is", () => {
  test("a background look that reuses the description keeps the time it was written, and the line states that age", async () => {
    const { deviceId } = await household();
    __setCaptionForTests(async () => NEW_CAPTION);
    __setLookForTests(async () => look([{ label: "cup", count: 1 }]));
    const t0 = 1_000_000;
    expect((await frame(deviceId, "scene", t0)).ok).toBe(true);
    expect(sceneContextLine(deviceId, t0 + 1_000)).not.toContain("Described");
    let described = 1;
    __setCaptionForTests(async () => { described++; return OLD_CAPTION; });
    // Five background looks, each four seconds on, the same things in view: the description is reused, not rewritten.
    for (let n = 1; n <= 5; n++) expect((await frame(deviceId, "scene", t0 + n * SCENE_FRAME_INTERVAL_MS)).ok).toBe(true);
    const lastLook = t0 + 5 * SCENE_FRAME_INTERVAL_MS;
    expect(described).toBe(1);
    expect(sceneFor(deviceId, lastLook)?.captionAt).toBe(t0);
    const line = sceneContextLine(deviceId, lastLook + 2_000)!;
    expect(line).toContain("Looked 2 seconds ago");
    expect(line).toContain(`Described 22 seconds ago, so it may no longer be true: ${NEW_CAPTION}`);
    expect(sceneTiming(deviceId, lastLook + 2_000)).toEqual({ lookAgeMs: 2_000, descriptionAgeMs: 22_000 });
  });

  test("a description written from the newest picture carries no second age", async () => {
    const { deviceId } = await household();
    __setCaptionForTests(async () => NEW_CAPTION);
    __setLookForTests(async () => look([{ label: "cup", count: 1 }]));
    expect((await frame(deviceId, "ask", 1_000_000)).ok).toBe(true);
    const line = sceneContextLine(deviceId, 1_003_000)!;
    expect(line).toContain(NEW_CAPTION);
    expect(line).not.toContain("Described");
    expect(sceneTiming(deviceId, 1_003_000)).toEqual({ lookAgeMs: 3_000, descriptionAgeMs: 3_000 });
    expect(sceneTiming("no-such-robot", 1_003_000)).toBeNull();
  });
});
