// PERCEPT-34 (rule I11): during a task a person asked for, Home may look again and speak first. The session lives in this
// process's memory only: no database row, no file. A restart forgets every task, and so does time.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { createRobotOffer } from "@/lib/robotOffers";

/** How long one task lasts before it expires on its own: 15 minutes. */
export const TASK_TIMEOUT_MS = 15 * 60_000;

/** How often the robot may look again while a task runs: every 20 seconds. */
export const TASK_LOOK_EVERY_MS = 20_000;

const TASK_PROVENANCE = "task:watch";
const TASK_NON_PERSONAL_LINE = "I have something for you.";
const TASK_TIER = 2 as const;

/** The word that ends a task when heard aloud. Matched as a whole word only. */
const STOP_WORD_RE = /\bstop\b/i;

export interface TaskSession {
  deviceId: string;
  personId: string;
  what: string;
  /** When the task started, in milliseconds since the epoch. */
  startedAt: number;
  /** When the last look was due-checked, or null when no look has been taken yet. */
  lastLookAt: number | null;
  /** The findings already spoken about in this session, so none repeats. */
  said: Set<string>;
}

const sessions = new Map<string, TaskSession>();

/** True when this person is an adult at this moment. Role only, never birthdate. */
function isAdult(personId: string, now: Date): boolean {
  const person = db.select().from(people).where(eq(people.id, personId)).get();
  return Boolean(person && speakerAgeBand(person, now) === "adult");
}

/** Start watching for one task on one device. Refused unless both the person asking and the device's own person are adults.
 * An older session on the same device is replaced. */
export function startTask(input: { deviceId: string; personId: string; what: string; now?: number }): boolean {
  const nowMs = input.now ?? Date.now();
  const now = new Date(nowMs);
  const device = db.select({ personId: devices.personId }).from(devices).where(eq(devices.id, input.deviceId)).get();
  if (!device) return false;
  if (!isAdult(input.personId, now)) return false;
  if (!isAdult(device.personId, now)) return false;
  sessions.set(input.deviceId, {
    deviceId: input.deviceId,
    personId: input.personId,
    what: input.what,
    startedAt: nowMs,
    lastLookAt: null,
    said: new Set(),
  });
  return true;
}

/** The live session for this device, or null. One past its timeout is dropped here and gone. */
export function activeTask(deviceId: string, now: number = Date.now()): TaskSession | null {
  const session = sessions.get(deviceId);
  if (!session) return null;
  if (now - session.startedAt >= TASK_TIMEOUT_MS) {
    sessions.delete(deviceId);
    return null;
  }
  return session;
}

/** End the task on this device now, whatever else happens next. */
export function endTask(deviceId: string): void {
  sessions.delete(deviceId);
}

/** True when the heard text carries the whole word "stop" during a live task. Hearing it ends the task. */
export function heardDuringTask(deviceId: string, text: string, now: number = Date.now()): boolean {
  const session = activeTask(deviceId, now);
  if (!session) return false;
  if (!STOP_WORD_RE.test(text)) return false;
  sessions.delete(deviceId);
  return true;
}

/** True when the robot may look again on this device: a live task and no look taken in the last TASK_LOOK_EVERY_MS.
 * Saying yes records this look. */
export function lookDue(deviceId: string, now: number = Date.now()): boolean {
  const session = activeTask(deviceId, now);
  if (!session) return false;
  if (session.lastLookAt !== null && now - session.lastLookAt < TASK_LOOK_EVERY_MS) return false;
  session.lastLookAt = now;
  return true;
}

/** Record one finding of a running task. With a live session and a line not already said in it, this writes the offer the
 * person who asked gets: tier 2, provenance `task:watch`. The usual offer gates and quiet hours still apply when it is sent. */
export function noteFinding(deviceId: string, finding: { kind: "mistake" | "danger" | "praise"; say: string }, now: number = Date.now()): boolean {
  const session = activeTask(deviceId, now);
  if (!session) return false;
  if (session.said.has(finding.say)) return false;
  session.said.add(finding.say);
  createRobotOffer({
    personId: session.personId,
    tier: TASK_TIER,
    text: finding.say,
    nonPersonalLine: TASK_NON_PERSONAL_LINE,
    provenance: TASK_PROVENANCE,
    now: new Date(now),
  });
  return true;
}

/** Test seam: forget every task, as a restart would. */
export function __resetTasksForTests(): void {
  sessions.clear();
}
