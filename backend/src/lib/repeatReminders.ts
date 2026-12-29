// REMIND-REPEAT-01: a repeating reminder is one `scheduled_tasks` record of kind `remind`; each occurrence is an ordinary
// `reminders.fire` job that names it (`inputs.taskId`), so list, snooze, done and Coming up work on it unchanged.
import { and, eq, isNull, like } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, scheduledJobs, scheduledTasks } from "@/db/schema";
import { ScheduledTask } from "@maipai/spec/gen/ts/scheduled-task.js";
import { validateScheduledTask } from "@maipai/spec/records/ts/validate.js";
import { nextHlc } from "@/lib/hlc";
import { newJobId, newScheduledTaskId } from "@/lib/id";
import { nextOccurrence, type JobRow } from "@/lib/scheduler";
import { recordOf, type TaskRow } from "@/lib/schedules/store";

export type RepeatRule = { time: string; days: number[]; zone: string };
/** `untilDone` is a reminder asked to keep coming back, whatever the person's switch says; `nag` is set once it is coming back. */
type ReminderInputs = { task?: string; taskId?: string; nag?: { left: number }; from?: string; untilDone?: boolean };

export const reminderInputsOf = (job: Pick<JobRow, "inputs">): ReminderInputs => {
  try { return JSON.parse(job.inputs) as ReminderInputs; } catch { return {}; }
};

const live = (taskId: string): TaskRow | undefined => db.select().from(scheduledTasks)
  .where(and(eq(scheduledTasks.id, taskId), eq(scheduledTasks.kind, "remind"), isNull(scheduledTasks.deletedAt))).get();

const pendingOf = (taskId: string): JobRow[] => db.select().from(scheduledJobs)
  .where(and(eq(scheduledJobs.job, "reminders.fire"), eq(scheduledJobs.status, "pending")))
  .all().filter((job) => reminderInputsOf(job).taskId === taskId);

function insertOccurrence(row: TaskRow, at: Date, untilDone?: boolean): string {
  const id = newJobId();
  const task = (JSON.parse(row.what) as { text?: string }).text ?? "";
  db.insert(scheduledJobs).values({
    id, kind: "core", packageId: "core", job: "reminders.fire", personId: row.person, inputs: JSON.stringify({ task, taskId: row.id, ...(untilDone ? { untilDone } : {}) }),
    when: at.toISOString(), recurring: false, nextRunAt: at.toISOString(), status: "pending", createdAt: new Date().toISOString(),
  }).run();
  return id;
}

/** Saves the record and its first occurrence. Null when the record does not pass the spec or nothing would ever fire. */
export function createRepeatingReminder(personId: string, task: string, rule: RepeatRule, now: Date = new Date(), untilDone?: boolean): { jobId: string; at: Date } | null {
  const at = nextOccurrence({ ...rule, after: now });
  if (!at) return null;
  const stamp = now.toISOString();
  const row: TaskRow = {
    id: newScheduledTaskId(), person: personId, kind: "remind", executor: "hub", onceAt: null, time: rule.time, days: JSON.stringify(rule.days), zone: rule.zone,
    what: JSON.stringify({ targets: [], text: task.slice(0, 200) }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]",
    deliverOn: null, provenance: "chat", createdAt: stamp, updatedAt: stamp, hlc: nextHlc(), deletedAt: null, folderId: null, companionId: null,
    alwaysNotify: false, lastResultHash: null, lastResultText: null, lastRunAt: null, lastOutcome: null, skillId: null,
  };
  const parsed = ScheduledTask.safeParse(recordOf(row));
  if (!parsed.success || validateScheduledTask(parsed.data).length > 0) return null;
  db.insert(scheduledTasks).values(row).run();
  return { jobId: insertOccurrence(row, at, untilDone), at };
}

/** Queues the occurrence after `after`, unless one is already waiting. Does nothing for a deleted series. */
export function queueNextReminder(taskId: string, after: Date, untilDone?: boolean): void {
  const row = live(taskId);
  if (!row || row.time === null || row.days === null || row.zone === null) return;
  // A job that is nagging about an occurrence already fired is not the next one.
  if (pendingOf(taskId).some((job) => !reminderInputsOf(job).nag)) return;
  const at = nextOccurrence({ time: row.time, days: JSON.parse(row.days) as number[], zone: row.zone, after });
  if (at) insertOccurrence(row, at, untilDone);
}

/** Deleting the reminder ends the series: the record is tombstoned and no occurrence stays waiting. */
export function endReminderSeries(taskId: string, now: Date = new Date()): void {
  const stamp = now.toISOString();
  db.update(scheduledTasks).set({ deletedAt: stamp, enabled: false, updatedAt: stamp, hlc: nextHlc() }).where(eq(scheduledTasks.id, taskId)).run();
  for (const job of pendingOf(taskId)) db.update(scheduledJobs).set({ status: "cancelled" }).where(eq(scheduledJobs.id, job.id)).run();
}

/** Undo of a delete. */
export function reviveReminderSeries(taskId: string, now: Date = new Date()): void {
  db.update(scheduledTasks).set({ deletedAt: null, enabled: true, updatedAt: now.toISOString(), hlc: nextHlc() }).where(eq(scheduledTasks.id, taskId)).run();
}

/** An edit changes every later occurrence too. */
export function updateReminderSeries(taskId: string, patch: { task?: string; time?: string }, now: Date = new Date()): void {
  const row = live(taskId);
  if (!row) return;
  db.update(scheduledTasks).set({
    ...(patch.time ? { time: patch.time } : {}),
    ...(patch.task ? { what: JSON.stringify({ targets: [], text: patch.task.slice(0, 200) }) } : {}),
    updatedAt: now.toISOString(), hlc: nextHlc(),
  }).where(eq(scheduledTasks.id, taskId)).run();
}

/** REMIND-NAG-03: turns "until it is done" on or off for a waiting reminder, and for every waiting occurrence of its series. */
export function setUntilDone(job: JobRow, on: boolean): void {
  const taskId = reminderInputsOf(job).taskId;
  for (const row of taskId ? pendingOf(taskId) : [job]) {
    const { untilDone: _old, ...rest } = reminderInputsOf(row);
    db.update(scheduledJobs).set({ inputs: JSON.stringify(on ? { ...rest, untilDone: true } : rest) }).where(eq(scheduledJobs.id, row.id)).run();
  }
}

export const NAG_TIMES = 12;
const NAG_MINUTES = 10;

/** REMIND-NAG-01: the same job fires again in ten minutes, until it has come back `NAG_TIMES` times. */
export function nagAgain(job: JobRow, left: number, now: Date = new Date()): void {
  if (left <= 0) return;
  const at = new Date(now.getTime() + NAG_MINUTES * 60_000).toISOString();
  db.update(scheduledJobs).set({ status: "pending", nextRunAt: at, when: at, inputs: JSON.stringify({ ...reminderInputsOf(job), nag: { left: left - 1 } }) })
    .where(eq(scheduledJobs.id, job.id)).run();
}

/** One key per delivered alert: while quiet hours hold one, the next fire finds the same key and adds no second hold. */
export function nagKey(job: JobRow): string {
  const sent = db.select({ id: notificationDeliveries.id }).from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.typeId, "remind.due"), like(notificationDeliveries.repeatKey, `remind-nag:${job.id}:%`))).all().length;
  return `remind-nag:${job.id}:${sent}`;
}
