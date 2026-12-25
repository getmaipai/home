import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __setFaceModelForTests, type FaceModelSeam } from "@/lib/robotFaces";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, forgetScene, robotSceneBlock, sceneContextLine } from "@/lib/robotVision";
import { __resetPersonAttributesForTests, attributesFor } from "@/lib/perception/personAttributes";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { __resetStackEngineForTests, __setStackClientForTests, getStackClient } from "@/lib/stackEngine";
import { setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";

setDefaultTimeout(20_000);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
let calls = 0;

const face = { box: [0, 0, 80, 80], face_px: 80, quality: "ok", age: { years: 38, low: 30, high: 46 }, gender: { label: "woman", confidence: 0.95 }, race: null, expression: null };
const seam: FaceModelSeam = {
  async toPng(jpeg) { return jpeg; },
  async detect() { return [{ bbox: [0, 0, 80, 80], rightEye: [4, 6], leftEye: [12, 6], nose: [8, 10], rightMouth: [5, 13], leftMouth: [11, 13], score: 0.9 }]; },
  async embed() { return null; },
};

async function robot(on: boolean | "default", role: "adult" | "child" = "adult"): Promise<{ deviceId: string }> {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  let ownerId = row.id;
  if (role === "child") ownerId = ((await (await owner.post("/api/people", { displayName: "Rin", role: "child" })).json()) as { id: string }).id;
  const { deviceId } = issueDeviceToken(ownerId, "robot", "Robot");
  if (on === false) expect((await setValue(row, `device:${deviceId}`, "robot.perception.attributes", false)).ok).toBe(true);
  if (on === true) expect((await setValue(row, `device:${deviceId}`, "robot.perception.attributes", true)).ok).toBe(true);
  return { deviceId };
}

const look = (deviceId: string, now: number) => acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now });

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetRobotVisionForTests();
  __resetPersonAttributesForTests();
  __setStackClientForTests({ ...getStackClient(), faceAttributes: async () => { calls++; return { faces: [face], model_ids: [] } as never; } });
  __setFaceModelForTests(seam);
  __setPicturedForTests(async (jpeg) => jpeg);
  __setLookForTests(async () => null);
  __setCaptionForTests(async () => "a person at a table");
  calls = 0;
});

afterEach(() => {
  __setFaceModelForTests(null);
  __setPicturedForTests(null);
  __setLookForTests(null);
  __setCaptionForTests(null);
  __resetStackEngineForTests();
  useDefaultScriptedStack();
});

describe("HUM-54 appearance guesses in the robot's view", () => {
  test("stored off: no call to the Stack and no guess", async () => {
    const { deviceId } = await robot(false);
    const now = Date.now();
    await look(deviceId, now);
    expect(calls).toBe(0);
    expect(sceneContextLine(deviceId, now, true)).not.toContain("Guesses from appearance");
  });

  test("D1: a child's robot keeps it off by default, with no call to the Stack", async () => {
    const { deviceId } = await robot("default", "child");
    const now = Date.now();
    await look(deviceId, now);
    expect(calls).toBe(0);
    expect(sceneContextLine(deviceId, now, true)).not.toContain("Guesses from appearance");
  });

  test("D1: an adult's robot reads it on by default and asks the Stack", async () => {
    const { deviceId } = await robot("default");
    await look(deviceId, Date.now());
    expect(calls).toBeGreaterThan(0);
  });

  test("a guess reaches only a line built for a person who asked", async () => {
    const { deviceId } = await robot(true);
    const now = Date.now();
    await look(deviceId, now - 10_000);
    await look(deviceId, now);
    expect(calls).toBe(2);
    expect(robotSceneBlock(deviceId, now, true)).toContain("looks like a woman, around 30 to 46");
    expect(robotSceneBlock(deviceId, now, true)).toContain("only if the person asks");
    expect(robotSceneBlock(deviceId, now)).not.toContain("Guesses from appearance");
    expect(sceneContextLine(deviceId, now)).not.toContain("Guesses from appearance");
  });

  test("an identified adult's turn carries the guess, a stranger's child-safe turn does not", async () => {
    const { deviceId } = await robot(true);
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
    const now = Date.now();
    await look(deviceId, now - 10_000);
    await look(deviceId, now);
    const sceneOf = async (speakerEvidence: unknown) => {
      const state = withTurnDefaults({ actor: owner, surface: "robot", deviceId, conversationId: "", speakerEvidence } as never);
      const { output } = await contextNode(state, { utterance: "how old do they look?" }, new AbortController().signal);
      return output.items.find((item) => item.id === "robot-scene")?.text ?? "";
    };
    expect(await sceneOf({ person: owner.id, basis: "voice", level: "confirmed" })).toContain("Guesses from appearance");
    expect(await sceneOf(null)).not.toContain("Guesses from appearance");
  });

  test("a new conversation forgets the guesses", async () => {
    const { deviceId } = await robot(true);
    await look(deviceId, Date.now());
    forgetScene(deviceId);
    expect(attributesFor(deviceId, Date.now())).toEqual({});
  });
});
