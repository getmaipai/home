// REMIND-NAG-01: with the switch on, a reminder comes back every ten minutes until done, at most twelve times.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, scheduledJobs } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { runDueJobs, scheduleCoreJob } from "@/lib/scheduler";
import { runReminderAction } from "@/lib/reminderActions";
import { createRepeatingReminder } from "@/lib/repeatReminders";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import { setValue } from "@/lib/settings";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  registerPackageNotificationTypes({ id: "remind", notifications: [{ id: "remind.due", level: "time_sensitive", audience: "person", template: "Reminder: {task}", configurable: true, default_channels: ["in_app"] }] });
});

const nag = (on: boolean) => expect(setValue(people.owner, `person:${people.owner.id}`, "reminders.repeat_until_done", on).ok).toBe(true);
const jobs = () => db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "reminders.fire")).all();
const pending = () => jobs().filter((job) => job.status === "pending");
const alerts = () => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "remind.due")).all().length;
const tick = (at: number) => runDueJobs(async () => ({ ok: true as const, value: undefined }) as never, new Date(at));
const start = Date.now() + 60_000;
const make = () => scheduleCoreJob(people.owner, "reminders.fire", new Date(start).toISOString(), { task: "take pills" });
/** Fires the waiting occurrence through the real tick, whatever its due time. */
const fireNext = () => tick(Date.parse(pending()[0]!.nextRunAt) + 1000);

test("off by default: it fires once", async () => {
  make();
  await tick(start + 1000);
  expect(pending()).toHaveLength(0);
});

test("on: the same job stays pending ten minutes out, then stops after twelve repeats", async () => {
  nag(true);
  make();
  await tick(start + 1000);
  expect(pending()).toHaveLength(1);
  expect(Date.parse(pending()[0]!.nextRunAt)).toBeGreaterThan(Date.now() + 9 * 60_000);
  for (let i = 0; i < 12; i++) await fireNext();
  expect(pending()).toHaveLength(0);
  expect(jobs()).toHaveLength(1);
});

test("done stops it, and so does turning the switch off", async () => {
  nag(true);
  make();
  await tick(start + 1000);
  runReminderAction(people.owner, "complete_reminder", { reminder: "take pills" });
  expect(pending()).toHaveLength(0);
  make();
  await tick(start + 1000);
  const before = alerts();
  nag(false);
  await fireNext();
  expect(pending()).toHaveLength(0);
  expect(alerts()).toBe(before);
});

test("a repeating reminder queues one next occurrence however often this one comes back", async () => {
  nag(true);
  const made = createRepeatingReminder(people.owner.id, "bins", { time: "18:00", days: [2], zone: "America/New_York" })!;
  await tick(made.at.getTime() + 1000);
  await fireNext();
  expect(pending()).toHaveLength(2);
  runReminderAction(people.owner, "complete_reminder", { reminder: "bins" });
  expect(pending()).toHaveLength(1);
});
