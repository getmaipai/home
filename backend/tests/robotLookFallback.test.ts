// The live hub's ask picture: Home calls the Stack's Look with detail "detailed", a Stack that has not built that tier yet answers 422,
// and without a second call the robot is left with nothing but the caption. These tests pin the fast retry and the longer look budget.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, sceneContextLine, sceneFor } from "@/lib/robotVision";
import { startStackFixture } from "./stackFixture";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const CAPTION = "A tidy living room with a sofa and one person standing near a window.";
// One look may run up to 20 s now, so these tests need more than bun's 5 s default per test.
setDefaultTimeout(30_000);

beforeEach(() => {
  __setLookForTests(null);
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __setCaptionForTests(async () => CAPTION);
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(ownerRow.id, "robot", "StackChan", ["mic", "speaker", "screen", "camera"]);
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { owner, ownerRow, deviceId, robot };
}

describe("the asked look falls back to the fast tier", () => {
  test("a detailed look refused with 422 is asked again as fast, and the fast answer is kept", async () => {
    const { robot, deviceId } = await household();
    const details: string[] = [];
    const stack = startStackFixture({
      "POST /v1/images/looks": async (req) => {
        const form = await req.formData();
        const detail = String(form.get("detail"));
        details.push(detail);
        if (detail === "detailed") return Response.json({ error: "not available yet", code: "detail_unavailable" }, { status: 422 });
        return Response.json({
          objects: [{ label: "couch", count: 1, score: 0.8, uncertain: false }],
          scene: { light: "dim", colours: ["green"], tags: [{ label: "living room", score: 0.7 }] },
          cost: { ms: 14, tier: "fast" },
        });
      },
    });
    __setStackClientForTests(stack.client);
    try {
      expect((await robot.postBytes("/api/devices/me/vision?purpose=ask", JPEG, "image/jpeg")).status).toBe(200);
    } finally {
      stack.stop();
    }
    expect(details).toEqual(["detailed", "fast"]);
    const line = sceneContextLine(deviceId)!;
    expect(line).toContain("a couch");
    expect(line).not.toContain("colours:");
    expect(sceneFor(deviceId)?.look?.objects.map((object) => object.label)).toEqual(["couch"]);
  });

  test("a background picture asks once, as fast, with no second call", async () => {
    const { deviceId } = await household();
    const details: string[] = [];
    const stack = startStackFixture({
      "POST /v1/images/looks": async (req) => {
        const form = await req.formData();
        details.push(String(form.get("detail")));
        return Response.json({
          objects: [{ label: "lamp", count: 1, score: 0.7, uncertain: false }],
          scene: { light: "bright", colours: [], tags: [] },
          cost: { ms: 12, tier: "fast" },
        });
      },
    });
    __setStackClientForTests(stack.client);
    try {
      expect((await acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "unknown", purpose: "scene", now: 1_000_000 })).ok).toBe(true);
    } finally {
      stack.stop();
    }
    expect(details).toEqual(["fast"]);
  });

  test("when both tiers refuse, the caption carries the frame and nothing is logged about it", async () => {
    const { deviceId } = await household();
    let looks = 0;
    __setLookForTests(async (_bytes, detail) => {
      looks++;
      if (detail === "detailed") return null;
      return null;
    });
    expect((await acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "unknown", purpose: "ask", now: 1_000_000 })).ok).toBe(true);
    expect(looks).toBe(2);
    expect(sceneContextLine(deviceId, 1_001_000)).toContain(CAPTION);
  });

  test("one look may take up to 20 s before Home gives up on it", async () => {
    const { deviceId } = await household();
    // The Stack's first look starts a worker and takes longer than the old 8 s budget, so this one answers after 9 s.
    const stack = startStackFixture({
      "POST /v1/images/looks": async (req) => {
        await new Promise((resolve) => setTimeout(resolve, 9_000));
        return Response.json({
          objects: [{ label: "tv", count: 1, score: 0.9, uncertain: false }],
          scene: { light: "dark", colours: [], tags: [] },
          cost: { ms: 9_000, tier: "fast" },
        });
      },
    });
    __setStackClientForTests(stack.client);
    try {
      expect((await acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "unknown", purpose: "scene", now: 1_000_000 })).ok).toBe(true);
    } finally {
      stack.stop();
    }
    // The frame is stored at the timestamp the caller passed, so read it back inside its own 90 s window.
    expect(sceneFor(deviceId, 1_004_500)?.look?.objects.map((object) => object.label)).toEqual(["tv"]);
  });
});