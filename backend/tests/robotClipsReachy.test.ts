import { robotBody } from "@maipai/spec/records/robot.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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

// A Reachy Mini keeps recorded lines for the moments Home is not in the loop (picked up, fallen, brain lost). Home records that whole
// set in the robot's current voice, so the robot never speaks in a second, canned voice.
const clips = () => import("@/lib/robotClips");
const readBundle = async (deviceId: string) => (await clips()).readRobotClipBundle(deviceId);

let fixture: StackFixture;
let received: Array<{ text: string; voice: string | null }> = [];
let stackDown = false;

beforeEach(async () => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  received = [];
  stackDown = false;
  fixture = startStackFixture({
    "POST /v1/audio/speech": async (req) => {
      const form = await req.formData();
      const text = String(form.get("text"));
      const voice = form.get("voice_url") as string | null;
      received.push({ text, voice });
      if (stackDown) return new Response("down", { status: 503 });
      return new Response(new TextEncoder().encode(`${voice ?? "default"}\n${text}`), {
        headers: { "content-type": "audio/wav", "x-maipai-engine": "pocket-tts", "x-maipai-model": "pocket-tts", "x-maipai-revision": "test" },
      });
    },
  });
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  __setStackClientForTests(fixture.client);
  (await clips()).__resetBoardClipChecksForTests();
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
  return { owner, client, deviceId };
}

const checkIn = (client: TestClient, board?: string) =>
  client.put("/api/devices/me/checkin", { online: true, last_seen: new Date().toISOString(), ...(board ? { board } : {}) });

async function waitFor<T>(read: () => Promise<T | null | undefined | false>, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the robot clip bundle");
}

const reachyClips = async () => (await clips()).keptClips(robotBody("reachy-mini")!);

const hasReachySet = async (deviceId: string) => {
  const REACHY_CLIPS = await reachyClips();
  const bundle = await readBundle(deviceId);
  return bundle && REACHY_CLIPS.every((clip) => bundle.clips.some((entry) => entry.id === clip.id)) ? bundle : null;
};

describe("the Reachy Mini clip set", () => {
  test("the set holds every line the robot keeps on board, by the robot's id with dashes", async () => {
    const { clipTextPassesFloor } = await clips();
    const REACHY_CLIPS = await reachyClips();
    expect(REACHY_CLIPS.map((clip) => clip.id).sort()).toEqual([
      "again", "battery-low", "brain-back", "brain-back-2", "brain-back-3", "brain-lost", "brain-lost-2", "brain-lost-3",
      "brain-retry", "brain-retry-2", "brain-retry-3", "char-0", "char-1", "char-2", "char-3", "char-4", "char-5", "char-6", "char-7", "char-8", "char-9", "cmd-louder", "cmd-quieter", "cmd-stopped", "cmd-time-prefix", "cmd-timer-done", "cmd-timer-set", "error-generic", "goodbye", "hello", "line-cant-see-1",
      "line-carry-1", "line-carry-2", "line-carry-3", "line-help-1", "line-help-2", "line-help-3", "sleep-going", "wait",
    ]);
    for (const clip of REACHY_CLIPS) expect(clipTextPassesFloor(clip.text)).toBe(true);
  });

  test("a check-in from a Reachy Mini records the set in the robot's voice, and the robot can fetch a line", async () => {
    const { client, deviceId } = await robot();
    expect((await checkIn(client, "reachy-mini")).status).toBe(204);
    const bundle = await waitFor(() => hasReachySet(deviceId));
    const carry = bundle.clips.find((clip) => clip.id === "line-carry-1")!;
    expect(carry.text).toBe("Oh, hello up there.");
    const response = await client.get("/api/devices/me/assets/clip:line-carry-1");
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(carry.sha256);
    expect((await client.get("/api/devices/me/assets/clip-bundle")).status).toBe(200);
  });

  test("a robot of another kind does not get the Reachy lines", async () => {
    const { client, deviceId } = await robot();
    await checkIn(client);
    await (await clips()).renderClipBundle(deviceId);
    expect((await readBundle(deviceId))?.clips.some((clip) => clip.id === "line-carry-1")).toBe(false);
  });

  test("a later check-in does not record the set again", async () => {
    const { client, deviceId } = await robot();
    await checkIn(client, "reachy-mini");
    await waitFor(() => hasReachySet(deviceId));
    const before = received.length;
    await checkIn(client, "reachy-mini");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(received.length).toBe(before);
  });

  test("a voice change records the Reachy lines again in the new voice, even when Home has not heard from the robot since it started", async () => {
    const { owner, client, deviceId } = await robot();
    await checkIn(client, "reachy-mini");
    await waitFor(() => hasReachySet(deviceId));
    const { __forgetRobotCheckinsForTests } = await import("@/lib/robotCheckin");
    __forgetRobotCheckinsForTests();
    fixture.client.voices = async () => [{ id: "pocket-tts-voice-alba", name: "Alba", description: "", language: "en", country: "", gender: "unknown", source: "preset", engine: "pocket", onDisk: true, licence: null, revision: "test" }] as never;
    received = [];
    expect((await owner.put("/api/settings", { scope: `device:${deviceId}`, key: "robot.voice.id", value: "pocket-tts-voice-alba" })).status).toBe(200);
    const bundle = await waitFor(async () => {
      const now = await hasReachySet(deviceId);
      return now && now.clips.every((clip) => clip.voice_id === "pocket-tts-voice-alba") ? now : null;
    });
    expect(bundle.clips.find((clip) => clip.id === "line-help-1")?.voice_id).toBe("pocket-tts-voice-alba");
    expect(received.some((call) => call.text === "Oh, hello up there." && call.voice === "pocket-tts-voice-alba")).toBe(true);
  });

  test("with the voice engine down, check-ins try once and then wait, not once a minute", async () => {
    const { client, deviceId } = await robot();
    stackDown = true;
    await checkIn(client, "reachy-mini");
    await waitFor(async () => received.length > 0 && !(await clips()).clipRenderRunning(deviceId));
    const before = received.length;
    await checkIn(client, "reachy-mini");
    await checkIn(client, "reachy-mini");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(received.length).toBe(before);
    expect(await hasReachySet(deviceId)).toBeNull();
  });
});

describe("a Reachy's name", () => {
  const heard = async (deviceId: string) => {
    const { makeDuplexDeps } = await import("@/lib/duplexDeps");
    const { isSleepRequest } = await import("@/lib/duplexSession");
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const names = makeDuplexDeps(actor, undefined, deviceId).sleepNames!();
    return { names, sleeps: isSleepRequest("Reachy, go to sleep.", names) };
  };

  test("(plan C5) an already paired Reachy stored under another name still answers to Reachy, before and after a restart", async () => {
    const { client, deviceId } = await robot();
    db.update(devices).set({ name: "Kitchen robot" }).where(eq(devices.id, deviceId)).run();
    await checkIn(client, "reachy-mini");
    await waitFor(() => hasReachySet(deviceId));
    expect(await heard(deviceId)).toMatchObject({ sleeps: true });
    (await import("@/lib/robotCheckin")).__forgetRobotCheckinsForTests(); // Home restarted and the robot has not checked in yet.
    const after = await heard(deviceId);
    expect(after.names).toContain("Reachy");
    expect(after.names).toContain("Kitchen robot");
    expect(after.sleeps).toBe(true);
  });

  test("(plan C5) another body is never given the Reachy name", async () => {
    const { client, deviceId } = await robot();
    db.update(devices).set({ name: "Chan" }).where(eq(devices.id, deviceId)).run();
    await checkIn(client, "other-body");
    expect((await heard(deviceId)).names).not.toContain("Reachy");
  });
});
