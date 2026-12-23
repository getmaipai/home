// MOOD-01: a robot's reported care mood is stored, survives frames that carry none, and reaches the real
// turn context (contextNode) for the robot's own turn and for Home chat, with the reason from the closed list.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { getDeviceState, getRobotMood, upsertDeviceState } from "@/lib/deviceStates";
import { getDeviceById } from "@/lib/devices";
import { __resetFamilyActivityForTests } from "@/lib/familyActivity";
import { __resetSettingsCacheForTests, getDeviceSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import type { PersonRow } from "@/types";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
});
// Later files in the same run expect an empty household with nobody active.
afterAll(() => {
  resetDb();
  __resetFamilyActivityForTests();
});

async function robot() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(row.id, "robot", "Cosmo");
  return { row, deviceId };
}
const frame = { activity: "idle", muted: false, tracking: false } as const;
const sad = { level: "sad", reason: "no_care_days", days_since_care: 8, sad_after_days: 7 } as const;
async function moodItem(row: PersonRow, surface: "robot" | "chat", deviceId: string | undefined, utterance: string) {
  const state = withTurnDefaults({ actor: row, surface, conversationId: "", deviceId } as never);
  const { output } = await contextNode(state, { utterance }, new AbortController().signal);
  return output.items.find((item) => item.id === "robot-mood")?.text ?? null;
}

describe("the care mood rule is a Home setting", () => {
  test("seven days by default, per robot, sent to the bot", async () => {
    const { deviceId } = await robot();
    expect(getDeviceSettingValue(deviceId, "robot.mood.sad_after_days")).toBe(7);
    expect(getDeviceSettingValue(deviceId, "robot.mood.care")).toBe(true);
    expect(getDeviceSettingValue(deviceId, "robot.mood.neglect_below_plain")).toBe(false);
    expect(getDeviceSettingValue(deviceId, "robot.mood.care_from_talk")).toBe(true);
    for (const key of ["robot.mood.care", "robot.mood.sad_after_days", "robot.mood.neglect_below_plain", "robot.mood.care_from_talk"]) {
      expect(getRegistryKey(key)).toMatchObject({ scope: "device", honoured_by: ["home", "bot"] });
    }
  });
});

describe("the reported mood", () => {
  test("is stored and kept when a later frame carries none", async () => {
    const { deviceId } = await robot();
    upsertDeviceState(deviceId, { ...frame, mood: sad });
    upsertDeviceState(deviceId, frame);
    expect(getDeviceState(deviceId)?.mood).toEqual(sad);
    upsertDeviceState(deviceId, { ...frame, mood: { level: "plain", reason: "cared_for", days_since_care: 0, sad_after_days: 7 } });
    expect(getDeviceState(deviceId)?.mood?.level).toBe("plain");
  });

  test("reaches the robot's own turn with the reason, in the second person", async () => {
    const { row, deviceId } = await robot();
    upsertDeviceState(deviceId, { ...frame, mood: sad });
    const text = await moodItem(row, "robot", deviceId, "why are you sad?");
    expect(text).toContain("Your own mood right now");
    expect(text).toContain("sad");
    expect(text).toContain("nobody has patted your head for 8 days");
    expect(text).toContain("no_care_days");
    expect(text).toContain("in your own words");
  });

  test("a conversation counts as care: the words say which care was last and that talking helps", async () => {
    const { row, deviceId } = await robot();
    upsertDeviceState(deviceId, { ...frame, mood: { level: "happy", reason: "cared_for", days_since_care: 0, sad_after_days: 7, last_care: "talk" } });
    expect(await moodItem(row, "robot", deviceId, "how are you?")).toContain("someone talked with you today");
    upsertDeviceState(deviceId, { ...frame, mood: { ...sad, last_care: "pet" } });
    const text = await moodItem(row, "robot", deviceId, "why are you sad?");
    expect(text).toContain("nobody has patted your head or talked with you for 8 days");
    expect(text).toContain("A pat on the head or a conversation cheers you up");
    // With the setting off, only pats are named.
    db.insert(settingsValues).values({ scope: `device:${deviceId}`, key: "robot.mood.care_from_talk", value: JSON.stringify(false), setBy: null, hlc: "20261223T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() }).run();
    __resetSettingsCacheForTests();
    const pats = await moodItem(row, "robot", deviceId, "why are you sad?");
    expect(pats).toContain("nobody has patted your head for 8 days");
    expect(pats).not.toContain("conversation");
  });

  test("reaches Home chat by the robot's name, with no device on the turn", async () => {
    const { row, deviceId } = await robot();
    upsertDeviceState(deviceId, { ...frame, mood: sad });
    const text = await moodItem(row, "chat", undefined, "why is Cosmo sad?");
    expect(text).toContain("Mood of the robot Cosmo");
    expect(text).toContain("nobody has patted its head for 8 days");
  });

  test("a robot that reports through its check-in stores its mood and gains the care_mood capability", async () => {
    const { row } = await robot();
    // A body with no vendor sign-in (a StackChan) redeems its token with nothing else stored.
    const { token, deviceId } = issueDeviceToken(row.id, "robot", "Marlow", ["no_vendor_login"]);
    const client = new TestClient();
    expect((await client.post("/api/auth/devices/redeem", { token })).status).toBeLessThan(300);
    const body = { last_seen: new Date().toISOString(), online: true, mood: sad };
    expect((await client.put("/api/devices/me/checkin", body)).status).toBe(204);
    expect(getRobotMood(deviceId)).toEqual(sad);
    expect(getDeviceById(deviceId)?.capabilities).toContain("care_mood");
    expect(await moodItem(row, "robot", deviceId, "why are you sad?")).toContain("no_care_days");
    // A mood outside the closed lists is ignored and the last good one is kept; the check-in itself still succeeds.
    expect((await client.put("/api/devices/me/checkin", { ...body, mood: { level: "furious" } })).status).toBe(204);
    expect(getRobotMood(deviceId)).toEqual(sad);
  });

  test("a robot that reports through its state frame also gains the care_mood capability", async () => {
    const { row } = await robot();
    const { token, deviceId } = issueDeviceToken(row.id, "robot", "Rover", ["no_vendor_login"]);
    const client = new TestClient();
    expect((await client.post("/api/auth/devices/redeem", { token })).status).toBeLessThan(300);
    expect((await client.put("/api/devices/me/state", frame)).status).toBe(204);
    expect(getDeviceById(deviceId)?.capabilities).not.toContain("care_mood");
    expect((await client.put("/api/devices/me/state", { ...frame, mood: sad })).status).toBe(204);
    expect(getRobotMood(deviceId)).toEqual(sad);
    expect(getDeviceById(deviceId)?.capabilities).toContain("care_mood");
  });

  test("adds nothing when no mood was reported, the rule is off, or the face is plain with no reason", async () => {
    const { row, deviceId } = await robot();
    upsertDeviceState(deviceId, frame);
    expect(await moodItem(row, "robot", deviceId, "how are you?")).toBeNull();
    upsertDeviceState(deviceId, { ...frame, mood: { level: "plain", reason: "rule_off" } });
    expect(await moodItem(row, "robot", deviceId, "how are you?")).toBeNull();
    upsertDeviceState(deviceId, { ...frame, mood: { level: "plain", reason: "unknown", sad_after_days: 7 } });
    expect(await moodItem(row, "chat", undefined, "how is Cosmo?")).toBeNull();
  });
});
