// ROBOT-HIST-01: every robot's status over time, kept on the hub so "what happened to it?" has an answer after the robot is gone.
// A row is written when something changes (online, power, health, asleep or awake, version), as a sample every five minutes, and
// when the robot goes quiet. The newest row is the robot's last known state, so it survives a restart. Rows are kept 30 days.
// Three report paths feed it: the pulse (PUT /api/devices/me/pulse, spec RobotPulse, ROBOT-PULSE-01), the state frame
// (PUT /api/devices/me/state) and the body check-in (PUT /api/devices/me/checkin). From a pulse only small facts are stored:
// the room and whether the robot is talking or moving stay in this process's memory (rule 6a, place memory P2).
import { and, asc, desc, eq, gt, gte, lt } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { RobotPulse } from "@maipai/spec/gen/ts/robot-pulse.js";
import type { RobotState } from "@maipai/spec/gen/ts/robot-state.js";
import { db } from "@/db";
import { devices, robotStatusDaily, robotStatusHistory } from "@/db/schema";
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
/** A robot that sends pulses keeps alive every 30 seconds; three missed in a row (plus five seconds of slack) and it is offline.
 * On a low battery it keeps alive every 60 seconds, so the wait doubles. */
export const PULSE_KEEPALIVE_MS = 30_000;
export const PULSE_OFFLINE_MS = 3 * PULSE_KEEPALIVE_MS + 5_000;
export const ROBOT_DAILY_KEEP_DAYS = 365;

type Row = typeof robotStatusHistory.$inferSelect;
type PowerState = NonNullable<Row["powerState"]>;
type HealthState = NonNullable<Row["healthState"]>;
type Reading = {
  online: boolean; powerState: PowerState | null; volts: number | null; powerLow: boolean | null; batteryLevel: number | null;
  healthState: HealthState | null; healthNote: string | null; activity: string | null; agentVersion: string | null; firmwareVersion: string | null;
  posture: Row["posture"]; docked: boolean | null; signal: Row["signal"]; powerCritical: boolean | null;
};
/** What the last pulse said that is never stored: kept so a companion can be told now, gone when this process ends. */
type PulseMemory = { activity: string | null; place: string | null; conditions: string[]; gasp: string | null };
const pulses = new Map<string, PulseMemory>();
type Live = { reading: Reading; seenAt: number; rowId: string; rowAt: number; seenWrittenAt: number; signature: string; frameAt: number; checkinAt: number };

const live = new Map<string, Live>();
let hubStartedAt = Date.now();
let prunedAt = 0;

const iso = (ms: number): string => new Date(ms).toISOString();
/** Text the robot wrote: one short line, so it stays a label. */
const clean = (text: string, max = 160): string => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, max);
const EMPTY: Reading = { online: false, powerState: null, volts: null, powerLow: null, batteryLevel: null, healthState: null, healthNote: null, activity: null, agentVersion: null, firmwareVersion: null,
  posture: null, docked: null, signal: null, powerCritical: null };

function readingOf(row: Row): Reading {
  return { online: row.online, powerState: row.powerState, volts: row.volts, powerLow: row.powerLow, batteryLevel: row.batteryLevel,
    healthState: row.healthState, healthNote: row.healthNote, activity: row.activity, agentVersion: row.agentVersion, firmwareVersion: row.firmwareVersion,
    posture: row.posture, docked: row.docked, signal: row.signal, powerCritical: row.powerCritical };
}

/** Only asleep, awake, starting or reconnecting is kept. Listening, thinking and speaking would be a clock-stamped record of when
 * someone talked to the robot, which design rule 6a keeps out of any admin page or log. */
function activityBand(activity: string | null | undefined): string | null {
  if (activity === null || activity === undefined) return null;
  if (activity === "asleep" || activity === "sleeping") return "asleep";
  // From a pulse: talking and moving are awake.
  return activity === "starting" || activity === "reconnecting" ? activity : "awake";
}

/** What must differ for a new row. Voltage and the exact level drift all day, so the level counts in steps of ten percent. */
function signatureOf(r: Reading): string {
  const level = r.batteryLevel === null ? "" : String(Math.round(r.batteryLevel * 10));
  return [r.online, r.powerState ?? "", r.powerLow ?? "", level, r.healthState ?? "", r.activity ?? "", r.agentVersion ?? "", r.firmwareVersion ?? "",
    r.posture ?? "", r.docked ?? "", r.powerCritical ?? ""].join("|");
}

function newestRow(deviceId: string): Row | null {
  return db.select().from(robotStatusHistory).where(eq(robotStatusHistory.deviceId, deviceId)).orderBy(desc(robotStatusHistory.at), desc(robotStatusHistory.seenUntil)).limit(1).get() ?? null;
}

function insertRow(deviceId: string, kind: Row["kind"], reading: Reading, now: number, reason: string | null = null): string {
  const id = randomUUID();
  db.insert(robotStatusHistory).values({ id, deviceId, at: iso(now), seenUntil: iso(now), kind, ...reading, reason }).run();
  return id;
}

function prune(now: number): void {
  if (now - prunedAt < PRUNE_EVERY_MS) return;
  prunedAt = now;
  // A finished day is rolled up before its rows can be dropped.
  rollupRobotDays(now);
  db.delete(robotStatusHistory).where(lt(robotStatusHistory.at, iso(now - ROBOT_HISTORY_KEEP_DAYS * 86_400_000))).run();
  db.delete(robotStatusDaily).where(lt(robotStatusDaily.day, iso(now - ROBOT_DAILY_KEEP_DAYS * 86_400_000).slice(0, 10))).run();
}

/** One row per robot per finished day: battery range, minutes online and incidents (went offline, fell or tipped over). */
export function rollupRobotDays(now = Date.now()): void {
  const today = iso(now).slice(0, 10);
  for (const { id } of db.select({ id: devices.id }).from(devices).where(eq(devices.kind, "robot")).all()) {
    const done = db.select({ day: robotStatusDaily.day }).from(robotStatusDaily).where(eq(robotStatusDaily.deviceId, id)).orderBy(desc(robotStatusDaily.day)).limit(1).get();
    const rows = db.select().from(robotStatusHistory)
      .where(and(eq(robotStatusHistory.deviceId, id), lt(robotStatusHistory.at, `${today}T00:00:00.000Z`), gt(robotStatusHistory.at, done ? `${done.day}T23:59:59.999Z` : "")))
      .orderBy(asc(robotStatusHistory.at)).all();
    const days = new Map<string, { lo: number | null; hi: number | null; ms: number; incidents: number }>();
    const down = (row: Row | undefined) => row?.posture === "on_side" || row?.posture === "falling";
    rows.forEach((row, index) => {
      const day = days.get(row.at.slice(0, 10)) ?? { lo: null, hi: null, ms: 0, incidents: 0 };
      days.set(row.at.slice(0, 10), day);
      if (row.batteryLevel !== null) { day.lo = Math.min(day.lo ?? row.batteryLevel, row.batteryLevel); day.hi = Math.max(day.hi ?? row.batteryLevel, row.batteryLevel); }
      const next = rows[index + 1];
      // An online row lasts until the next row, unless that row is the robot going quiet: then until it was last seen.
      if (row.online) day.ms += Math.max(0, Date.parse(next && next.kind !== "offline" ? next.at : row.seenUntil) - Date.parse(row.at));
      if (row.kind === "offline" || (down(row) && !down(rows[index - 1]))) day.incidents += 1;
    });
    for (const [day, sum] of days) {
      db.insert(robotStatusDaily).values({ deviceId: id, day, minBattery: sum.lo, maxBattery: sum.hi, onlineMinutes: Math.round(sum.ms / 60_000), incidents: sum.incidents }).onConflictDoNothing().run();
    }
  }
}

export type RobotDay = { day: string; min_battery: number | null; max_battery: number | null; online_minutes: number; incidents: number };
/** The daily rollups for a robot, newest first, at most a year of them. */
export function robotDaily(deviceId: string): RobotDay[] {
  return db.select().from(robotStatusDaily).where(eq(robotStatusDaily.deviceId, deviceId)).orderBy(desc(robotStatusDaily.day)).limit(ROBOT_DAILY_KEEP_DAYS + 1).all()
    .map((row) => ({ day: row.day, min_battery: row.minBattery, max_battery: row.maxBattery, online_minutes: row.onlineMinutes, incidents: row.incidents }));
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
    db.update(robotStatusHistory).set({ seenUntil: iso(now), volts: next.volts, batteryLevel: next.batteryLevel, healthNote: next.healthNote, signal: next.signal })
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
    ...before.reading,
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

type Pulse = RobotPulse;

/** A pulse from the robot. A keepalive (seq and ts only) just says "still here"; a full one carries what changed. Answers
 * "send_full" for a keepalive this process has no pulse to hold it against (the hub restarted), so the robot sends a full one. */
export function noteRobotPulse(deviceId: string, pulse: Pulse, now = Date.now()): "taken" | "send_full" {
  const before = previous(deviceId);
  if (Object.keys(pulse).every((key) => key === "seq" || key === "ts")) {
    if (!pulses.has(deviceId)) return "send_full";
    store(deviceId, { ...before.reading, online: true }, now, "frame");
    return "taken";
  }
  const power = pulse.power;
  const low = power?.flag === "low" || power?.flag === "critical";
  const failing = pulse.health?.failing ?? [];
  const reading: Reading = {
    ...before.reading,
    online: true,
    // Power and health may also come from a state frame, so a pulse without them keeps what is known. Posture, dock and
    // signal come only from the pulse: left out means the body cannot tell right now.
    ...(power ? {
      powerState: power.source === "plugged" ? "plugged" as const : low ? "low" as const : "battery" as const,
      volts: power.decivolts === undefined ? null : power.decivolts / 10,
      batteryLevel: power.level === undefined ? null : power.level / 100,
      powerLow: power.flag === undefined ? null : low,
      powerCritical: power.flag === undefined ? null : power.flag === "critical",
    } : {}),
    ...(pulse.health ? {
      healthState: pulse.health.state === "fail" ? "failed" as const : pulse.health.state,
      healthNote: failing.length > 0 ? clean(`Not passing: ${failing.join(", ")}`) : null,
    } : {}),
    activity: activityBand(pulse.activity) ?? before.reading.activity,
    posture: pulse.posture ?? null,
    docked: pulse.place === undefined ? null : pulse.place === "dock",
    signal: pulse.link?.signal ?? null,
    agentVersion: pulse.version ?? before.reading.agentVersion,
  };
  pulses.set(deviceId, { activity: pulse.activity ?? null, place: pulse.place ?? null, conditions: pulse.conditions ?? [], gasp: pulse.last_gasp ?? null });
  if (pulse.last_gasp) {
    // The robot says it is going down: the offline row is written now, with its own reason, not after three missed keepalives.
    writeOffline(deviceId, reading, now, now, pulse.last_gasp);
    return "taken";
  }
  store(deviceId, reading, now, "frame");
  return "taken";
}

/** What this process remembers from the robot's last pulse and never stores. Null after a restart, until its next full pulse. */
export function robotPulseNow(deviceId: string): PulseMemory | null { return pulses.get(deviceId) ?? null; }

/** How long without a report before this robot counts as offline. */
function offlineAfter(deviceId: string, reading: Reading): number {
  if (!pulses.has(deviceId)) return ROBOT_HISTORY_ONLINE_MS;
  return reading.powerLow ? 2 * PULSE_OFFLINE_MS : PULSE_OFFLINE_MS;
}

/** Why a robot that sends pulses went quiet, from its last one. Null for a robot that sends none: nothing to go on. */
function offlineReason(deviceId: string, reading: Reading): string | null {
  const memory = pulses.get(deviceId);
  if (!memory) return null;
  return memory.gasp ?? (reading.powerCritical ? "battery_flat" : reading.signal === "weak" ? "lost_wifi" : "unknown");
}

function writeOffline(deviceId: string, last: Reading, seen: number, now: number, reason: string | null): void {
  const reading = { ...last, online: false };
  const rowId = insertRow(deviceId, "offline", reading, now, reason);
  // The offline row's seen time stays the last real report, so "last seen" never moves while the robot is gone.
  db.update(robotStatusHistory).set({ seenUntil: iso(seen) }).where(eq(robotStatusHistory.id, rowId)).run();
  const held = live.get(deviceId);
  live.set(deviceId, { reading, seenAt: seen, rowId, rowAt: now, seenWrittenAt: now, signature: signatureOf(reading), frameAt: held?.frameAt ?? 0, checkinAt: held?.checkinAt ?? 0 });
}

/** The program Home runs for this robot stopped (ROBOT-EXIT-REASON-01). The offline row is written now with why, from a fixed set
 * of tokens: exit_code:N, signal:NAME, health_check, home_stopping, robots_off, forgotten, start_failed, stopped,
 * exited_while_adopted. Never a command line, an environment or a path. */
export function noteRobotProgramExit(deviceId: string, reason: string, now = Date.now()): void {
  try {
    const before = previous(deviceId);
    writeOffline(deviceId, before.reading, lastSeen(deviceId, before.row) ?? now, now, reason);
  } catch { /* the robot was deleted, or Home is closing its database: there is no row to keep */ }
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
    const reading = live.get(id)?.reading ?? readingOf(row);
    if (now - Math.max(seen, hubStartedAt) < offlineAfter(id, reading)) continue;
    if (seen > Date.parse(row.seenUntil)) db.update(robotStatusHistory).set({ seenUntil: iso(seen) }).where(eq(robotStatusHistory.id, row.id)).run();
    writeOffline(id, reading, seen, now, offlineReason(id, reading));
  }
}

export type RobotStatusEntry = {
  at: string; kind: Row["kind"]; online: boolean;
  power: { state: PowerState | null; volts: number | null; low: boolean | null; critical: boolean | null; battery_level: number | null };
  health: { state: HealthState | null; note: string | null };
  activity: string | null; agent_version: string | null; firmware_version: string | null;
  posture: Row["posture"]; docked: boolean | null; signal: Row["signal"]; reason: string | null;
};
export type RobotStatus = Omit<RobotStatusEntry, "at" | "kind" | "reason"> & {
  device_id: string; name: string; last_seen: string | null; offline_since: string | null; offline_reason: string | null; reason_hint: string | null;
};

function entry(row: Row): RobotStatusEntry {
  return { at: row.at, kind: row.kind, online: row.online,
    power: { state: row.powerState, volts: row.volts, low: row.powerLow, critical: row.powerCritical, battery_level: row.batteryLevel },
    health: { state: row.healthState, note: row.healthNote },
    activity: row.activity, agent_version: row.agentVersion, firmware_version: row.firmwareVersion,
    posture: row.posture, docked: row.docked, signal: row.signal, reason: row.reason };
}

const percent = (level: number | null): string => (level === null ? "" : `${Math.round(level * 100)}%`);

/** Why an offline robot is probably offline, said only from what was stored. */
export function reasonHint(reading: Reading, reportedOffline: boolean, reason: string | null = null): string {
  const numbers = [reading.volts === null ? "" : `${reading.volts} volts`, percent(reading.batteryLevel)].filter(Boolean).join(", ");
  // What the robot said as it went down, or what its last pulse points to.
  if (reason === "critical_battery") return `It said its battery was critical${numbers ? ` (${numbers})` : ""} just before it went quiet, so it ran out of power. Plug it in and switch it on.`;
  if (reason === "shutting_down") return "It said it was shutting down, so it was switched off on purpose. Switch it on when you want it back.";
  if (reason === "updating") return "It said it was installing an update. It should come back by itself in a few minutes. If it does not, restart it.";
  if (reason === "battery_flat") return `Its battery ran flat: the last reading was a critical battery${numbers ? ` (${numbers})` : ""}. Plug it in and switch it on.`;
  if (reason === "lost_wifi") return "It most likely lost Wi-Fi: its signal was weak when it was last seen and its battery was not critical. Move it closer to the Wi-Fi, or put it back on its dock.";
  // Why the program Home runs for it stopped (noteRobotProgramExit).
  const code = /^exit_code:(-?\d+)$/.exec(reason ?? "");
  if (code) return `Its program on the Home computer stopped by itself (exit code ${code[1]}). Home starts it again. If it keeps stopping, open Repairs.`;
  const signal = /^signal:([A-Z0-9]+)$/.exec(reason ?? "");
  if (signal) return `Its program on the Home computer was stopped from outside Home (${signal[1]}). Home starts it again.`;
  if (reason === "health_check") return "Its program on the Home computer stopped answering, so Home stopped it and starts it again.";
  if (reason === "home_stopping") return "Home itself was restarting or updating and stopped the robot's program. It comes back when Home is running again.";
  if (reason === "robots_off") return "Robots was turned off in Settings, so Home stopped its program. Turn Robots on to bring it back.";
  if (reason === "forgotten") return "This robot was removed from Home, so Home stopped its program. Add the robot again to bring it back.";
  if (reason === "start_failed") return "Its program on the Home computer could not start. Open Repairs to see why and to try again.";
  if (reason === "stopped") return "Its program on the Home computer was stopped on purpose. Open Repairs and choose Restart to bring it back.";
  if (reason === "exited_while_adopted") return "Its program on the Home computer stopped while Home was not its starter, so the exit code is not known. Home starts it again.";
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
      offline_reason: null, posture: null, docked: null, signal: null,
      power: { state: null, volts: null, low: null, critical: null, battery_level: null }, health: { state: null, note: null }, activity: null, agent_version: null, firmware_version: null };
  }
  const seen = lastSeen(deviceId, row);
  const quiet = seen === null || now - seen >= offlineAfter(deviceId, reading);
  // The reason on the stored offline row, or for a robot that just went quiet and has no row yet, from its last pulse.
  const reason = row && !row.online ? row.reason : quiet ? offlineReason(deviceId, reading) : null;
  const online = reading.online && !quiet;
  // Reporting, yet saying its unit is gone: the body's program is alive and the robot is not.
  const reportedOffline = !reading.online && !quiet;
  const offlineRow = online ? null : db.select({ at: robotStatusHistory.at }).from(robotStatusHistory)
    .where(and(eq(robotStatusHistory.deviceId, deviceId), eq(robotStatusHistory.kind, "offline"))).orderBy(desc(robotStatusHistory.at)).limit(1).get();
  return {
    device_id: deviceId, name, online, last_seen: seen === null ? null : iso(seen),
    offline_since: online ? null : row && !row.online ? offlineRow?.at ?? row.at : seen === null ? null : iso(seen),
    offline_reason: online ? null : reason,
    reason_hint: online ? null : reasonHint(reading, reportedOffline && !reason, reason),
    posture: reading.posture, docked: reading.docked, signal: reading.signal,
    power: { state: reading.powerState, volts: reading.volts, low: reading.powerLow, critical: reading.powerCritical, battery_level: reading.batteryLevel },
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

const POSTURE_WORDS: Record<NonNullable<Row["posture"]>, string> = { upright: "", tilted: "tilted", on_side: "lying on its side", held: "being held", falling: "falling" };

/** One plain line per robot for a companion's turn: where an online robot stands, or since when and why an offline one is quiet.
 * Built from stored facts and the dock flag only; it names no room. */
export function robotStatusLines(now = Date.now()): string[] {
  const lines: string[] = [];
  for (const device of db.select({ id: devices.id, name: devices.name }).from(devices).where(eq(devices.kind, "robot")).all()) {
    const status = robotStatus(device.id, device.name, now);
    if (status.last_seen === null) continue;
    if (!status.online) {
      lines.push(`${device.name} is offline since ${status.offline_since ?? status.last_seen}. Last seen ${status.last_seen}. ${status.reason_hint ?? ""}`.trim());
      continue;
    }
    const numbers = [status.power.volts === null ? "" : `${status.power.volts} volts`, percent(status.power.battery_level)].filter(Boolean).join(", ");
    const power = status.power.state === "plugged" ? "plugged in" : status.power.state === "low" || status.power.low ? "on a low battery" : status.power.state === "battery" ? "on battery" : "";
    const parts = [
      status.docked === null ? "" : status.docked ? "on its dock" : "off its dock",
      status.posture ? POSTURE_WORDS[status.posture] : "",
      power ? `${power}${numbers ? ` (${numbers})` : ""}` : "",
      status.health.state === "failed" || status.health.state === "warn" ? `with a health ${status.health.state === "failed" ? "failure" : "warning"}${status.health.note ? ` (${status.health.note})` : ""}` : "",
    ].filter(Boolean);
    lines.push(`${device.name} is online${parts.length ? `, ${parts.join(", ")}` : ""}.`);
  }
  return lines;
}

export function startRobotStatusSweep(): () => void {
  hubStartedAt = Date.now();
  const timer = setInterval(() => { try { sweepRobotStatus(); } catch (error) { console.error(`[robot-status] ${(error as Error).message}`); } }, 15_000);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

/** A restart: this process forgets, the database does not. */
export function __restartRobotStatusForTests(startedAt = Date.now()): void { live.clear(); pulses.clear(); hubStartedAt = startedAt; prunedAt = 0; }
