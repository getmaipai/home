// SCHED-02 app side: a scheduled message a person writes themselves ("kind: turn"). The hub runs it as that person with nobody present,
// so it only runs on a model marked for unattended turns (executor.ts). Own rows only; nothing here logs a person or the text (rule 6a).
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { scheduledTasks } from "@/db/schema";
import { ScheduledTask } from "@maipai/spec/gen/ts/scheduled-task.js";
import { validateScheduledTask } from "@maipai/spec/records/ts/validate.js";
import { checkFolderFor } from "@/lib/chatFolders";
import { nextHlc } from "@/lib/hlc";
import { newScheduledTaskId } from "@/lib/id";
import { scheduleActor, type SchedulePerson } from "./guard";
import { nextRunOf, queueHubRun } from "./executor";
import { defaultZone, recordOf, type TaskRow } from "./store";

export const TURN_TEXT_MAX = 500;

export type TurnScheduleInput = { person: SchedulePerson; text: string; onceAt?: string; time?: string; days?: number[]; zone?: string; folderId?: string; now?: Date };
export type TurnScheduleView = { id: string; text: string; once_at: string | null; time: string | null; days: number[] | null; zone: string | null; state: string; next_run: string | null; folder_id: string | null };
export type TurnScheduleResult = { ok: true; task: TurnScheduleView } | { ok: false; reason: "not_allowed" | "invalid"; text: string };

function viewOf(row: TaskRow, now: Date): TurnScheduleView {
  return {
    id: row.id, text: (JSON.parse(row.what) as { text: string }).text, once_at: row.onceAt, time: row.time,
    days: row.days === null ? null : (JSON.parse(row.days) as number[]), zone: row.onceAt === null ? row.zone : null,
    state: row.state, next_run: row.state === "active" ? (nextRunOf(row, now)?.toISOString() ?? null) : null, folder_id: row.folderId,
  };
}

export function createTurnSchedule(input: TurnScheduleInput): TurnScheduleResult {
  const invalid = (text: string): TurnScheduleResult => ({ ok: false, reason: "invalid", text });
  if (!scheduleActor(input.person)) return { ok: false, reason: "not_allowed", text: "Only an adult can schedule a task. Ask an adult in your household to set it up." };
  const text = input.text.trim();
  if (!text) return invalid("Say what it should do.");
  if (text.length > TURN_TEXT_MAX) return invalid(`Keep it under ${TURN_TEXT_MAX} characters.`);
  // PROJECT-DELIVERY-01: only one of the person's own projects; anyone else's, or a deleted one, is refused.
  let folderId: string | null = null;
  if (input.folderId !== undefined) {
    const checked = checkFolderFor(input.person.id!, input.folderId);
    if (!checked.ok) return invalid("Pick one of your own projects, or none.");
    folderId = checked.value;
  }
  const now = input.now ?? new Date();
  const once = input.onceAt !== undefined;
  if (once && (Number.isNaN(Date.parse(input.onceAt!)) || Date.parse(input.onceAt!) <= now.getTime())) return invalid("That time has already passed. Pick a time later than now.");
  if (!once && (input.time === undefined || input.days === undefined)) return invalid("Pick a time and the days to run it, or one date and time.");
  const zone = input.zone ?? defaultZone(input.person.id!);
  const stamp = now.toISOString();
  const row: TaskRow = {
    id: newScheduledTaskId(), person: input.person.id!, kind: "turn", executor: "hub",
    onceAt: once ? new Date(input.onceAt!).toISOString() : null, time: once ? null : input.time!, days: once ? null : JSON.stringify(input.days!), zone,
    what: JSON.stringify({ targets: [], text }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null,
    provenance: "app", createdAt: stamp, updatedAt: stamp, hlc: nextHlc(), deletedAt: null, folderId,
  };
  const parsed = ScheduledTask.safeParse(recordOf(row));
  if (!parsed.success || validateScheduledTask(parsed.data).length > 0) return invalid("I could not save that task. Check the time and try again.");
  db.insert(scheduledTasks).values(row).run();
  queueHubRun(row, now);
  return { ok: true, task: viewOf(row, now) };
}

const ownLive = (personId: string) => and(eq(scheduledTasks.person, personId), eq(scheduledTasks.kind, "turn"), isNull(scheduledTasks.deletedAt));

export function listTurnSchedules(personId: string, now: Date = new Date()): TurnScheduleView[] {
  return db.select().from(scheduledTasks).where(ownLive(personId)).all().map((row) => viewOf(row, now));
}

export function cancelTurnSchedule(personId: string, taskId: string, now: Date = new Date()): boolean {
  const row = db.select().from(scheduledTasks).where(and(ownLive(personId), eq(scheduledTasks.id, taskId))).get();
  if (!row) return false;
  const stamp = now.toISOString();
  db.update(scheduledTasks).set({ deletedAt: stamp, enabled: false, updatedAt: stamp, hlc: nextHlc() }).where(eq(scheduledTasks.id, taskId)).run();
  return true;
}
