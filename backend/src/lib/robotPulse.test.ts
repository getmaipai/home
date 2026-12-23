// ROBOT-PULSE-01: the hub's side of the robot pulse: what is stored, what stays in memory, when a robot is offline and why.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people, robotStatusHistory } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import {
  noteRobotPulse, robotDaily, robotHistory, robotStatus, robotStatusLines, rollupRobotDays, sweepRobotStatus, __restartRobotStatusForTests,
  PULSE_OFFLINE_MS, ROBOT_HISTORY_SAMPLE_MS,
} from "@/lib/robotStatusHistory";
import { resetDb } from "../../tests/reset-db";

const start = Date.parse("2026-12-22T12:00:00.000Z");
const at = (ms: number) => new Date(ms).toISOString();
type Full = Parameters<typeof noteRobotPulse>[1];
const full = (seq: number, over: Partial<Full> = {}): Full => ({
  seq, ts: at(start), uptime_s: 10, power: { source: "battery", decivolts: 72, flag: "ok" }, posture: "upright", activity: "awake", place: "room-3",
  link: { signal: "strong", path: "home" }, health: { state: "ok" }, conditions: [], ...over,
});
let robot = "";

beforeEach(() => {
  resetDb();
  db.insert(people).values({ id: "person-admin-pulse", displayName: "Admin", role: "admin", avatarSeed: "admin", source: "local", createdAt: at(start), updatedAt: at(start), hlc: "1:0:test" }).run();
  robot = issueDeviceToken("person-admin-pulse", "robot", "Rivet", []).deviceId;
  __restartRobotStatusForTests(start);
});
afterEach(() => { __restartRobotStatusForTests(); resetDb(); });

test("a full pulse is stored as small facts: power, posture, docked or not, signal, health, version", () => {
  expect(noteRobotPulse(robot, full(0, { version: "0.61.0", boot_reason: "power_on" }), start)).toBe("taken");
  expect(robotStatus(robot, "Rivet", start)).toMatchObject({
    online: true, posture: "upright", docked: false, signal: "strong", agent_version: "0.61.0",
    power: { state: "battery", volts: 7.2, low: false, critical: false }, health: { state: "ok", note: null },
  });
  expect(robotHistory(robot).map((row) => row.kind)).toEqual(["online"]);
});

test("the room and talking or moving are never written to the database", () => {
  noteRobotPulse(robot, full(0, { activity: "talking", place: "room-3", conditions: ["held"] }), start);
  noteRobotPulse(robot, full(1, { activity: "moving", place: "kitchen-nook" }), start + 5_000);
  const stored = JSON.stringify(db.select().from(robotStatusHistory).all());
  for (const word of ["room-3", "kitchen-nook", "talking", "moving"]) expect(stored).not.toContain(word);
  // Talking then moving is one stored state (awake, off the dock): no second row.
  expect(robotHistory(robot).map((row) => [row.kind, row.activity, row.docked])).toEqual([["online", "awake", false]]);
});

test("a keepalive keeps the robot online without a row, and a hub that forgot asks for a full pulse", () => {
  noteRobotPulse(robot, full(0), start);
  expect(noteRobotPulse(robot, { seq: 1, ts: at(start + 30_000) }, start + 30_000)).toBe("taken");
  expect(robotHistory(robot)).toHaveLength(1);
  expect(robotStatus(robot, "Rivet", start + 30_000)).toMatchObject({ online: true, last_seen: at(start + 30_000) });
  __restartRobotStatusForTests(start + 31_000);
  expect(noteRobotPulse(robot, { seq: 2, ts: at(start + 60_000) }, start + 60_000)).toBe("send_full");
});

test("tipping onto its side is a change row, and a steady robot gets a sample every five minutes", () => {
  noteRobotPulse(robot, full(0), start);
  noteRobotPulse(robot, full(1, { posture: "on_side", health: { state: "warn", failing: ["motors"] }, conditions: ["tipped"] }), start + 10_000);
  noteRobotPulse(robot, { seq: 2, ts: at(start) }, start + 10_000 + ROBOT_HISTORY_SAMPLE_MS);
  const rows = robotHistory(robot);
  expect(rows.map((row) => [row.kind, row.posture])).toEqual([["online", "upright"], ["change", "on_side"], ["sample", "on_side"]]);
  expect(rows[1]!.health).toEqual({ state: "warn", note: "Not passing: motors" });
});

test("three missed keepalives make it offline: 90 seconds normally, 180 on a low battery", () => {
  noteRobotPulse(robot, full(0), start);
  sweepRobotStatus(start + PULSE_OFFLINE_MS - 1_000);
  expect(robotStatus(robot, "Rivet", start + PULSE_OFFLINE_MS - 1_000).online).toBe(true);
  sweepRobotStatus(start + PULSE_OFFLINE_MS + 1_000);
  expect(robotHistory(robot).at(-1)).toMatchObject({ kind: "offline", reason: "unknown" });
  expect(PULSE_OFFLINE_MS).toBeLessThan(120_000);

  const low = start + 600_000;
  noteRobotPulse(robot, full(1, { power: { source: "battery", decivolts: 66, flag: "low" } }), low);
  sweepRobotStatus(low + PULSE_OFFLINE_MS + 1_000);
  expect(robotStatus(robot, "Rivet", low + PULSE_OFFLINE_MS + 1_000).online).toBe(true);
  sweepRobotStatus(low + 2 * PULSE_OFFLINE_MS + 1_000);
  expect(robotStatus(robot, "Rivet", low + 2 * PULSE_OFFLINE_MS + 1_000).online).toBe(false);
});

test("the offline reason comes from the last pulse: battery ran flat, lost Wi-Fi, or unknown", () => {
  noteRobotPulse(robot, full(0, { power: { source: "battery", decivolts: 60, flag: "critical" }, link: { signal: "weak", path: "home" } }), start);
  sweepRobotStatus(start + 400_000);
  const flat = robotStatus(robot, "Rivet", start + 400_000);
  expect(flat).toMatchObject({ online: false, offline_reason: "battery_flat" });
  expect(flat.reason_hint).toContain("battery ran flat");

  const later = start + 1_000_000;
  noteRobotPulse(robot, full(1, { link: { signal: "weak", path: "home" } }), later);
  sweepRobotStatus(later + 400_000);
  const wifi = robotStatus(robot, "Rivet", later + 400_000);
  expect(wifi.offline_reason).toBe("lost_wifi");
  expect(wifi.reason_hint).toContain("lost Wi-Fi");
});

test("a last gasp writes the offline row at once with the robot's own reason, and it survives a restart", () => {
  noteRobotPulse(robot, full(0), start);
  noteRobotPulse(robot, full(1, { power: { source: "battery", decivolts: 60, flag: "critical" }, last_gasp: "critical_battery" }), start + 20_000);
  expect(robotHistory(robot).at(-1)).toMatchObject({ kind: "offline", reason: "critical_battery", online: false });
  __restartRobotStatusForTests(start + 3_600_000);
  const status = robotStatus(robot, "Rivet", start + 3_700_000);
  expect(status).toMatchObject({ online: false, offline_reason: "critical_battery", last_seen: at(start + 20_000), offline_since: at(start + 20_000) });
  expect(status.reason_hint).toContain("critical");
  noteRobotPulse(robot, full(0, { version: "0.61.0" }), start + 7_200_000);
  expect(robotHistory(robot).at(-1)).toMatchObject({ kind: "online", reason: null });
});

test("a finished day becomes one rollup row: battery range, minutes online, incidents", () => {
  const day = Date.parse("2026-12-20T10:00:00.000Z");
  __restartRobotStatusForTests(day);
  noteRobotPulse(robot, full(0, { power: { source: "battery", level: 80, flag: "ok" } }), day);
  for (let minute = 1; minute <= 20; minute++) noteRobotPulse(robot, { seq: minute, ts: at(day) }, day + minute * 60_000);
  noteRobotPulse(robot, full(21, { power: { source: "battery", level: 40, flag: "ok" }, posture: "on_side" }), day + 21 * 60_000);
  sweepRobotStatus(day + 30 * 60_000);
  rollupRobotDays(start);
  rollupRobotDays(start);
  expect(robotDaily(robot)).toEqual([{ day: "2026-12-20", min_battery: 0.4, max_battery: 0.8, online_minutes: 21, incidents: 2 }]);
});

test("the lines a companion gets say where an online robot stands and why an offline one went quiet", () => {
  noteRobotPulse(robot, full(0, { place: "dock", posture: "on_side" }), start);
  expect(robotStatusLines(start + 1_000).join("\n")).toBe("Rivet is online, on its dock, lying on its side, on battery (7.2 volts).");
  noteRobotPulse(robot, full(1, { last_gasp: "shutting_down" }), start + 5_000);
  const line = robotStatusLines(start + 60_000).join("\n");
  expect(line).toContain("Rivet is offline since 2026-12-22T12:00:05.000Z");
  expect(line).toContain("shutting down");
  expect(line).not.toContain("room-3");
});
