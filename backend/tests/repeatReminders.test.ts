// REMIND-REPEAT-01: a repeating reminder is one record and one waiting occurrence at a time.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { scheduledJobs, scheduledTasks } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { createRepeatingReminder, reminderInputsOf } from "@/lib/repeatReminders";
import { parseRepeatingReminder } from "@/lib/reminderParsing";
import { pendingReminders, restoreReminder, runReminderAction } from "@/lib/reminderActions";
import { doneComingUp } from "@/lib/comingUp";
import { listOwnSchedules } from "@/lib/schedules/store";
import { runPlugin } from "@/lib/plugins";
import { nextOccurrence, runDueJobs } from "@/lib/scheduler";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
});

const NOW = new Date(2026, 9, 1, 12, 0, 0);
const rule = { time: "18:00", days: [2], zone: "America/New_York" };
const series = () => db.select().from(scheduledTasks).get()!;
const waiting = () => pendingReminders(people.owner);
const make = () => createRepeatingReminder(people.owner.id, "take the bins out", rule)!;

describe("parsing", () => {
  test.each([
    ["every Tuesday at 6pm to take the bins out", [2], "take the bins out"],
    ["daily at 8am to take pills", [1, 2, 3, 4, 5, 6, 7], "take pills"],
    ["at 8am daily to take pills", [1, 2, 3, 4, 5, 6, 7], "take pills"],
    ["every morning at 8 to feed the cat", [1, 2, 3, 4, 5, 6, 7], "feed the cat"],
    ["on weekdays at 7am to pack lunch", [1, 2, 3, 4, 5], "pack lunch"],
    ["every Monday and Friday at 9am to water the plants", [1, 5], "water the plants"],
  ])("%s", (text, days, task) => {
    const parsed = parseRepeatingReminder(text as string, NOW)!;
    expect(parsed.days).toEqual(days as number[]);
    expect(parsed.task).toBe(task as string);
  });
  test("words that only mention a day or daily are one-time", () => {
    for (const text of ["at 6 to buy the daily paper", "on Friday at 6 to call Nadia", "at 6 to check every window"]) expect(parseRepeatingReminder(text, NOW)).toBeNull();
  });
  test("monthly and every-other are refused, not made one-time", () => {
    for (const text of ["every month at 9 to pay rent", "every other Tuesday at 6 to take the bins out"]) expect(() => parseRepeatingReminder(text, NOW)).toThrow("named days");
  });
});

test("firing queues the next one a week on, and it stays listed", async () => {
  const made = make();
  await runDueJobs(async () => ({ ok: true as const, value: undefined }) as never, new Date(made.at.getTime() + 1000));
  expect(waiting()).toHaveLength(1);
  expect(waiting()[0]!.nextRunAt).toBe(nextOccurrence({ ...rule, after: new Date(made.at.getTime() + 1000) })!.toISOString());
  expect(listOwnSchedules(people.owner.id)).toEqual([]);
});

test("done before it is due still leaves the next one", () => {
  const made = make();
  expect(runReminderAction(people.owner, "complete_reminder", { reminder: "take the bins out" }).reply).toStartWith("Marked done");
  expect(waiting()).toHaveLength(1);
  expect(waiting()[0]!.id).not.toBe(made.jobId);
  expect(Date.parse(waiting()[0]!.nextRunAt)).toBeGreaterThan(made.at.getTime());
});

test("Done in Coming up closes only this occurrence", () => {
  const made = make();
  expect(doneComingUp(people.owner as never, made.jobId).ok).toBe(true);
  expect(waiting()).toHaveLength(1);
  expect(series().deletedAt).toBeNull();
});

test("delete ends the series, and undo brings it back", () => {
  const made = make();
  runReminderAction(people.owner, "delete_reminder", { reminder: "take the bins out" });
  expect(waiting()).toHaveLength(0);
  expect(series().deletedAt).not.toBeNull();
  expect(restoreReminder(people.owner, made.jobId)).toBe(true);
  expect(series().deletedAt).toBeNull();
  expect(waiting().map((job) => reminderInputsOf(job).taskId)).toEqual([series().id]);
});

test("a new time moves every later one", () => {
  make();
  runReminderAction(people.owner, "edit_reminder", { reminder: "take the bins out", when: "at 9pm" });
  expect(series().time).toBe("21:00");
  expect(db.select().from(scheduledJobs).all().filter((job) => job.status === "pending")).toHaveLength(1);
});

test("saying it through the remind tool makes a series and says when", async () => {
  const run = await runPlugin("remind", people.owner, { expression: "every Tuesday at 6pm to take the bins out", action: "" });
  expect(run.ok && JSON.stringify(run.value)).toContain('"cadence":"Tue"');
  expect(series().kind).toBe("remind");
  expect(waiting()).toHaveLength(1);
});
