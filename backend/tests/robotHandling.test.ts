import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { dataDir } from "@/lib/paths";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { startStackFixture } from "./stackFixture";
import type { StackFixture } from "./stackFixture";

// Lines a robot says while it is handled (carried, held, tipped, put down): written fresh by Home, recorded in a
// rotating pool the robot keeps, and made live when that is fast enough.
const lib = () => import("@/lib/robotHandling");

let fixture: StackFixture;
beforeEach(async () => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  fixture = startStackFixture({
    "POST /v1/audio/speech": async (req) => {
      const text = String((await req.formData()).get("text"));
      return new Response(new TextEncoder().encode(`wav\n${text}`), {
        headers: { "content-type": "audio/wav", "x-maipai-engine": "pocket-tts", "x-maipai-model": "pocket-tts", "x-maipai-revision": "test" },
      });
    },
  });
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  __setStackClientForTests(fixture.client);
  (await lib()).__resetHandlingForTests();
});
afterEach(() => {
  fixture.stop();
  __resetStackEngineForTests();
  for (const device of db.select({ id: devices.id }).from(devices).all()) rmSync(`${dataDir}/robot-clips/${device.id}`, { recursive: true, force: true });
});

async function robot() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const personId = db.select({ id: people.id }).from(people).where(eq(people.displayName, "Sage")).get()!.id;
  const { token, deviceId } = issueDeviceToken(personId, "robot", "Reachy");
  storeRobotCredential(deviceId, "test-host", "pollen", "test-password");
  const client = new TestClient();
  await client.post("/api/auth/devices/redeem", { token });
  return { client, deviceId };
}

const says = (text: string) => async () => ({ ok: true as const, value: { text, model: "m", finish_reason: "stop" } }) as never;
const silent = async () => ({ ok: false as const, status: 503, code: "unavailable", error: "down" }) as never;

describe("the handling line pool", () => {
  test("has at least eight different lines for every event, all passing the child floor, even with no model", async () => {
    const { deviceId } = await robot();
    const { poolClips, HANDLING_EVENTS } = await lib();
    const { clipTextPassesFloor } = await import("@/lib/robotClips");
    expect([...HANDLING_EVENTS]).toEqual(["carry", "held", "tipped", "down"]);
    const clips = poolClips(deviceId);
    for (const event of HANDLING_EVENTS) {
      const texts = clips.filter((clip) => clip.id.startsWith(`move-${event}-`)).map((clip) => clip.text);
      expect(texts.length).toBeGreaterThanOrEqual(8);
      expect(new Set(texts).size).toBe(texts.length);
      for (const text of texts) expect(clipTextPassesFloor(text)).toBe(true);
    }
  });

  test("a refresh takes new lines from the model, drops the unsafe ones, and waits a day before the next", async () => {
    const { deviceId } = await robot();
    const { refreshHandlingPool, poolClips } = await lib();
    const answer = "Whoa, we are flying now.\nhttp://example.com is great.\nThis is a lovely ride, friend.";
    expect(await refreshHandlingPool(deviceId, { complete: says(answer), now: 1_000 })).toBe(true);
    const texts = poolClips(deviceId).map((clip) => clip.text);
    expect(texts).toContain("Whoa, we are flying now.");
    expect(texts).toContain("This is a lovely ride, friend.");
    expect(texts.some((text) => text.includes("example.com"))).toBe(false);
    expect(await refreshHandlingPool(deviceId, { complete: says("Another brand new line."), now: 1_000 + 60_000 })).toBe(false);
    expect(await refreshHandlingPool(deviceId, { complete: says("Another brand new line."), now: 1_000 + 25 * 3_600_000 })).toBe(true);
  });

  test("a failed model call keeps the lines and tries again later", async () => {
    const { deviceId } = await robot();
    const { refreshHandlingPool, poolClips } = await lib();
    expect(await refreshHandlingPool(deviceId, { complete: silent, now: 1_000 })).toBe(false);
    expect(poolClips(deviceId).length).toBeGreaterThanOrEqual(32);
    expect(await refreshHandlingPool(deviceId, { complete: says("Fresh line after all."), now: 2_000 })).toBe(true);
  });
});

describe("a live handling line", () => {
  test("is returned as audio when the model and voice are quick enough", async () => {
    const { deviceId } = await robot();
    const { liveHandlingLine } = await lib();
    const line = await liveHandlingLine(deviceId, "held", { complete: says("Still up here, I see."), now: 1_000 });
    expect(line?.text).toBe("Still up here, I see.");
    expect(new TextDecoder().decode(line!.bytes)).toContain("Still up here");
  });

  test("gives up within the budget when the model is slow", async () => {
    const { deviceId } = await robot();
    const { liveHandlingLine } = await lib();
    const slow = () => new Promise<never>(() => {});
    const started = Date.now();
    expect(await liveHandlingLine(deviceId, "held", { complete: slow as never, budgetMs: 100 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(600);
  });

  test("never says an unsafe line, never repeats, and is rate limited", async () => {
    const { deviceId } = await robot();
    const { liveHandlingLine } = await lib();
    expect(await liveHandlingLine(deviceId, "down", { complete: says("See www.example.com now."), now: 1_000 })).toBeNull();
    expect(await liveHandlingLine(deviceId, "down", { complete: says("Solid ground at last."), now: 20_000 })).not.toBeNull();
    expect(await liveHandlingLine(deviceId, "tipped", { complete: says("Easy does it there."), now: 21_000 })).toBeNull();
    expect(await liveHandlingLine(deviceId, "down", { complete: says("Solid ground at last."), now: 60_000 })).toBeNull();
  });
});

describe("the robot's view", () => {
  test("the recorded bundle of a Reachy Mini carries the pool, and the live route answers audio or nothing", async () => {
    const { client, deviceId } = await robot();
    await client.put("/api/devices/me/checkin", { online: true, last_seen: new Date().toISOString(), board: "reachy-mini" });
    const { renderClipBundle, readRobotClipBundle } = await import("@/lib/robotClips");
    await renderClipBundle(deviceId);
    const ids = (await readRobotClipBundle(deviceId))!.clips.map((clip) => clip.id);
    for (const event of ["carry", "held", "tipped", "down"]) expect(ids.filter((id) => id.startsWith(`move-${event}-`)).length).toBeGreaterThanOrEqual(8);
    expect((await client.post("/api/devices/me/handling", { event: "dancing" })).status).toBe(400);
    expect([200, 204]).toContain((await client.post("/api/devices/me/handling", { event: "held" })).status);
  });
});

// Found on a robot (2026-12-21): a carried robot asked "is it bumpy where you are?" with its microphone closed, so the answer got nothing back.
test("a line that asks a question is never stored or made live", async () => {
  const ask = async () => ({ ok: true as const, value: { text: "Is it bumpy where you are?\nWhat a bumpy ride." } });
  const { __resetHandlingForTests, refreshHandlingPool, poolClips, liveHandlingLine } = await lib();
  __resetHandlingForTests();
  await refreshHandlingPool("question-robot", { complete: ask as never, now: 1 });
  const texts = poolClips("question-robot").map((clip) => clip.text);
  expect(texts.some((text) => text.includes("?"))).toBe(false);
  expect(texts).toContain("What a bumpy ride.");
  const onlyAsks = async () => ({ ok: true as const, value: { text: "Where are we going?" } });
  expect(await liveHandlingLine("question-robot", "held", { complete: onlyAsks as never, now: 100_000 })).toBeNull();
});

// Owner report (2026-12-25): wherever the robot was put down it said it could see everyone's feet. The prompt told the model it was "on
// the floor" every time and the hand-written lines said so too. A robot does not know what it stands on when it is put down.
describe("a line for being set down claims nothing about where the robot stands", () => {
  const CLAIMS = /floor|ground|feet|table|shelf|see the|can see/i;

  test("the hand-written lines never name a surface or a view", async () => {
    const { deviceId } = await robot();
    const { poolClips } = await lib();
    const lines = poolClips(deviceId).filter((clip) => clip.id.startsWith("move-down-") || clip.id.startsWith("move-carry-")).map((clip) => clip.text);
    expect(lines.length).toBe(20);
    expect(lines.filter((text) => CLAIMS.test(text))).toEqual([]);
  });

  test("the model is told the robot does not know its surface, and never that it is on the floor", async () => {
    const { deviceId } = await robot();
    const { liveHandlingLine, refreshHandlingPool } = await lib();
    const asked: string[] = [];
    const record = async (_role: string, messages: Array<{ role: string; content: string }>) => { asked.push(messages.map((m) => m.content).join("\n")); return { ok: true as const, value: { text: "Thank you for the ride.", model: "m", finish_reason: "stop" } }; };
    await liveHandlingLine(deviceId, "down", { complete: record as never, now: 1_000 });
    await refreshHandlingPool(deviceId, { complete: record as never, now: 5_000 });
    const down = asked.filter((prompt) => prompt.includes("set down"));
    expect(down.length).toBe(2);
    for (const prompt of down) {
      expect(prompt).not.toContain("on the floor");
      expect(prompt).toContain("It does not know what kind of surface it is on");
    }
  });

  test("being handled forgets where the robot stood", async () => {
    const { deviceId } = await robot();
    const { liveHandlingLine } = await lib();
    const placement = await import("@/lib/robotPlacement");
    placement.notePlacement(deviceId, "low", 0.8);
    expect(placement.placementFact(deviceId)).toContain("something low");
    await liveHandlingLine(deviceId, "carry", { complete: says("Up we go."), now: 1_000 });
    expect(placement.placementFact(deviceId)).toBeNull();
    expect(placement.placementSceneLine(deviceId)).toBeNull();
  });
});
