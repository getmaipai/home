// REMIND-OTHER: an adult reminds another household member; a child cannot, and only the sender's Undo takes it back.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, scheduledJobs } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { runPlugin } from "@/lib/plugins";
import { runDueJobs } from "@/lib/scheduler";
import { runUndo } from "@/lib/toolUndo";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import type { PersonRow } from "@/types";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import type { TurnState } from "@/lib/turnMachine/contract";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  registerPackageNotificationTypes({ id: "remind", notifications: [{ id: "remind.due", level: "time_sensitive", audience: "person", template: "Reminder: {task}", configurable: true, default_channels: ["in_app"] }] });
});

const jobs = () => db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "reminders.fire")).all();
async function remind(actor: PersonRow, forName: string, expression = "remind me in 5 minutes to feed the fish") {
  const run = await runPlugin("remind", actor, { expression, for: forName });
  if (!run.ok) throw new Error(run.error);
  return run.value;
}

test("the job is the recipient's, carries the sender, and the alert names them", async () => {
  const other = people.child;
  const value = await remind(people.owner, other.displayName);
  expect(value.reply?.text).toContain(`I'll remind ${other.displayName}`);
  expect(jobs()).toHaveLength(1);
  expect(jobs()[0]!.personId).toBe(other.id);
  expect(JSON.parse(jobs()[0]!.inputs).from).toBe(people.owner.id);
  await runDueJobs(async () => ({ ok: true as const, value: undefined }) as never, new Date(Date.parse(jobs()[0]!.nextRunAt) + 1000));
  const sent = db.select().from(notificationDeliveries).all();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.recipientId).toBe(other.id);
  expect(JSON.stringify(sent[0])).toContain(`(${people.owner.displayName})`);
});

test("a child cannot remind someone else", async () => {
  const value = await remind(people.child, people.owner.displayName);
  expect(value.reply?.text).toContain("Only an adult");
  expect(jobs()).toHaveLength(0);
});

test("an unknown name saves nothing and says so", async () => {
  const value = await remind(people.owner, "Juniper Nobody");
  expect(value.reply?.text).toContain("I don't know anyone called");
  expect(jobs()).toHaveLength(0);
});

test("the sender's Undo cancels it", async () => {
  const value = await remind(people.owner, people.child.displayName);
  const id = (value.data as { undo_id?: string }).undo_id!;
  await runUndo(people.owner, id);
  expect(jobs()[0]!.status).toBe("cancelled");
});

test("a reminder for someone else asks first; a reminder for yourself does not", async () => {
  const name = people.child.displayName;
  const state = (utterance: string) => ({ actor: people.owner, surface: "chat", speakerEvidence: undefined, context: [], crisis: false, temporary: false, utterance }) as unknown as TurnState;
  const ask = (target: string) => policyNode(state(`remind ${target} in 5 minutes to feed the fish`), { calls: [{ id: target, tool: "remind", args: { expression: "in 5 minutes to feed the fish", for: target } }] }, new AbortController().signal);
  expect((await ask(name)).output.entries[0]?.decision).toMatchObject({ allow: false, reason: "confirm_needed", ask: { prompt: `Set a reminder for ${name}?` } });
  expect((await ask("me")).output.entries[0]?.decision).toEqual({ allow: true });
});
