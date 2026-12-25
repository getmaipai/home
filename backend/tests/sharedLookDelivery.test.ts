// HUM-86: a shared look that arrives while Home is up is taken, learned, and reaches the next spoken turn. The robot's log
// showed 7 too_fast and 3 busy: the look rode the 30 s scene clock and was dropped during any chat turn.
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, MIN_FRAME_INTERVAL_MS } from "@/lib/robotVision";
import { __resetSharedLookForTests } from "@/lib/perception/sharedLook";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { acquireTurnLease, __resetTurnActivityForTests } from "@/lib/turnActivity";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const T0 = Date.now();
const SIGNAL = new AbortController().signal;
const tvLook = async () => ({
  objects: [{ label: "person", count: 1, score: 0.9, uncertain: false }, { label: "tv", count: 1, score: 0.9, uncertain: false }],
  scene: { light: "bright" as const, tags: [{ label: "living room", score: 0.8 }], colours: ["blue"] },
  cost: { ms: 9, tier: "fast" as const },
});

beforeEach(() => {
  __setLookForTests(null);
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __resetSharedLookForTests();
  __resetTurnActivityForTests();
  __setCaptionForTests(async () => "A living room.");
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(row.id, "robot", "StackChan", ["no_vendor_login", "mic", "speaker", "screen", "camera"]);
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { row, deviceId, robot };
}
const picture = (deviceId: string, purpose: "scene" | "ask", now: number, sharedLook = false) =>
  acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "bright", purpose, sharedLook, now });

describe("a shared look is not refused for the reasons that refused the pictures in the log", () => {
  test("a look right after a scene picture is taken (its own clock, not the scene clock)", async () => {
    const { deviceId } = await household();
    __setLookForTests(tvLook);
    expect((await picture(deviceId, "scene", T0)).ok).toBe(true);
    const next = await picture(deviceId, "scene", T0 + 100, true);
    expect(next.ok).toBe(true);
  });

  test("a look during a running chat turn is taken: that is when people point at things", async () => {
    const { deviceId } = await household();
    __setLookForTests(tvLook);
    const lease = acquireTurnLease();
    lease.engage();
    try {
      expect((await picture(deviceId, "scene", T0, true)).ok).toBe(true);
    } finally {
      lease.release();
    }
  });

  test("two looks closer than the 4 s floor are still paced: the second says too_fast", async () => {
    const { deviceId } = await household();
    __setLookForTests(tvLook);
    expect((await picture(deviceId, "scene", T0, true)).ok).toBe(true);
    const second = await picture(deviceId, "scene", T0 + MIN_FRAME_INTERVAL_MS - 1, true);
    expect(second.ok).toBe(false);
    expect(!second.ok && second.code).toBe("too_fast");
    expect((await picture(deviceId, "scene", T0 + MIN_FRAME_INTERVAL_MS, true)).ok).toBe(true);
  });
});

describe("Home says it learned what was looked at, and the spoken turn gets it", () => {
  test("the route logs the learning with no words and no picture content, and 'what am I looking at' carries the thing", async () => {
    const { row, deviceId, robot } = await household();
    __setLookForTests(tvLook);
    const info = spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const res = await robot.postBytes("/api/devices/me/vision?purpose=shared_look&bearing_deg=25", JPEG, "image/jpeg");
      expect(res.status).toBe(200);
      const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("shared look"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("learned");
      expect(lines[0]).not.toContain("tv");
      expect(lines[0]).not.toContain("living room");
    } finally {
      info.mockRestore();
    }
    const { output } = await contextNode(withTurnDefaults({ actor: row, surface: "robot", conversationId: "", deviceId, speakerEvidence: { person: row.id, basis: "signed_in", level: "confirmed" } } as never), { utterance: "what am I looking at" }, SIGNAL);
    const item = output.items.find((i: { id: string }) => i.id === "robot-shared-look") as { text: string } | undefined;
    expect(item?.text).toContain("toward the tv");
  });

  test("an unknown speaker on the robot is treated as a child (P5): the line is theirs alone and is not given", async () => {
    const { row, deviceId, robot } = await household();
    __setLookForTests(tvLook);
    await robot.postBytes("/api/devices/me/vision?purpose=shared_look&bearing_deg=25", JPEG, "image/jpeg");
    const { output } = await contextNode(withTurnDefaults({ actor: row, surface: "robot", conversationId: "", deviceId } as never), { utterance: "what am I looking at" }, SIGNAL);
    expect(output.items.find((i: { id: string }) => i.id === "robot-shared-look")).toBeUndefined();
  });
});
