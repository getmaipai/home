import { afterEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { deviceCommands, people, settingsValues } from "@/db/schema";
import { publishSettingsChanged, resendRobotSettings } from "@/lib/deviceCommands";
import { createHostedRobot } from "@/lib/devices";
import { robotHearsTone, ROBOT_ON_BY_DEFAULT } from "@/lib/robotDefaults";
import { __resetSettingsCacheForTests, getDeviceSettingValue } from "@/lib/settings";

function person(role: "adult" | "child" | "teen" | "guest"): string {
  const id = `p-${role}-${Math.random().toString(36).slice(2)}`;
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role, avatarSeed: "a", source: "local", localOnly: false, createdAt: at, updatedAt: at, hlc: "1:0:abcdefgh", enabled: true } as typeof people.$inferInsert).run();
  return id;
}

function store(deviceId: string, key: string, value: unknown): void {
  db.insert(settingsValues).values({ scope: `device:${deviceId}`, key, value: JSON.stringify(value), setBy: null, hlc: "20261221T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() }).run();
  __resetSettingsCacheForTests();
}
const robot = (role: "adult" | "child" | "teen" | "guest") => createHostedRobot(`r-${role}-${Math.random()}`, person(role)).id;
const keys = Object.keys(ROBOT_ON_BY_DEFAULT);
const read = (id: string) => keys.map((key) => getDeviceSettingValue(id, key));
// Appearance guesses (robot.perception.attributes) are off for everyone by default (HUM-54), so they are not in this list.
const off = [false, false, false, false, false, "none"];

afterEach(() => { db.delete(settingsValues).where(and(eq(settingsValues.source, "user"))).run(); __resetSettingsCacheForTests(); });

describe("robot abilities are on by default (D1)", () => {
  test("an adult's robot has every one on", () => {
    expect(read(robot("adult"))).toEqual(keys.map((key) => ROBOT_ON_BY_DEFAULT[key]));
  });
  test.each(["child", "teen", "guest"] as const)("a %s's robot keeps the camera and microphone ones off", (role) => {
    expect(read(robot(role))).toEqual(off);
  });
  test("child controls set on an adult's robot keep them off", () => {
    const id = robot("adult");
    store(id, "robot.controls", "child");
    expect(read(id)).toEqual(off);
  });
  test("how words sounded follows the same line, and the household switch wins", () => {
    const adults = robot("adult");
    expect(robotHearsTone(adults)).toBe(true);
    expect(robotHearsTone(robot("child"))).toBe(false);
    db.insert(settingsValues).values({ scope: "household", key: "voice.tone_hints", value: "false", setBy: null, hlc: "20261221T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() }).run();
    expect(robotHearsTone(adults)).toBe(false);
  });
  test("a stored off choice stays off", () => {
    const id = robot("adult");
    store(id, "robot.follow_gaze", false);
    store(id, "device.ambient", "none");
    expect(getDeviceSettingValue(id, "robot.follow_gaze")).toBe(false);
    expect(getDeviceSettingValue(id, "device.ambient")).toBe("none");
  });
  test("a reset tells an adult's robot the effective value, and a role change sends the abilities off", () => {
    const personId = person("adult");
    const id = createHostedRobot(`r-push-${Math.random()}`, personId).id;
    const sent = () => db.select().from(deviceCommands).where(eq(deviceCommands.deviceId, id)).all().map((c) => JSON.parse(c.payload).values);
    publishSettingsChanged(`device:${id}`, "robot.follow_gaze", false);
    expect(sent().at(-1)).toEqual({ "robot.follow_gaze": true });
    db.update(people).set({ role: "guest" }).where(eq(people.id, personId)).run();
    resendRobotSettings(personId);
    expect(sent().at(-1)["robot.follow_gaze"]).toBe(false);
  });
});
