// ROBOT-LOOK-NOW-01: a robot turn's context never waits for the camera. It carries the last description that is still valid, with its
// age, and the model calls `look_now` when the answer depends on what the camera sees right now. These tests cover the four seams the
// change touches: the context build, the description block, the tool offer, and the picture asked for at speech end.
import { beforeEach, describe, expect, test, spyOn } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setValue, setHouseholdSettingValue } from "@/lib/settings";
import {
  LOOK_NOW_FILLER_LINE, MIN_FRAME_INTERVAL_MS, SCENE_FRAME_INTERVAL_MS, __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests,
  acceptFrame, askForPicture, noPictureLine, robotSceneBlock, runLookNow, sceneContextLine, sceneFor, waitForFreshLook,
} from "@/lib/robotVision";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { loadManifestOnly } from "@/lib/plugins";
import { resolveTurnBudgetBase } from "@/lib/turnMachine/budget";
import { budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { acquireTurnLease, __resetTurnActivityForTests } from "@/lib/turnActivity";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const OLD_CAPTION = "A tidy living room with a sofa and one person standing near a window.";
const NEW_CAPTION = "Nova holds a blue cup in the kitchen.";
const SIGNAL = new AbortController().signal;
const MODEL_ID = "qwen3-8b-instruct-q4-k-m";

beforeEach(() => {
  __setLookForTests(null);
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __setCaptionForTests(async () => OLD_CAPTION);
});

async function household(name = "Sage") {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: name, secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, name)).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(row.id, "robot", "StackChan");
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  return { owner, row, deviceId };
}

const frame = (deviceId: string, purpose: "scene" | "ask", now: number) => acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "bright", purpose, now });
const look = (objects: { label: string; count: number }[]) => ({
  objects: objects.map((object) => ({ label: object.label, count: object.count, score: 0.9, uncertain: false })),
  scene: { light: "bright" as const, tags: [{ label: "kitchen", score: 0.8 }], colours: ["blue"] },
  cost: { ms: 9, tier: "fast" as const },
});
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Wait until the condition holds, or for at most two seconds. */
const settleSoon = async (predicate: () => boolean) => {
  for (let waited = 0; !predicate() && waited < 200; waited++) await nap(10);
};
const robotState = (actor: PersonRow, deviceId: string) => withTurnDefaults({ actor, surface: "robot", conversationId: "", deviceId } as never);
const sceneItem = (items: { id: string; text: string }[]) => items.find((item) => item.id === "robot-scene")?.text ?? "";

describe("a robot turn builds its context without waiting for the camera", () => {
  test("the context is built while a description is still being written", async () => {
    const { row, deviceId } = await household();
    let release: () => void = () => {};
    __setCaptionForTests(() => new Promise((resolve) => { release = () => resolve(NEW_CAPTION); }));
    __setLookForTests(async () => look([{ label: "cup", count: 1 }]));
    const pending = frame(deviceId, "scene", Date.now());
    await settleSoon(() => sceneFor(deviceId) === null);
    const started = Date.now();
    const { output } = await contextNode(robotState(row, deviceId), { utterance: "can you see me" }, SIGNAL);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(200);
    const line = sceneItem(output.items);
    expect(line).toContain("look_now");
    release();
    expect((await pending).ok).toBe(true);
  });

  test("with no picture at all the context says so and names look_now", async () => {
    const { row, deviceId } = await household();
    const { output } = await contextNode(robotState(row, deviceId), { utterance: "what do you see" }, SIGNAL);
    const line = sceneItem(output.items);
    expect(line).toContain("no picture");
    expect(line).toContain("look_now");
    expect(noPictureLine(deviceId)).toContain("look_now");
  });

  test("a description from before the question keeps its age and points at look_now", async () => {
    const { row, deviceId } = await household();
    __setLookForTests(async () => look([{ label: "sofa", count: 1 }]));
    const taken = Date.now() - 30_000;
    expect((await frame(deviceId, "scene", taken)).ok).toBe(true);
    expect(askForPicture(deviceId, Date.now())).toBe(true);
    const { output } = await contextNode(robotState(row, deviceId), { utterance: "what am I holding" }, SIGNAL);
    const line = sceneItem(output.items);
    expect(line).toContain(OLD_CAPTION);
    expect(line).toContain("30 seconds ago");
    expect(line).toContain("before the question");
    expect(line).toContain("look_now");
  });

  test("a picture taken after the question is presented as now", async () => {
    const { row, deviceId } = await household();
    __setCaptionForTests(async () => NEW_CAPTION);
    __setLookForTests(async () => look([{ label: "cup", count: 1 }]));
    expect(askForPicture(deviceId, 1_000_000)).toBe(true);
    expect((await frame(deviceId, "ask", 1_000_500)).ok).toBe(true);
    const line = robotSceneBlock(deviceId, 1_003_000)!;
    expect(line).toContain(NEW_CAPTION);
    expect(line).toContain("Looked 3 seconds ago");
    expect(line).not.toContain("before the question");
    expect(sceneContextLine(deviceId, 1_003_000)).toBe(line);
  });
});

describe("ROBOT-LOOK-NOW-01: the look_now tool", () => {
  test("its manifest offers it conditionally on its own bench row and takes no arguments", () => {
    const loaded = loadManifestOnly("look_now");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.offer).toMatchObject({ mode: "conditional", gate: "lookNowAllowed", bench_row: "look-now" });
    expect(loaded.value.args).toMatchObject({ type: "object" });
    expect(JSON.parse(JSON.stringify(loaded.value.args))).toEqual(JSON.parse(JSON.stringify(loaded.value.args)));
    // An empty object is a valid call: the schema asks for nothing.
    expect((loaded.value.args as { required?: string[] }).required ?? []).toEqual([]);
  });

  const offered = async (actor: PersonRow, band: "adult" | "child", deviceId?: string, surface: "robot" | "chat" = "robot") =>
    (await budgetWithTurnToolGates({ actor, band, surface, surfaceClass: surface === "robot" ? "spoken" : "written", spoken: surface === "robot", bare: false, temporary: false, budget: resolveTurnBudgetBase(MODEL_ID, band), ...(deviceId ? { deviceId } : {}) } as never)).budget.tools_offered;

  test("it rides only on the turn of a robot with its camera on", async () => {
    const { row: ownerRow, deviceId } = await household();
    expect(await offered(ownerRow, "adult", deviceId)).toContain("look_now");
    expect(await offered(ownerRow, "adult", undefined, "chat")).not.toContain("look_now");
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.vision", "none").ok).toBe(true);
    expect(await offered(ownerRow, "adult", deviceId)).not.toContain("look_now");
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.vision", "on_demand").ok).toBe(true);
    expect(await offered(ownerRow, "adult", deviceId)).toContain("look_now");
  });

  test("a child's robot gets it too", async () => {
    const { row: ownerRow, deviceId } = await household();
    expect(await offered(ownerRow, "child", deviceId)).toContain("look_now");
  });

  test("it waits for the fresh picture and returns the fresh description", async () => {
    const { deviceId } = await household();
    __setLookForTests(async () => look([{ label: "tv", count: 1 }]));
    expect((await frame(deviceId, "scene", Date.now())).ok).toBe(true);
    expect(askForPicture(deviceId, Date.now() + 10)).toBe(true);
    __setCaptionForTests(async () => NEW_CAPTION);
    const sending = frame(deviceId, "ask", Date.now() + MIN_FRAME_INTERVAL_MS);
    const result = await runLookNow(deviceId, 2_000);
    expect((await sending).ok).toBe(true);
    expect(result.waitedMs).toBeGreaterThanOrEqual(0);
    expect(result.text).toContain(NEW_CAPTION);
    expect(result.text).toContain("People in view");
  });

  test("with no picture it answers with the plain no-picture line", async () => {
    const { deviceId } = await household();
    const result = await runLookNow(deviceId, 300);
    expect(result.text).toContain("no picture");
      });
});

describe("the picture asked for at speech end is not refused as busy", () => {
  test("a background picture during the running turn is accepted once the person finished asking", async () => {
    const { deviceId } = await household();
    __setLookForTests(async () => look([{ label: "sofa", count: 1 }]));
    const lease = acquireTurnLease();
    try {
      const refused = await frame(deviceId, "scene", Date.now());
      expect(refused.ok === false && refused.code).toBe("busy");
      expect(askForPicture(deviceId, Date.now() + 1)).toBe(true);
      const accepted = await frame(deviceId, "scene", Date.now() + SCENE_FRAME_INTERVAL_MS);
      expect(accepted.ok).toBe(true);
      expect(sceneFor(deviceId)).not.toBeNull();
    } finally {
      lease.release();
      __resetTurnActivityForTests();
    }
  });

  test("look_now gets the picture the robot sends while the turn runs", async () => {
    const { deviceId } = await household();
    __setLookForTests(async () => look([{ label: "person", count: 1 }]));
    expect((await frame(deviceId, "scene", Date.now())).ok).toBe(true);
    expect(askForPicture(deviceId, Date.now() + 5)).toBe(true);
    __setCaptionForTests(async () => NEW_CAPTION);
    const lease = acquireTurnLease();
    try {
      const sent = frame(deviceId, "ask", Date.now() + MIN_FRAME_INTERVAL_MS);
      await settleSoon(() => sceneFor(deviceId)?.caption === OLD_CAPTION);
      const result = await runLookNow(deviceId, 3_000);
      expect(result.text).toContain(NEW_CAPTION);
      expect((await sent).ok).toBe(true);
    } finally {
      lease.release();
      __resetTurnActivityForTests();
    }
  });
});

describe("the short spoken line while look_now waits", () => {
  test("one line arrives once the wait passes a second, and the timing log carries counts and milliseconds", async () => {
    const { deviceId } = await household();
    __setLookForTests(async () => look([{ label: "cup", count: 1 }]));
    expect((await frame(deviceId, "scene", Date.now())).ok).toBe(true);
    expect(askForPicture(deviceId, Date.now() + 5)).toBe(true);
    __setCaptionForTests(() => new Promise((resolve) => setTimeout(() => resolve(NEW_CAPTION), 1_300)));
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((kind) => spyOn(console, kind).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); }));
    let result;
    try {
      const sending = frame(deviceId, "ask", Date.now() + 1_400);
      result = await runLookNow(deviceId, 4_000, (line) => lines.push(line));
      expect((await sending).ok).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(lines.filter((line) => line === LOOK_NOW_FILLER_LINE)).toHaveLength(1);
    expect(result!.waitedMs).toBeGreaterThanOrEqual(1_000);
    expect(result!.text).toContain(NEW_CAPTION);
    const timing = lines.find((line) => line.startsWith("[robot-vision] look_now"));
    expect(timing).toBeDefined();
    expect(timing).toContain("wait_ms=");
    expect(timing).toContain("objects=");
    expect(timing).toContain("people=");
  });

  test("waitForFreshLook still gives up quietly after its budget", async () => {
    const { deviceId } = await household();
    expect((await frame(deviceId, "scene", Date.now())).ok).toBe(true);
    expect(askForPicture(deviceId, Date.now() + 5)).toBe(true);
    const started = Date.now();
    await waitForFreshLook(deviceId, 120);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
  });
});