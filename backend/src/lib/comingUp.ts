import { and, eq, inArray } from "drizzle-orm";
import { queueNextReminder, reminderInputsOf } from "@/lib/repeatReminders";
import { db } from "@/db";
import { scheduledJobs } from "@/db/schema";
import type { PersonRow } from "@/types";
import { JOB_KINDS, parseInputs } from "@/lib/comingUpList";
export { listComingUp, type ComingUpKind, type ComingUpRow } from "@/lib/comingUpList";
import { cancelJob, scheduleCoreJob } from "@/lib/scheduler";
import { getSettingValueForPerson } from "@/lib/settings";
import { refusal } from "@/lib/result";

export function createTimer(actor: PersonRow, input: { label: string; minutes: number }) {
  const label = input.label.trim();
  if (!label || !Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > 1440) {
    return refusal(400, "coming_up_timer_invalid");
  }

  const totalSeconds = input.minutes * 60;
  const dueAt = new Date(Date.now() + totalSeconds * 1000).toISOString();
  const scheduled = scheduleCoreJob(actor, "timers.fire", dueAt, {
    label,
    total_seconds: totalSeconds,
  });

  return scheduled.ok ? { ok: true as const, value: { id: scheduled.value.id } } : scheduled;
}

export function extendTimer(actor: PersonRow, id: string) {
  const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get();
  if (!row || row.personId !== actor.id || row.kind !== "core" || row.job !== "timers.fire") {
    return refusal(row ? 403 as const : 404 as const, "coming_up_timer_missing");
  }
  if (row.status !== "pending") {
    return refusal(400, "coming_up_timer_not_pending");
  }

  const inputs = parseInputs(row.inputs);
  const totalSeconds = typeof inputs.total_seconds === "number"
    ? inputs.total_seconds + 60
    : Math.max(60, Math.ceil((Date.parse(row.nextRunAt) - Date.now()) / 1000) + 60);
  const nextRunAt = new Date(Date.parse(row.nextRunAt) + 60_000).toISOString();

  db.update(scheduledJobs).set({
    nextRunAt,
    when: nextRunAt,
    inputs: JSON.stringify({ ...inputs, total_seconds: totalSeconds }),
  }).where(and(
    eq(scheduledJobs.id, id),
    eq(scheduledJobs.personId, actor.id),
    eq(scheduledJobs.status, "pending"),
  )).run();

  return { ok: true as const, value: { id, at: nextRunAt, total_seconds: totalSeconds } };
}

export function doneComingUp(actor: PersonRow, id: string) {
  const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get();
  if (!row || row.personId !== actor.id || row.kind !== "core" || !(JOB_KINDS as readonly string[]).includes(row.job)) {
    return refusal(row ? 403 as const : 404 as const, "coming_up_item_missing");
  }

  const series = row.job === "reminders.fire" ? reminderInputsOf(row).taskId : undefined;
  if (series && row.status === "pending") {
    db.update(scheduledJobs).set({ status: "done", lastRunAt: new Date().toISOString() }).where(eq(scheduledJobs.id, id)).run();
    queueNextReminder(series, new Date(Math.max(Date.now(), Date.parse(row.nextRunAt))));
    return { ok: true as const, value: true };
  }
  const cancelled = cancelJob(actor, id);
  if (!cancelled.ok) return cancelled;
  return { ok: true as const, value: true };
}

function tomorrowMorning(timeZone: string) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);
  const part = (key: string) => Number(parts.find((item) => item.type === key)?.value);
  const localTomorrow = new Date(Date.UTC(part("year"), part("month") - 1, part("day") + 1, 8));
  const offsetName = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(localTomorrow)
    .find((item) => item.type === "timeZoneName")?.value ?? "GMT+00:00";
  const match = offsetName.match(/GMT([+-])(\d{2}):(\d{2})/);
  const offset = match
    ? (match[1] === "+" ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3]))
    : 0;
  return new Date(localTomorrow.getTime() - offset * 60_000);
}

export function snoozeComingUp(actor: PersonRow, id: string, input: { minutes?: number; until?: "tomorrow_morning" }) {
  const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get();
  if (!row || row.personId !== actor.id || row.kind !== "core" || !(JOB_KINDS as readonly string[]).includes(row.job)) {
    return refusal(row ? 403 as const : 404 as const, "coming_up_item_missing");
  }

  const firedAlarm = row.job === "alarms.fire" && row.status === "done";
  if (row.status !== "pending" && !firedAlarm) {
    return refusal(400, "coming_up_item_not_pending");
  }

  const next = input.minutes
    ? new Date(Date.now() + input.minutes * 60_000)
    : tomorrowMorning(getPersonTimeZone(actor.id));

  db.update(scheduledJobs).set({
    nextRunAt: next.toISOString(),
    when: next.toISOString(),
    status: "pending",
    ...(firedAlarm ? { lastRunAt: null } : {}),
  }).where(and(
    eq(scheduledJobs.id, id),
    eq(scheduledJobs.personId, actor.id),
    eq(scheduledJobs.status, row.status),
  )).run();

  return { ok: true as const, value: true };
}

function getPersonTimeZone(personId: string) {
  const zone = getSettingValueForPerson(personId, "time.time_zone");
  return typeof zone === "string" && zone
    ? zone
    : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
