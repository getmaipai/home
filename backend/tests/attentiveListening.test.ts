import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { createHostedRobot } from "@/lib/devices";
import { decideAttention, clearAttentionStates, type AttentionContext, type AttentionFrame, type AttentionSettings, type AttentionState } from "@/lib/attentiveListening";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { issueDeviceToken } from "@/lib/deviceTokens";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const NOW = 1_000_000;
const on: AttentionSettings = { enabled: true, who: "facing_me", cooldownMs: 20_000, followUpMs: 8_000 };
const fresh: AttentionState = { lastSpokeAt: null, lastPersonId: null };
const ctx = (over: Partial<AttentionContext> = {}): AttentionContext => ({ deviceId: "d", speaker: { id: "p1" } as never, quiet: false, media: false, inCall: false, mayAddress: true, minor: false, ...over });
const toward: AttentionFrame = { facing: "toward", distance_m: 1.5, face_count: 1, speaker_person_id: "p1" };
const decide = (frame: Partial<AttentionFrame>, settings: Partial<AttentionSettings> = {}, state: AttentionState = fresh, c: Partial<AttentionContext> = {}) =>
  decideAttention({ ...toward, ...frame }, { ...on, ...settings }, state, ctx(c), NOW);

describe("decideAttention", () => {
  test("off means the wake word path owns the robot", () => expect(decide({}, { enabled: false })).toEqual({ speak: false, reason: "off" }));
  test("answers someone facing it close by", () => expect(decide({})).toEqual({ speak: true, reason: "addressed" }));
  test("stays quiet when the person is looking elsewhere or far away", () => {
    expect(decide({ facing: "away" }).reason).toBe("not_addressed");
    expect(decide({ facing: "unknown" }).reason).toBe("not_addressed");
    expect(decide({ distance_m: 4 }).reason).toBe("not_addressed");
  });
  test("two people talking to each other do not trigger it, unless one faces it", () => {
    expect(decide({ facing: "away", side_talk: true, face_count: 2 }).reason).toBe("side_talk");
    expect(decide({ side_talk: true, face_count: 2 }).speak).toBe(true);
  });
  test("a TV or a call keeps it silent, from the hub's playback or the robot's own ear", () => {
    expect(decide({}, {}, fresh, { media: true }).reason).toBe("media");
    expect(decide({ media_audio: true }).reason).toBe("media");
    expect(decide({}, {}, fresh, { inCall: true }).reason).toBe("in_call");
  });
  test("quiet hours and its own voice always win", () => {
    expect(decide({}, {}, fresh, { quiet: true }).reason).toBe("quiet_hours");
    expect(decide({ robot_speaking: true }).reason).toBe("robot_speaking");
  });
  test("a person who switched off 'may address me' is never answered", () => expect(decide({}, {}, fresh, { mayAddress: false }).reason).toBe("not_allowed"));
  test("follow-up window: a reply right after it spoke counts, even without looking straight at it", () => {
    const spoke = { lastSpokeAt: NOW - 3_000, lastPersonId: "p1" };
    expect(decide({ facing: "unknown" }, {}, spoke)).toEqual({ speak: true, reason: "follow_up" });
    expect(decide({ facing: "away" }, {}, spoke).speak).toBe(false);
    expect(decide({ facing: "unknown", speaker_person_id: "p2" }, {}, spoke).speak).toBe(false);
  });
  test("cool-down after the window closes: even a good look is ignored until the pause ends", () => {
    expect(decide({}, {}, { lastSpokeAt: NOW - 12_000, lastPersonId: "p1" }).reason).toBe("cooling_down");
    expect(decide({}, {}, { lastSpokeAt: NOW - 21_000, lastPersonId: "p1" }).speak).toBe(true);
    expect(decide({}, { cooldownMs: 0 }, { lastSpokeAt: NOW - 12_000, lastPersonId: "p1" }).speak).toBe(true);
  });
  test("the looser room settings widen the test, but a child or an unknown voice always gets the strict one", () => {
    const side = { facing: "unknown" as const, distance_m: 0.7 };
    expect(decide(side, { who: "facing_or_close" }).speak).toBe(true);
    expect(decide(side, { who: "facing_or_close" }, fresh, { minor: true }).speak).toBe(false);
    expect(decide({ facing: "unknown" }, { who: "anyone_near" }).speak).toBe(true);
    expect(decide({ facing: "unknown" }, { who: "anyone_near" }, fresh, { minor: true }).speak).toBe(false);
    expect(decide({ facing: "unknown", face_count: 0 }, { who: "anyone_near" }).speak).toBe(false);
  });
});

const robotsDir = join(dataDir, "robots");
let owner: TestClient;
let robot: TestClient;
let deviceId = "";
let ownerRow: PersonRow;

describe("POST /api/devices/me/attention", () => {
  beforeEach(async () => {
    resetDb();
    clearAttentionStates();
    rmSync(robotsDir, { recursive: true, force: true });
    owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Owner", secret: "correcthorse" });
    ownerRow = db.select().from(people).where(eq(people.displayName, "Owner")).get() as PersonRow;
    const personId = ownerRow.id;
    setHouseholdSettingValue("home.robots.enabled", true);
    setHouseholdSettingValue("household.quiet_hours.from", "00:00");
    setHouseholdSettingValue("household.quiet_hours.to", "00:01");
    const device = createHostedRobot("Attentive robot", personId);
    deviceId = device.id;
    mkdirSync(join(robotsDir, deviceId), { recursive: true });
    writeFileSync(join(robotsDir, deviceId, "host.json"), JSON.stringify({ deviceId, label: device.name, personId, ports: { voice: 10001, avatar: 10002, vision: 10003 }, createdAt: new Date().toISOString() }));
    const { token } = issueDeviceToken(personId, "robot", "Attentive robot", ["no_vendor_login"], deviceId);
    robot = new TestClient();
    await robot.post("/api/auth/devices/redeem", { token });
  });
  afterEach(() => rmSync(robotsDir, { recursive: true, force: true }));

  const ask = (body: Record<string, unknown> = {}) => robot.post("/api/devices/me/attention", { facing: "toward", distance_m: 1.2, face_count: 1, ...body });

  test("is off until the robot's switch is on", async () => {
    expect(await (await ask()).json()).toEqual({ speak: false, reason: "off" });
  });

  test("answers a facing person, then holds the pause after the robot spoke", async () => {
    setValue(ownerRow, `device:${deviceId}`, "robot.attentive.enabled", true);
    setValue(ownerRow, `device:${deviceId}`, "robot.follow_up.seconds", 0);
    expect(await (await ask()).json()).toEqual({ speak: true, reason: "addressed" });
    await ask({ spoke: true });
    expect(await (await ask()).json()).toEqual({ speak: false, reason: "cooling_down" });
  });

  test("a person who came into range stays in range until well past it (plan P44)", async () => {
    setValue(ownerRow, `device:${deviceId}`, "robot.attentive.enabled", true);
    const at = async (distance_m: number) => ((await (await ask({ distance_m })).json()) as { speak: boolean }).speak;
    expect(await at(2.8)).toBe(false); // arriving from outside: the entering distance applies
    expect(await at(2.4)).toBe(true);
    expect(await at(2.8)).toBe(true); // a small step back does not drop them
    expect(await at(3.2)).toBe(false); // past the leaving distance
    expect(await at(2.8)).toBe(false); // and they must come back inside the entering distance
  });

  test("one glance toward it among frames looking away does not count as engaging (plan P18)", async () => {
    setValue(ownerRow, `device:${deviceId}`, "robot.attentive.enabled", true);
    await ask({ facing: "away" });
    await ask({ facing: "away" });
    expect(await (await ask()).json()).toEqual({ speak: false, reason: "not_addressed" });
    await ask();
    await ask();
    expect(await (await ask()).json()).toEqual({ speak: true, reason: "addressed" }); // they kept facing it
  });

  test("rejects a malformed frame", async () => {
    expect((await robot.post("/api/devices/me/attention", { facing: "sideways" })).status).toBe(400);
  });
});
