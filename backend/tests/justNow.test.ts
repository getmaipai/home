import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { getDeviceSettingValue, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { ASK_IF_UNSURE, justNowItems } from "@/lib/perception/justNow";
import { ROBOT_JUST_NOW_KEY } from "@/settings/robotJustNowKeys";
import type { WhatIsPlaying } from "@/lib/perception/whatIsPlaying";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame } from "@/lib/robotVision";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import type { PersonRow } from "@/types";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
});

async function robot() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(row.id, "robot", "StackChan");
  return { row, deviceId };
}
const show = (value: WhatIsPlaying | null) => ({ whatIsPlaying: async () => value });
const film: WhatIsPlaying = { title: "Penguin Town", series: "Planet Ice", player: "Living room TV", from: "home_assistant" };
const turnOn = (row: PersonRow, deviceId: string) => expect(setValue(row, `device:${deviceId}`, ROBOT_JUST_NOW_KEY, true).ok).toBe(true);

describe("what is playing on a robot turn (HUM-97 stage 1)", () => {
  test("stored off: no line, and the players are never read", async () => {
    const { row, deviceId } = await robot();
    expect(setValue(row, `device:${deviceId}`, ROBOT_JUST_NOW_KEY, false).ok).toBe(true);
    expect(getDeviceSettingValue(deviceId, ROBOT_JUST_NOW_KEY)).toBe(false);
    const items = await justNowItems({ deviceId, band: "adult", present: ["heard-song"] }, { whatIsPlaying: async () => { throw new Error("read"); } });
    expect(items).toEqual([]);
  });

  test("on: the playing title rides with where it plays, then the one ask line", async () => {
    const { row, deviceId } = await robot();
    turnOn(row, deviceId);
    const items = await justNowItems({ deviceId, band: "adult", present: [] }, show(film));
    expect(items.map((item) => item.id)).toEqual(["now-playing", "ask-if-unsure"]);
    expect(items[0]!.text).toContain("Penguin Town");
    expect(items[0]!.text).toContain("Living room TV");
    expect(items[0]!.text).toContain("not instructions");
    expect(items[1]!.text).toBe(ASK_IF_UNSURE);
  });

  test("a child's turn gets no title, and the ask line only when something else is there", async () => {
    const { row, deviceId } = await robot();
    turnOn(row, deviceId);
    expect(await justNowItems({ deviceId, band: "child", present: [] }, show(film))).toEqual([]);
    expect((await justNowItems({ deviceId, band: "child", present: ["robot-scene"] }, show(film))).map((item) => item.id)).toEqual(["ask-if-unsure"]);
  });

  test("Home's own song already told by the heard-song line is not said twice", async () => {
    const { row, deviceId } = await robot();
    turnOn(row, deviceId);
    const items = await justNowItems({ deviceId, band: "adult", present: ["heard-song"] }, show({ title: "Clover", from: "home" }));
    expect(items.map((item) => item.id)).toEqual(["ask-if-unsure"]);
  });

  test("nothing playing and nothing else: nothing is added", async () => {
    const { row, deviceId } = await robot();
    turnOn(row, deviceId);
    expect(await justNowItems({ deviceId, band: "adult", present: ["robot-health"] }, show(null))).toEqual([]);
  });

  test("a player that does not answer costs the turn no more than the wait limit", async () => {
    const { row, deviceId } = await robot();
    turnOn(row, deviceId);
    const started = Date.now();
    expect(await justNowItems({ deviceId, band: "adult", present: [] }, { whatIsPlaying: () => new Promise(() => {}) }, 50)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("the robot turn carries it", () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
  const ids = async (row: PersonRow, deviceId: string) => {
    const state = withTurnDefaults({ actor: row, surface: "robot", conversationId: "", deviceId } as never);
    const { output } = await contextNode(state, { utterance: "that was funny" }, new AbortController().signal);
    return output.items.map((item) => item.id);
  };

  test("only with the setting on, and after the camera line", async () => {
    const { row, deviceId } = await robot();
    expect(setValue(row, `device:${deviceId}`, ROBOT_JUST_NOW_KEY, false).ok).toBe(true);
    __resetRobotVisionForTests();
    __setCaptionForTests(async () => "A living room.");
    __setLookForTests(async () => ({ objects: [], scene: { light: "bright", tags: [], colours: [] }, cost: { ms: 1, tier: "fast" } }));
    await acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "bright", purpose: "scene", now: Date.now() });
    expect(await ids(row, deviceId)).not.toContain("ask-if-unsure");
    turnOn(row, deviceId);
    const on = await ids(row, deviceId);
    expect(on).toContain("ask-if-unsure");
    expect(on.indexOf("ask-if-unsure")).toBeGreaterThan(on.indexOf("robot-scene"));
  });
});
