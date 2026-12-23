import { afterEach, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people, robotStatusHistory } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import {
  noteRobotCheckinStatus, noteRobotStateFrame, robotHistory, robotStatus, sweepRobotStatus, __restartRobotStatusForTests,
  ROBOT_HISTORY_KEEP_DAYS, ROBOT_HISTORY_ONLINE_MS, ROBOT_HISTORY_SAMPLE_MS,
} from "@/lib/robotStatusHistory";
import { resetDb } from "../../tests/reset-db";

const start = Date.parse("2026-12-22T12:00:00.000Z");
const battery = (volts: number, state: "battery" | "low" | "plugged" = "battery") => ({ state, volts, warn_volts: 6.8, urgent_volts: 6.5, battery_level: 0.4 });
const frame = (power = battery(7.4), activity: "idle" | "sleeping" | "speaking" = "idle") => ({ activity, power, app_version: "0.60.0" });
let robot = "";

beforeEach(() => {
  resetDb();
  const now = new Date(start).toISOString();
  db.insert(people).values({ id: "person-admin-history", displayName: "Admin", role: "admin", avatarSeed: "admin", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  robot = issueDeviceToken("person-admin-history", "robot", "Rivet", []).deviceId;
  __restartRobotStatusForTests(start);
});
afterEach(() => { __restartRobotStatusForTests(); resetDb(); });

test("the first report is an online row, and the same reading again writes nothing", () => {
  noteRobotStateFrame(robot, frame(), start);
  noteRobotStateFrame(robot, frame(battery(7.38)), start + 15_000);
  noteRobotStateFrame(robot, frame(battery(7.39), "speaking"), start + 30_000);
  expect(robotHistory(robot).map((row) => [row.kind, row.activity])).toEqual([["online", "awake"]]);
  // Speaking is never stored: it would say when someone talked to the robot.
  expect(robotStatus(robot, "Rivet", start + 30_000).activity).toBe("awake");
  expect(robotStatus(robot, "Rivet", start + 30_000)).toMatchObject({ online: true, last_seen: new Date(start + 30_000).toISOString(), reason_hint: null, agent_version: "0.60.0", power: { state: "battery", volts: 7.39, low: false } });
});

test("a change is a row, and a steady robot gets a sample every five minutes", () => {
  noteRobotStateFrame(robot, frame(), start);
  noteRobotStateFrame(robot, frame(battery(6.7, "low")), start + 60_000);
  noteRobotStateFrame(robot, frame(battery(6.7, "low"), "sleeping"), start + 90_000);
  noteRobotStateFrame(robot, frame(battery(6.7, "low"), "sleeping"), start + 90_000 + ROBOT_HISTORY_SAMPLE_MS);
  const rows = robotHistory(robot);
  expect(rows.map((row) => row.kind)).toEqual(["online", "change", "change", "sample"]);
  expect(rows[1]!.power).toMatchObject({ state: "low", low: true, volts: 6.7 });
  expect(robotHistory(robot, { since: new Date(start + 80_000).toISOString() })).toHaveLength(2);
});

test("the latest state survives a restart", () => {
  noteRobotStateFrame(robot, frame(battery(6.6, "low")), start);
  noteRobotStateFrame(robot, frame(battery(6.6, "low")), start + 61_000);
  __restartRobotStatusForTests(start + 3_600_000);
  const status = robotStatus(robot, "Rivet", start + 3_600_000);
  expect(status).toMatchObject({ online: false, last_seen: new Date(start + 61_000).toISOString(), power: { state: "low", volts: 6.6, low: true }, agent_version: "0.60.0" });
  expect(status.reason_hint).toContain("last reading was low battery (6.6 volts, 40%)");
});

test("a robot that goes quiet gets one offline row, and coming back is an online row", () => {
  noteRobotStateFrame(robot, frame(), start);
  sweepRobotStatus(start + ROBOT_HISTORY_ONLINE_MS - 1);
  expect(robotHistory(robot)).toHaveLength(1);
  sweepRobotStatus(start + ROBOT_HISTORY_ONLINE_MS);
  sweepRobotStatus(start + ROBOT_HISTORY_ONLINE_MS * 2);
  expect(robotHistory(robot).map((row) => row.kind)).toEqual(["online", "offline"]);
  const status = robotStatus(robot, "Rivet", start + ROBOT_HISTORY_ONLINE_MS * 3);
  expect(status).toMatchObject({ online: false, last_seen: new Date(start).toISOString(), offline_since: new Date(start + ROBOT_HISTORY_ONLINE_MS).toISOString() });
  expect(status.reason_hint).toContain("on battery (7.4 volts, 40%) and not low");
  noteRobotStateFrame(robot, frame(), start + 3_600_000);
  expect(robotHistory(robot).map((row) => row.kind)).toEqual(["online", "offline", "online"]);
});

test("time the hub was down is not counted as the robot's outage", () => {
  noteRobotStateFrame(robot, frame(), start);
  __restartRobotStatusForTests(start + 3_600_000);
  sweepRobotStatus(start + 3_600_000 + 60_000);
  expect(robotHistory(robot)).toHaveLength(1);
  sweepRobotStatus(start + 3_600_000 + ROBOT_HISTORY_ONLINE_MS);
  expect(robotHistory(robot).map((row) => row.kind)).toEqual(["online", "offline"]);
});

test("a body check-in alone fills battery and versions, and says when the unit is not connected", () => {
  const checkin = { online: true, battery_level: 8, charging: false, activity: "awake" as const, bot_version: "0.2.110", firmware_version: "1.4.0" };
  noteRobotCheckinStatus(robot, checkin, start);
  expect(robotStatus(robot, "Rivet", start)).toMatchObject({ online: true, power: { state: "low", low: true, battery_level: 0.08 }, agent_version: "0.2.110", firmware_version: "1.4.0" });
  noteRobotCheckinStatus(robot, { ...checkin, online: false }, start + 30_000);
  const status = robotStatus(robot, "Rivet", start + 30_000);
  expect(status.online).toBe(false);
  expect(status.reason_hint).toContain("says the robot itself is not connected");
  expect(robotHistory(robot).map((row) => row.kind)).toEqual(["online", "offline"]);
});

test("a state frame beside a check-in does not flip the row back and forth", () => {
  const checkin = { online: true, battery_level: 40, charging: false, activity: "awake" as const, bot_version: "0.2.110", firmware_version: "1.4.0" };
  for (let i = 0; i < 6; i++) {
    noteRobotCheckinStatus(robot, checkin, start + i * 30_000);
    noteRobotStateFrame(robot, { activity: "idle", power: battery(7.4), app_version: "0.2.110" }, start + i * 30_000 + 5_000);
  }
  expect(robotHistory(robot).length).toBeLessThanOrEqual(2);
});

test("rows older than 30 days are dropped", () => {
  const old = start - (ROBOT_HISTORY_KEEP_DAYS + 1) * 86_400_000;
  noteRobotStateFrame(robot, frame(), old);
  expect(db.select().from(robotStatusHistory).all()).toHaveLength(1);
  __restartRobotStatusForTests(start);
  noteRobotStateFrame(robot, frame(battery(6.7, "low")), start);
  expect(robotHistory(robot).map((row) => row.at)).toEqual([new Date(start).toISOString()]);
});

test("a robot that never reported says so", () => {
  expect(robotStatus(robot, "Rivet", start)).toMatchObject({ online: false, last_seen: null, reason_hint: "This robot has not reported to Home yet. Start it and pair it, then look again." });
});
