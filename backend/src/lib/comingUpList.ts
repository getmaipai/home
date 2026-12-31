// The read half of comingUp.ts: a leaf that only reads the job rows, so a turn step can ask what is running without loading the scheduler.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { scheduledJobs } from "@/db/schema";
import type { PersonRow } from "@/types";

export const JOB_KINDS = ["alarms.fire", "reminders.fire", "timers.fire"] as const;

export type ComingUpKind = "alarm" | "reminder" | "timer";
export type ComingUpRow = {
  id: string;
  kind: ComingUpKind;
  text: string;
  at: string;
  total_seconds?: number;
};

export function parseInputs(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // Old or malformed jobs still appear, without their optional text fields.
    return {};
  }
}

function kindForJob(job: string): ComingUpKind {
  if (job === "alarms.fire") return "alarm";
  if (job === "timers.fire") return "timer";
  return "reminder";
}

function timerDuration(inputs: Record<string, unknown>, createdAt: string, nextRunAt: string) {
  if (typeof inputs.total_seconds === "number") return inputs.total_seconds;
  return Math.max(1, Math.ceil((Date.parse(nextRunAt) - Date.parse(createdAt)) / 1000));
}

export function listComingUp(actor: PersonRow): ComingUpRow[] {
  const rows = db.select().from(scheduledJobs).where(and(
    eq(scheduledJobs.personId, actor.id),
    eq(scheduledJobs.kind, "core"),
    eq(scheduledJobs.status, "pending"),
    inArray(scheduledJobs.job, [...JOB_KINDS]),
  )).all();

  return rows.flatMap((row) => {
    const inputs = parseInputs(row.inputs);
    const kind = kindForJob(row.job);

    // Alarm records have their own list; only chat-created one-time alarms belong here.
    if (typeof inputs.alarmId === "string") return [];

    const textKey = kind === "timer" ? "label" : "task";
    const text = typeof inputs[textKey] === "string" ? inputs[textKey] as string : "";
    const totalSeconds = kind === "timer"
      ? timerDuration(inputs, row.createdAt, row.nextRunAt)
      : undefined;

    return [{
      id: row.id,
      kind,
      text,
      at: row.nextRunAt,
      ...(totalSeconds === undefined ? {} : { total_seconds: totalSeconds }),
    }];
  }).sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}
