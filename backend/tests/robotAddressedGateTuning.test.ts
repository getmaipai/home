// Talk timing step 4 on the gate: every decision is logged, the next line labels it, and the labels move the follow-up window
// only when the per-robot setting is on. Off, the window is exactly the attentive-listening one.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { robotAddressedDecisions, settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { tunedOffsetMs } from "@/lib/robotAddressedLog";
import { __resetSettingsCacheForTests, getDeviceSettingValue } from "@/lib/settings";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { ROBOT_ADDRESSED_KEY, ROBOT_SELF_TUNE_KEY } from "@/settings/robotAddressedKeys";

const DEVICE = "tuning-test-robot";
const scope = `device:${DEVICE}`;
function setDevice(key: string, value: unknown): void {
  const text = JSON.stringify(value);
  db.insert(settingsValues).values({ scope, key, value: text, setBy: null, hlc: "20261215T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: text } }).run();
  __resetSettingsCacheForTests();
}
const rows = () => db.select().from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).orderBy(desc(robotAddressedDecisions.at)).all();

let now = 5_000_000;
const gate = () => makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], now: () => now, log: () => {}, personId: "p" });

beforeEach(() => {
  now = 5_000_000; clearAttentionStates();
  db.delete(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).run();
  db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run();
  __resetSettingsCacheForTests();
});
afterEach(() => { clearAttentionStates(); db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run(); __resetSettingsCacheForTests(); });

async function replyAndFollowUpWrong(g: ReturnType<typeof gate>): Promise<void> {
  await g.decide({ text: "Reachy, what time is it?", directionRad: 0.5 });
  g.robotReplying(); now += 1000; g.robotReplied("It is noon.");
  now += 2000;
  const follow = await g.decide({ text: "and what about Paris", directionRad: 0.5 });
  expect(follow?.reason).toBe("follow_up");
  now += 2000;
  await g.decide({ text: "no, not you" });
  now += 60_000;
}

describe("the gate's decision log and self tuning", () => {
  test("the setting is per robot and off by default", () => {
    const key = getRegistryKey(ROBOT_SELF_TUNE_KEY);
    expect(key?.scope).toBe("device");
    expect(key?.default).toBe(false);
  });

  test("gate off: nothing is logged", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, false);
    await gate().decide({ text: "Reachy, hi" });
    expect(rows()).toEqual([]);
  });

  test("gate on: each decision is one row of codes, no words", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    await gate().decide({ text: "Reachy, what time is it in Lisbon?" });
    const [row] = rows();
    expect(row).toMatchObject({ step: "answer", reason: "name_address", judged: false });
    expect(JSON.stringify(row)).not.toContain("Lisbon");
  });

  test("the next line labels the decision before it", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    await g.decide({ text: "Reachy, what time is it?", directionRad: 0.5 });
    now += 2000;
    await g.decide({ text: "never mind" });
    expect(rows().find((r) => r.reason === "name_address")?.label).toBe("false_reply");
  });

  test("tuning off: wrong follow-ups leave the window at the default", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    for (let i = 0; i < 4; i += 1) await replyAndFollowUpWrong(g);
    expect(tunedOffsetMs(DEVICE)).toBe(-600);
    expect(new Set(rows().map((r) => r.followUpMs))).toEqual(new Set([8000]));
  });

  test("tuning on: the window shortens a little after wrong follow-ups", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    setDevice(ROBOT_SELF_TUNE_KEY, true);
    expect(getDeviceSettingValue(DEVICE, ROBOT_SELF_TUNE_KEY)).toBe(true);
    const g = gate();
    for (let i = 0; i < 4; i += 1) await replyAndFollowUpWrong(g);
    const windows = rows().map((r) => r.followUpMs);
    expect(Math.min(...windows)).toBeLessThan(8000);
    expect(Math.min(...windows)).toBeGreaterThanOrEqual(7000);
  });
});
