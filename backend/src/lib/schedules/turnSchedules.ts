// SCHED-02 app side: a scheduled message a person writes themselves ("kind: turn"). The hub runs it as that person with nobody present,
// so it only runs on a model marked for unattended turns (executor.ts). Own rows only; nothing here logs a person or the text (rule 6a).
import { carriedCompanionId } from "@/lib/taskCompanion";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people, scheduledJobs, scheduledTasks } from "@/db/schema";
import { ScheduledTask } from "@maipai/spec/gen/ts/scheduled-task.js";
import { validateScheduledTask } from "@maipai/spec/records/ts/validate.js";
import { checkFolderFor } from "@/lib/chatFolders";
import { skillsAvailableTo } from "@/lib/runtimeSkills";
import { nextHlc } from "@/lib/hlc";
import { newScheduledTaskId } from "@/lib/id";
import { newJobId } from "@/lib/id";
import { scheduleActor, type SchedulePerson } from "./guard";
import { HUB_FIRE_JOB, nextRunOf, queueHubRun } from "./executor";
import { defaultZone, recordOf, type TaskRow } from "./store";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";
import { revokeGrantsForTask } from "@/lib/taskGrants";

export const TURN_TEXT_MAX = 500;

export type TurnScheduleInput = { person: SchedulePerson; text: string; onceAt?: string; time?: string; days?: number[]; zone?: string; folderId?: string; companionId?: string | null; skillId?: string; alwaysNotify?: boolean; now?: Date };
/** What a change may touch: the words, or the time it runs. Anything left out keeps what the task already had. */
export type TurnSchedulePatch = { text?: string; time?: string; days?: number[]; onceAt?: string; alwaysNotify?: boolean };
export type TurnScheduleView = { id: string; text: string; once_at: string | null; time: string | null; days: number[] | null; zone: string | null; state: string; next_run: string | null; folder_id: string | null; companion_id: string | null; always_notify: boolean; last_run_at: string | null; last_outcome: string | null; skill_id: string | null };
export type TurnScheduleResult = { ok: true; task: TurnScheduleView } | { ok: false; reason: "not_allowed" | "invalid"; text: string };

function viewOf(row: TaskRow, now: Date): TurnScheduleView {
  return {
    id: row.id, text: (JSON.parse(row.what) as { text: string }).text, once_at: row.onceAt, time: row.time,
    days: row.days === null ? null : (JSON.parse(row.days) as number[]), zone: row.onceAt === null ? row.zone : null,
    state: row.state, next_run: row.state === "active" ? (nextRunOf(row, now)?.toISOString() ?? null) : null, folder_id: row.folderId, companion_id: row.companionId && LIVE_PERSONA_IDS.has(row.companionId) ? row.companionId : null,
    always_notify: row.alwaysNotify, last_run_at: row.lastRunAt, last_outcome: row.lastOutcome, skill_id: row.skillId,
  };
}

/** The rules every scheduled message goes through, whether it is made or changed: the words, then either one date and time or a time and days. */
function checkFields(input: { text?: string; onceAt?: string; time?: string; days?: number[] }, now: Date, allowPastOnce: boolean): { ok: true; text: string; onceAt: string | null; time: string | null; days: number[] | null } | { ok: false; reason: "invalid"; text: string } {
  const invalid = (text: string) => ({ ok: false as const, reason: "invalid" as const, text });
  const text = (input.text ?? "").trim();
  if (!text) return invalid("Say what it should do.");
  if (text.length > TURN_TEXT_MAX) return invalid(`Keep it under ${TURN_TEXT_MAX} characters.`);
  const once = input.onceAt !== undefined;
  const at = once ? Date.parse(input.onceAt!) : Number.NaN;
  if (once && (Number.isNaN(at) || (!allowPastOnce && at <= now.getTime()))) return invalid("That time has already passed. Pick a time later than now.");
  if (input.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) return invalid("Give the time as hours and minutes, like 18:30.");
  if (!once && (input.time === undefined || input.days === undefined)) return invalid("Pick a time and the days to run it, or one date and time.");
  return { ok: true, text, onceAt: once ? new Date(at).toISOString() : null, time: once ? null : input.time!, days: once ? null : input.days! };
}

export function createTurnSchedule(input: TurnScheduleInput): TurnScheduleResult {
  const invalid = (text: string): TurnScheduleResult => ({ ok: false, reason: "invalid", text });
  if (!scheduleActor(input.person)) return { ok: false, reason: "not_allowed", text: "Only an adult can schedule a task. Ask an adult in your household to set it up." };
  const now = input.now ?? new Date();
  const checked = checkFields(input, now, false);
  if (!checked.ok) return checked;
  // PROJECT-DELIVERY-01: only one of the person's own projects; anyone else's, or a deleted one, is refused.
  let folderId: string | null = null;
  if (input.folderId !== undefined) {
    const folder = checkFolderFor(input.person.id!, input.folderId);
    if (!folder.ok) return invalid("Pick one of your own projects, or none.");
    folderId = folder.value;
  }
  const skill = checkSkill(input.person.id!, input.skillId ?? null);
  if (!skill.ok) return invalid(skill.text);
  const zone = input.zone ?? defaultZone(input.person.id!);
  const stamp = now.toISOString();
  const row: TaskRow = {
    id: newScheduledTaskId(), person: input.person.id!, kind: "turn", executor: "hub",
    onceAt: checked.onceAt, time: checked.time, days: checked.days === null ? null : JSON.stringify(checked.days), zone,
    what: JSON.stringify({ targets: [], text: checked.text }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null,
    provenance: "app", createdAt: stamp, updatedAt: stamp, hlc: nextHlc(), deletedAt: null, folderId, companionId: carriedCompanionId(input.person.id!, input.companionId),
    skillId: skill.value, alwaysNotify: input.alwaysNotify === true, lastResultHash: null, lastResultText: null, lastRunAt: null, lastOutcome: null,
  };
  const parsed = ScheduledTask.safeParse(recordOf(row));
  if (!parsed.success || validateScheduledTask(parsed.data).length > 0) return invalid("I could not save that task. Check the time and try again.");
  db.insert(scheduledTasks).values(row).run();
  if (!stored(row)) return notConfirmed();
  queueHubRun(row, now);
  return { ok: true, task: viewOf(row, now) };
}

// A write is confirmed only after the row is read back (lib/writeReadBack.ts), and no run is queued for one that did not take.
const notConfirmed = (): TurnScheduleResult => ({ ok: false, reason: "invalid", text: "I could not confirm the task was saved. Check Scheduled, then try again." });
function stored(want: TaskRow): boolean {
  const row = db.select().from(scheduledTasks).where(eq(scheduledTasks.id, want.id)).get();
  return !!row && row.what === want.what && row.onceAt === want.onceAt && row.time === want.time && row.days === want.days && row.state === want.state;
}

const ownLive = (personId: string) => and(eq(scheduledTasks.person, personId), eq(scheduledTasks.kind, "turn"), isNull(scheduledTasks.deletedAt));

const ownRow = (personId: string, taskId: string): TaskRow | undefined =>
  db.select().from(scheduledTasks).where(and(ownLive(personId), eq(scheduledTasks.id, taskId))).get();

/** The person a change is made for, held to the same rule as making one: an adult who is still here. */
function actorOf(personId: string): SchedulePerson | null {
  const person = db.select().from(people).where(eq(people.id, personId)).get();
  if (!person || person.deletedAt !== null || !person.enabled) return null;
  return scheduleActor(person) ? { id: person.id, role: person.role } : null;
}

/** No pending run of this task is left behind, so a change moves the run instead of adding a second one. */
function clearPendingFires(taskId: string): void {
  for (const job of db.select().from(scheduledJobs).where(and(eq(scheduledJobs.job, HUB_FIRE_JOB), eq(scheduledJobs.status, "pending"))).all()) {
    if ((JSON.parse(job.inputs) as { taskId?: unknown }).taskId === taskId) db.update(scheduledJobs).set({ status: "cancelled" }).where(eq(scheduledJobs.id, job.id)).run();
  }
}

/** HOME-10: a routine may name only a saved skill its owner can use, the same check chat makes (skillsAvailableTo). */
function checkSkill(personId: string, skillId: string | null): { ok: true; value: string | null } | { ok: false; text: string } {
  if (skillId === null) return { ok: true, value: null };
  const person = db.select().from(people).where(eq(people.id, personId)).get();
  return person && skillsAvailableTo(person).some((skill) => skill.id === skillId) ? { ok: true, value: skillId } : { ok: false, text: "That skill is not available to you. Pick another skill, or none." };
}

/** Names, changes or clears (null) the saved skill one of the person's own scheduled messages applies. */
export function setTurnScheduleSkill(personId: string, taskId: string, skillId: string | null, now: Date = new Date()): TurnScheduleResult {
  if (!actorOf(personId)) return { ok: false, reason: "not_allowed", text: "Only an adult can change a scheduled task. Ask an adult in your household to set it up." };
  const row = ownRow(personId, taskId);
  if (!row) return { ok: false, reason: "not_allowed", text: "There is no scheduled task like that. Refresh the list and try again." };
  const skill = checkSkill(personId, skillId);
  if (!skill.ok) return { ok: false, reason: "invalid", text: skill.text };
  const stamp = now.toISOString();
  // A new skill changes how the answer reads, so the next run is delivered instead of compared with the old one ("" is "no baseline").
  const baseline = skill.value === row.skillId ? {} : { lastResultHash: null, lastResultText: "" };
  const next: TaskRow = { ...row, ...baseline, skillId: skill.value, updatedAt: stamp, hlc: nextHlc() };
  db.update(scheduledTasks).set({ ...baseline, skillId: next.skillId, updatedAt: stamp, hlc: next.hlc }).where(eq(scheduledTasks.id, taskId)).run();
  return { ok: true, task: viewOf(next, now) };
}

/** Changes one of the person's own scheduled messages, then queues its next run again. Someone else's task is refused. */
export function updateTurnSchedule(personId: string, taskId: string, patch: TurnSchedulePatch, now: Date = new Date()): TurnScheduleResult {
  if (!actorOf(personId)) return { ok: false, reason: "not_allowed", text: "Only an adult can change a scheduled task. Ask an adult in your household to set it up." };
  const row = ownRow(personId, taskId);
  if (!row) return { ok: false, reason: "not_allowed", text: "There is no scheduled task like that. Ask what you have scheduled and try again." };
  const current = JSON.parse(row.what) as { targets: string[]; text: string };
  const asOnce = patch.onceAt !== undefined || row.onceAt !== null;
  const kept = asOnce ? { onceAt: patch.onceAt ?? row.onceAt! } : { time: row.time ?? undefined, days: row.days === null ? undefined : (JSON.parse(row.days) as number[]) };
  const checked = checkFields({
    ...kept,
    ...(patch.text !== undefined ? { text: patch.text } : {}),
    ...(patch.time !== undefined ? { time: patch.time } : {}),
    ...(patch.days !== undefined ? { days: patch.days } : {}),
  }, now, asOnce && patch.onceAt === undefined);
  if (!checked.ok) return checked;
  const stamp = now.toISOString();
  const next: TaskRow = {
    ...row, onceAt: checked.onceAt, time: checked.time, days: checked.days === null ? null : JSON.stringify(checked.days), zone: row.zone ?? defaultZone(personId),
    what: JSON.stringify({ targets: current.targets, text: checked.text }), updatedAt: stamp, hlc: nextHlc(),
    alwaysNotify: patch.alwaysNotify ?? row.alwaysNotify,
  };
  const parsed = ScheduledTask.safeParse(recordOf(next));
  if (!parsed.success || validateScheduledTask(parsed.data).length > 0) return { ok: false, reason: "invalid", text: "I could not save that task. Check the time and try again." };
  db.update(scheduledTasks).set({ onceAt: next.onceAt, time: next.time, days: next.days, zone: next.zone, what: next.what, alwaysNotify: next.alwaysNotify, updatedAt: stamp, hlc: next.hlc }).where(eq(scheduledTasks.id, taskId)).run();
  if (!stored(next)) return notConfirmed();
  clearPendingFires(taskId);
  queueHubRun(next, now);
  return { ok: true, task: viewOf(next, now) };
}

/** Holds a scheduled message back (paused) or lets it run again (resumed). Resuming queues the next run at once. */
export function setTurnSchedulePaused(personId: string, taskId: string, paused: boolean, now: Date = new Date()): TurnScheduleResult {
  if (!actorOf(personId)) return { ok: false, reason: "not_allowed", text: "Only an adult can hold or run a scheduled task. Ask an adult in your household to set it up." };
  const row = ownRow(personId, taskId);
  if (!row) return { ok: false, reason: "not_allowed", text: "There is no scheduled task like that. Ask what you have scheduled and try again." };
  const stamp = now.toISOString();
  const next: TaskRow = { ...row, enabled: !paused, state: paused ? "paused" : "active", pausedReason: null, updatedAt: stamp, hlc: nextHlc() };
  db.update(scheduledTasks).set({ enabled: next.enabled, state: next.state, pausedReason: next.pausedReason, updatedAt: stamp, hlc: next.hlc }).where(eq(scheduledTasks.id, taskId)).run();
  if (!stored(next)) return notConfirmed();
  clearPendingFires(taskId);
  if (!paused) queueHubRun(next, now);
  return { ok: true, task: viewOf(next, now) };
}

export function runTurnScheduleNow(personId: string, taskId: string, now: Date = new Date()): TurnScheduleResult {
  if (!actorOf(personId)) return { ok: false, reason: "not_allowed", text: "Only an adult can run a scheduled task. Ask an adult in your household to run it." };
  const row = ownRow(personId, taskId);
  if (!row) return { ok: false, reason: "not_allowed", text: "There is no scheduled task like that. Refresh the list and try again." };
  clearPendingFires(taskId);
  db.insert(scheduledJobs).values({ id: newJobId(), kind: "core", packageId: "core", job: HUB_FIRE_JOB, personId, inputs: JSON.stringify({ taskId, asked: true }), when: now.toISOString(), recurring: false, nextRunAt: now.toISOString(), status: "pending", createdAt: now.toISOString() }).run();
  return { ok: true, task: viewOf(row, now) };
}

export type ScheduleMatch = { kind: "one"; task: TurnScheduleView } | { kind: "many"; tasks: TurnScheduleView[] } | { kind: "none" };

/** Finds one of the person's OWN scheduled messages by id, or else by a part of its words (case ignored). Nobody else's task is ever seen. */
export function findOwnTurnSchedule(personId: string, query: { id?: string; match?: string }, now: Date = new Date()): ScheduleMatch {
  const own = listTurnSchedules(personId, now);
  const byId = query.id ? own.find((task) => task.id === query.id) : undefined;
  if (byId) return { kind: "one", task: byId };
  const wanted = (query.match ?? "").trim().toLocaleLowerCase();
  if (query.id && !wanted) return { kind: "none" };
  const exact = own.filter((task) => task.text.trim().toLocaleLowerCase() === wanted);
  const hits = exact.length === 1 ? exact : own.filter((task) => task.text.toLocaleLowerCase().includes(wanted));
  return hits.length === 0 ? { kind: "none" } : hits.length === 1 ? { kind: "one", task: hits[0]! } : { kind: "many", tasks: hits };
}

export function listTurnSchedules(personId: string, now: Date = new Date()): TurnScheduleView[] {
  return db.select().from(scheduledTasks).where(ownLive(personId)).all().map((row) => viewOf(row, now));
}

/** The stop is confirmed only after the row reads back as gone. */
export function cancelTurnSchedule(personId: string, taskId: string, now: Date = new Date()): "stopped" | "not_found" | "not_saved" {
  const row = db.select().from(scheduledTasks).where(and(ownLive(personId), eq(scheduledTasks.id, taskId))).get();
  if (!row) return "not_found";
  const stamp = now.toISOString();
  db.update(scheduledTasks).set({ deletedAt: stamp, enabled: false, updatedAt: stamp, hlc: nextHlc() }).where(eq(scheduledTasks.id, taskId)).run();
  if (ownRow(personId, taskId)) return "not_saved";
  revokeGrantsForTask(taskId, now);
  clearPendingFires(taskId);
  return "stopped";
}
