// Pause all: one person switch stops what nobody asked for (routines, briefs, unprompted notices); reminders still arrive.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, scheduledJobs, scheduledTasks } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { setValue } from "@/lib/settings";
import { trigger } from "@/lib/notifications";
import { morningNoteChecks } from "@/lib/accounts/morningNote";
import { fireHubTurnTask } from "@/lib/schedules/executor";
import { createTurnSchedule, runTurnScheduleNow } from "@/lib/schedules/turnSchedules";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";

let people: ReturnType<typeof createBenchPeople>;
const set = (key: string, value: unknown) => expect(setValue(people.owner, `person:${people.owner.id}`, key, value).ok).toBe(true);
const jobs = () => db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "schedules.device.fire")).all();
const sent = (typeId: string) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, typeId)).all().length;
let ran = 0;
const deps = { allowsBackground: () => true, runTurn: async () => { ran++; return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; } };
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  ran = 0;
});

const routine = () => {
  const made = createTurnSchedule({ person: people.owner, text: "Tell me the news", time: "08:00", days: [1, 2, 3, 4, 5, 6, 7] });
  if (!made.ok) throw new Error(made.text);
  return made.task.id;
};

describe("pause all", () => {
  test("a routine runs no turn and still has its next run", async () => {
    routine();
    set("proactive.paused", true);
    await fireHubTurnTask(jobs()[0]!, deps);
    expect(ran).toBe(0);
    expect(jobs()).toHaveLength(2);
  });
  test("Run now still runs, since it was asked for", async () => {
    const id = routine();
    set("proactive.paused", true);
    expect(runTurnScheduleNow(people.owner.id, id).ok).toBe(true);
    await fireHubTurnTask(jobs().at(-1)!, deps);
    expect(ran).toBe(1);
  });
  test("a one-time message that falls inside a pause is failed and told, not lost", async () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect(createTurnSchedule({ person: people.owner, text: "Say hello", onceAt: at }).ok).toBe(true);
    set("proactive.paused", true);
    await fireHubTurnTask(jobs()[0]!, { ...deps, now: () => new Date(at) });
    expect(ran).toBe(0);
    expect(db.select().from(scheduledTasks).get()!.state).toBe("failed");
    expect(sent("task.failed")).toBe(1);
  });
  test("there is no morning note to check, a notice about something asked for still arrives, an unasked notice does not", async () => {
    set("brief.morning.enabled", true);
    const marked = { allowsBackground: () => true };
    expect(morningNoteChecks(marked).map((check) => check.personId)).toContain(people.owner.id);
    set("proactive.paused", true);
    expect(morningNoteChecks(marked).map((check) => check.personId)).not.toContain(people.owner.id);
    await trigger("task.failed", {}, { personId: people.owner.id });
    await trigger("task.finished", {}, { personId: people.owner.id });
    expect(sent("task.failed")).toBe(1);
    expect(sent("task.finished")).toBe(0);
  });
});
