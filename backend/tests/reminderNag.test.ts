// REMIND-NAG-01: with the switch on, a reminder comes back every ten minutes until done, at most twelve times.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, scheduledJobs } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { runDueJobs, scheduleCoreJob } from "@/lib/scheduler";
import { runReminderAction } from "@/lib/reminderActions";
import { runUndo } from "@/lib/toolUndo";
import { createRepeatingReminder } from "@/lib/repeatReminders";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { runPlugin } from "@/lib/plugins";
import { commandsNode } from "@/lib/turnMachine/nodes/commands";
import { classifyTurnSignal } from "@/lib/turnSignal";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import type { TurnState } from "@/lib/turnMachine/contract";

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

test("asking for one reminder to nag turns it on for that reminder only, with the switch off", async () => {
  const run = await runPlugin("remind", people.owner, { expression: "in 5 minutes to feed the fish", until_done: true });
  expect(run.ok && run.value.reply?.text).toContain("every 10 minutes until you mark it done");
  await fireNext();
  expect(pending()).toHaveLength(1);
  await fireNext();
  expect(pending()).toHaveLength(1);
  runReminderAction(people.owner, "complete_reminder", { reminder: "feed the fish" });
  expect(pending()).toHaveLength(0);
});

test("a repeating reminder asked to nag keeps nagging on its next occurrence", async () => {
  const run = await runPlugin("remind", people.owner, { expression: "every day at 6pm to feed the fish", until_done: true });
  expect(run.ok).toBe(true);
  await fireNext();
  expect(pending()).toHaveLength(2);
  expect(pending().every((job) => JSON.parse(job.inputs).untilDone === true)).toBe(true);
});

test("a remind-me line with a second clause goes to the model, which can set the flag", async () => {
  const ask = async (utterance: string) => {
    const state = { actor: people.owner, surface: "chat", turnId: "t", conversationId: "c", temporary: false, utterance, signal: classifyTurnSignal({ text: utterance, ageBand: "adult", commandOpeners: new Set(["remind"]) }) } as unknown as TurnState;
    return (await commandsNode(state, { utterance }, new AbortController().signal)).output.matched;
  };
  expect(await ask("remind me in 5 minutes to feed the fish and keep nagging me until it's done")).toBe(false);
  expect(await ask("remind me in 5 minutes to feed the fish. Keep nagging me")).toBe(false);
  expect(jobs()).toHaveLength(0);
  expect(await ask("remind me in 5 minutes to call Nadia and Oliver")).toBe(true);
});

// REMIND-NAG-03: "keep nagging me" about a reminder that already exists.
test("the call from chat turns it on for the existing reminder, and Undo turns it off", async () => {
  make();
  const result = await runPlugin("remind", people.owner, { action: "edit_reminder", expression: "keep nagging me about the pills", reminder: "pills", until_done: true });
  expect(result.ok).toBe(true);
  expect(jobs()).toHaveLength(1);
  expect(JSON.parse(pending()[0]!.inputs).untilDone).toBe(true);
  const undoId = (result as unknown as { value: { data: { undo_id: string } } }).value.data.undo_id;
  expect(runUndo(people.owner, undoId)).toMatchObject({ ok: true });
  expect(JSON.parse(pending()[0]!.inputs).untilDone).toBeUndefined();
});

test("the chat call to nag an existing reminder asks first, naming it; words that match nothing write nothing and ask nothing", async () => {
  make();
  expect(setHouseholdSettingValue("tools.assist.widened", true).ok).toBe(true); // only the wider schema has `action`
  const state = { actor: people.owner, surface: "chat", speakerEvidence: undefined, context: [], crisis: false, temporary: false, utterance: "keep nagging me about the pills and the dentist" } as unknown as TurnState;
  const ask = (reminder: string) => policyNode(state, { calls: [{ id: reminder, tool: "remind", args: { action: "edit_reminder", expression: "pills", reminder, until_done: true } }] }, new AbortController().signal);
  expect((await ask("pills")).output.entries[0]?.decision).toMatchObject({ allow: false, reason: "confirm_needed", ask: { prompt: 'Keep reminding you about "take pills" until it is done?' } });
  expect((await ask("dentist")).output.entries[0]?.decision).toMatchObject({ allow: true });
});
