// ROBOT-HIST-01: every robot's status over time, kept on the hub so "what happened to it?" has an answer after the robot is gone.
// A row is written when something changes (online, power, health, asleep or awake, version), as a sample every five minutes, and
// when the robot goes quiet. The newest row is the robot's last known state, so it survives a restart. Rows are kept 30 days.
// Both report paths feed it: the state frame (PUT /api/devices/me/state) and the body check-in (PUT /api/devices/me/checkin).
import { and, asc, desc, eq, gte, lt } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { RobotState } from "@maipai/spec/gen/ts/robot-state.js";
import { db } from "@/db";
import { devices, robotStatusHistory } from "@/db/schema";
import type { RobotCheckin } from "@/lib/robotCheckin";

export const ROBOT_HISTORY_KEEP_DAYS = 30;
export const ROBOT_HISTORY_SAMPLE_MS = 5 * 60_000;
/** A robot that has not reported for this long is offline (the same window as the check-in, ROBOT_CHECKIN_ONLINE_MS). */
export const ROBOT_HISTORY_ONLINE_MS = 150_000;
export const ROBOT_HISTORY_MAX_ROWS = 2000;
/** The newest row's seen time is rewritten at most this often, so a report every 15 seconds is not a write every 15 seconds. */
const SEEN_WRITE_MS = 60_000;
const PRUNE_EVERY_MS = 60 * 60_000;
/** A check-in fills power and activity only when no state frame said them this recently: the state frame is the fuller record. */
const FRAME_FRESH_MS = 60_000;
/** A battery at or under this share, not charging, counts as low when the body sent no voltages to judge by. */
const LOW_LEVEL = 0.1;

type Row = typeof robotStatusHistory.$inferSelect;
type PowerState = NonNullable<Row["powerState"]>;
type HealthState = NonNullable<Row["healthState"]>;
type Reading = {
  online: boolean; powerState: PowerState | null; volts: number | null; powerLow: boolean | null; batteryLevel: number | null;
  healthState: HealthState | null; healthNote: string | null; activity: string | null; agentVersion: string | null; firmwareVersion: string | null;
};
type Live = { reading: Reading; seenAt: number; rowId: string; rowAt: number; seenWrittenAt: number; signature: string; frameAt: number; checkinAt: number };

const live = new Map<string, Live>();
let hubStartedAt = Date.now();
let prunedAt = 0;

const iso = (ms: number): string => new Date(ms).toISOString();
/** Text the robot wrote: one short line, so it stays a label. */
const clean = (text: string, max = 160): string => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, max);
const EMPTY: Reading = { online: false, powerState: null, volts: null, powerLow: null, batteryLevel: null, healthState: null, healthNote: null, activity: null, agentVersion: null, firmwareVersion: null };

function readingOf(row: Row): Reading {
  return { online: row.online, powerState: row.powerState, volts: row.volts, powerLow: row.powerLow, batteryLevel: row.batteryLevel,
    healthState: row.healthState, healthNote: row.healthNote, activity: row.activity, agentVersion: row.agentVersion, firmwareVersion: row.firmwareVersion };
}

/** Only asleep, awake, starting or reconnecting is kept. Listening, thinking and speaking would be a clock-stamped record of when
 * someone talked to the robot, which design rule 6a keeps out of any admin page or log. */
function activityBand(activity: string | null | undefined): string | null {
  if (activity === null || activity === undefined) return null;
  if (activity === "asleep" || activity === "sleeping") return "asleep";
  return activity === "starting" || activity === "reconnecting" ? activity : "awake";
}

/** What must differ for a new row. Voltage and the exact level drift all day, so the level counts in steps of ten percent. */
function signatureOf(r: Reading): string {
  const level = r.batteryLevel === null ? "" : String(Math.round(r.batteryLevel * 10));
  return [r.online, r.powerState ?? "", r.powerLow ?? "", level, r.healthState ?? "", r.activity ?? "", r.agentVersion ?? "", r.firmwareVersion ?? ""].join("|");
}

function newestRow(deviceId: string): Row | null {
  return db.select().from(robotStatusHistory).where(eq(robotStatusHistory.deviceId, deviceId)).orderBy(desc(robotStatusHistory.at), desc(robotStatusHistory.seenUntil)).limit(1).get() ?? null;
}

function insertRow(deviceId: string, kind: Row["kind"], reading: Reading, now: number): string {
  const id = randomUUID();
  db.insert(robotStatusHistory).values({ id, deviceId, at: iso(now), seenUntil: iso(now), kind, ...reading }).run();
  return id;
}

function prune(now: number): void {
  if (now - prunedAt < PRUNE_EVERY_MS) return;
  prunedAt = now;
  db.delete(robotStatusHistory).where(lt(robotStatusHistory.at, iso(now - ROBOT_HISTORY_KEEP_DAYS * 86_400_000))).run();
}

/** The state before this report: this process's memory, or after a restart the newest stored row. */
function previous(deviceId: string): { reading: Reading; live: Live | null; row: Row | null } {
  const held = live.get(deviceId);
  if (held) return { reading: held.reading, live: held, row: null };
  const row = newestRow(deviceId);
  return { reading: row ? readingOf(row) : EMPTY, live: null, row };
}

function store(deviceId: string, next: Reading, now: number, source: "frame" | "checkin"): void {
  const before = previous(deviceId);
  const signature = signatureOf(next);
  const frameAt = source === "frame" ? now : before.live?.frameAt ?? 0;
  const checkinAt = source === "checkin" ? now : before.live?.checkinAt ?? 0;
  const rowAt = before.live?.rowAt ?? (before.row ? Date.parse(before.row.at) : 0);
  const known = before.live !== null || before.row !== null;
  const changed = !known || signatureOf(before.reading) !== signature;
  if (changed || now - rowAt >= ROBOT_HISTORY_SAMPLE_MS) {
    const kind: Row["kind"] = !changed ? "sample" : next.online !== before.reading.online || !known ? (next.online ? "online" : "offline") : "change";
    const rowId = insertRow(deviceId, kind, next, now);
    live.set(deviceId, { reading: next, seenAt: now, rowId, rowAt: now, seenWrittenAt: now, signature, frameAt, checkinAt });
    prune(now);
    return;
  }
  const rowId = before.live?.rowId ?? before.row!.id;
  let seenWrittenAt = before.live?.seenWrittenAt ?? Date.parse(before.row!.seenUntil);
  if (now - seenWrittenAt >= SEEN_WRITE_MS) {
    // The row keeps the reading it was written with; only its seen time and the drifting numbers move.
    db.update(robotStatusHistory).set({ seenUntil: iso(now), volts: next.volts, batteryLevel: next.batteryLevel, healthNote: next.healthNote })
      .where(eq(robotStatusHistory.id, rowId)).run();
    seenWrittenAt = now;
  }
  live.set(deviceId, { reading: next, seenAt: now, rowId, rowAt, seenWrittenAt, signature, frameAt, checkinAt });
}

type Frame = Pick<RobotState, "activity" | "power" | "health" | "app_version" | "daemon_version" | "battery_level" | "on_battery">;

/** A state frame: the robot's own program is reporting, with its measured power and health. */
export function noteRobotStateFrame(deviceId: string, frame: Frame, now = Date.now()): void {
  const before = previous(deviceId);
  const power = frame.power ?? frame.health?.power;
  const worst = frame.health && frame.health.state !== "ok" ? frame.health.checks.find((c) => c.state === frame.health!.state) : undefined;
  const measuredLow = power?.volts !== undefined && power.warn_volts !== undefined ? power.volts <= power.warn_volts : null;
  const level = power?.battery_level ?? frame.battery_level ?? null;
  const checkinFresh = before.live !== null && now - before.live.checkinAt < ROBOT_HISTORY_ONLINE_MS;
  store(deviceId, {
    // A body that also checks in says whether its unit is connected; the frame alone means the robot is here.
    online: checkinFresh ? before.reading.online : true,
    powerState: power ? power.state : frame.on_battery === true ? "battery" : frame.on_battery === false ? "plugged" : before.reading.powerState,
    volts: power?.volts ?? (power ? null : before.reading.volts),
    powerLow: power ? power.state === "low" || measuredLow === true : before.reading.powerLow,
    batteryLevel: level ?? before.reading.batteryLevel,
    healthState: frame.health?.state ?? before.reading.healthState,
    healthNote: frame.health ? (worst ? clean(worst.message) || null : null) : before.reading.healthNote,
    activity: activityBand(frame.activity),
    agentVersion: frame.app_version ?? frame.daemon_version ?? before.reading.agentVersion,
    firmwareVersion: before.reading.firmwareVersion,
  }, now, "frame");
}

type Checkin = Pick<RobotCheckin, "online" | "battery_level" | "charging" | "activity" | "bot_version" | "firmware_version">;

/** A body check-in: says whether the unit is connected, plus battery and versions for a body that sends no state frame. */
export function noteRobotCheckinStatus(deviceId: string, checkin: Checkin, now = Date.now()): void {
  const before = previous(deviceId);
  const frameFresh = before.live !== null && now - before.live.frameAt < FRAME_FRESH_MS;
  const level = checkin.battery_level === null ? null : checkin.battery_level / 100;
  const fromCheckin: Pick<Reading, "powerState" | "powerLow" | "batteryLevel" | "volts" | "activity"> = {
    powerState: checkin.charging === true ? "plugged" : checkin.charging === false || level !== null ? (level !== null && level <= LOW_LEVEL ? "low" : "battery") : before.reading.powerState,
    powerLow: checkin.charging === true ? false : level !== null ? level <= LOW_LEVEL : before.reading.powerLow,
    batteryLevel: level ?? before.reading.batteryLevel,
    volts: before.reading.volts,
    activity: activityBand(checkin.activity) ?? before.reading.activity,
  };
  const kept = { powerState: before.reading.powerState, powerLow: before.reading.powerLow, batteryLevel: before.reading.batteryLevel, volts: before.reading.volts, activity: before.reading.activity };
  store(deviceId, {
    ...before.reading,
    ...(frameFresh ? kept : fromCheckin),
    online: checkin.online,
    agentVersion: checkin.bot_version ?? before.reading.agentVersion,
    firmwareVersion: checkin.firmware_version ?? before.reading.firmwareVersion,
  }, now, "checkin");
}

/** When this robot last reported, by this process's memory or the newest stored row. */
function lastSeen(deviceId: string, row: Row | null): number | null {
  const held = live.get(deviceId);
  if (held) return held.seenAt;
  return row ? Date.parse(row.seenUntil) : null;
}

/** Write the "went quiet" row for every robot whose last report is too old. Runs once a minute beside the offline notice. */
export function sweepRobotStatus(now = Date.now()): void {
  for (const { id } of db.select({ id: devices.id }).from(devices).where(eq(devices.kind, "robot")).all()) {
    const row = newestRow(id);
    if (!row || !row.online) continue;
    const seen = lastSeen(id, row)!;
    // Time the hub itself was down is not the robot's outage: count from when the hub came back.
    if (now - Math.max(seen, hubStartedAt) < ROBOT_HISTORY_ONLINE_MS) continue;
    const reading = { ...(live.get(id)?.reading ?? readingOf(row)), online: false };
    if (seen > Date.parse(row.seenUntil)) db.update(robotStatusHistory).set({ seenUntil: iso(seen) }).where(eq(robotStatusHistory.id, row.id)).run();
    const rowId = insertRow(id, "offline", reading, now);
    // The offline row's seen time stays the last real report, so "last seen" never moves while the robot is gone.
    db.update(robotStatusHistory).set({ seenUntil: iso(seen) }).where(eq(robotStatusHistory.id, rowId)).run();
    const held = live.get(id);
    live.set(id, { reading, seenAt: seen, rowId, rowAt: now, seenWrittenAt: now, signature: signatureOf(reading), frameAt: held?.frameAt ?? 0, checkinAt: held?.checkinAt ?? 0 });
  }
}

export type RobotStatusEntry = {
  at: string; kind: Row["kind"]; online: boolean;
  power: { state: PowerState | null; volts: number | null; low: boolean | null; battery_level: number | null };
  health: { state: HealthState | null; note: string | null };
  activity: string | null; agent_version: string | null; firmware_version: string | null;
};
export type RobotStatus = Omit<RobotStatusEntry, "at" | "kind"> & {
  device_id: string; name: string; last_seen: string | null; offline_since: string | null; reason_hint: string | null;
};

function entry(row: Row): RobotStatusEntry {
  return { at: row.at, kind: row.kind, online: row.online,
    power: { state: row.powerState, volts: row.volts, low: row.powerLow, battery_level: row.batteryLevel },
    health: { state: row.healthState, note: row.healthNote },
    activity: row.activity, agent_version: row.agentVersion, firmware_version: row.firmwareVersion };
}

const percent = (level: number | null): string => (level === null ? "" : `${Math.round(level * 100)}%`);

/** Why an offline robot is probably offline, said only from what was stored. */
export function reasonHint(reading: Reading, reportedOffline: boolean): string {
  const numbers = [reading.volts === null ? "" : `${reading.volts} volts`, percent(reading.batteryLevel)].filter(Boolean).join(", ");
  if (reportedOffline) return "Its program is still reporting, but says the robot itself is not connected. Check that the robot is switched on and on the same network.";
  if (reading.powerLow || reading.powerState === "low") return `The last reading was low battery${numbers ? ` (${numbers})` : ""}, so it most likely ran out of power. Plug it in and switch it on.`;
  if (reading.powerState === "battery") return `It was on battery${numbers ? ` (${numbers})` : ""} and not low when it was last seen. It may have been switched off, or lost its network.`;
  if (reading.powerState === "plugged") return "It was plugged in when it was last seen, so power is unlikely. Check its network, or whether it was switched off.";
  if (reading.healthState === "failed" || reading.healthState === "warn") return `Its last health reading was ${reading.healthState === "failed" ? "a failure" : "a warning"}${reading.healthNote ? `: ${reading.healthNote}` : ""}. Restart the robot.`;
  return "Its power was not reported before it went quiet, so there is nothing to go on. Check that it is switched on.";
}

/** A robot's status now: live while it reports, otherwise its last stored state with when it was last seen and a reason hint. */
export function robotStatus(deviceId: string, name: string, now = Date.now()): RobotStatus {
  const row = newestRow(deviceId);
  const held = live.get(deviceId);
  const reading = held?.reading ?? (row ? readingOf(row) : null);
  if (!reading) {
    return { device_id: deviceId, name, online: false, last_seen: null, offline_since: null, reason_hint: "This robot has not reported to Home yet. Start it and pair it, then look again.",
      power: { state: null, volts: null, low: null, battery_level: null }, health: { state: null, note: null }, activity: null, agent_version: null, firmware_version: null };
  }
  const seen = lastSeen(deviceId, row);
  const quiet = seen === null || now - seen >= ROBOT_HISTORY_ONLINE_MS;
  const online = reading.online && !quiet;
  // Reporting, yet saying its unit is gone: the body's program is alive and the robot is not.
  const reportedOffline = !reading.online && !quiet;
  const offlineRow = online ? null : db.select({ at: robotStatusHistory.at }).from(robotStatusHistory)
    .where(and(eq(robotStatusHistory.deviceId, deviceId), eq(robotStatusHistory.kind, "offline"))).orderBy(desc(robotStatusHistory.at)).limit(1).get();
  return {
    device_id: deviceId, name, online, last_seen: seen === null ? null : iso(seen),
    offline_since: online ? null : row && !row.online ? offlineRow?.at ?? row.at : seen === null ? null : iso(seen),
    reason_hint: online ? null : reasonHint(reading, reportedOffline),
    power: { state: reading.powerState, volts: reading.volts, low: reading.powerLow, battery_level: reading.batteryLevel },
    health: { state: reading.healthState, note: reading.healthNote },
    activity: reading.activity, agent_version: reading.agentVersion, firmware_version: reading.firmwareVersion,
  };
}

/** Stored rows since a time, oldest first. Without `since` the newest `limit` rows, still oldest first. */
export function robotHistory(deviceId: string, opts: { since?: string; limit?: number } = {}): RobotStatusEntry[] {
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), ROBOT_HISTORY_MAX_ROWS);
  if (opts.since) {
    return db.select().from(robotStatusHistory).where(and(eq(robotStatusHistory.deviceId, deviceId), gte(robotStatusHistory.at, iso(Date.parse(opts.since)))))
      .orderBy(asc(robotStatusHistory.at)).limit(limit).all().map(entry);
  }
  return db.select().from(robotStatusHistory).where(eq(robotStatusHistory.deviceId, deviceId)).orderBy(desc(robotStatusHistory.at)).limit(limit).all().reverse().map(entry);
}

export function startRobotStatusSweep(): () => void {
  hubStartedAt = Date.now();
  const timer = setInterval(() => { try { sweepRobotStatus(); } catch (error) { console.error(`[robot-status] ${(error as Error).message}`); } }, 60_000);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

/** A restart: this process forgets, the database does not. */
export function __restartRobotStatusForTests(startedAt = Date.now()): void { live.clear(); hubStartedAt = startedAt; prunedAt = 0; }
