// AUTO-06: a person edits or holds back their own scheduled message from chat, and the hub run follows the change.
import { beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { people, scheduledJobs, scheduledTasks } from "@/db/schema";
import { assistantVerdict, runAssistantTool } from "@/lib/assistant/tool";
import { HUB_FIRE_JOB, fireHubTurnTask } from "@/lib/schedules/executor";
import { createTurnSchedule, listTurnSchedules, setTurnSchedulePaused, updateTurnSchedule } from "@/lib/schedules/turnSchedules";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";

const SAGE = "person-sagemarlow1";
const MARLOW = "person-marlownova2";
const NOW = new Date("2026-11-06T12:00:00.000Z");
const ZONE = "America/New_York";

function person(id: string, role: "owner" | "adult" | "child"): void {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), hlc: "1:0:testnode" }).run();
}

/** The pending hub runs of one task, soonest first. */
const firesOf = (taskId: string) =>
  db.select().from(scheduledJobs)
    .where(and(eq(scheduledJobs.job, HUB_FIRE_JOB), eq(scheduledJobs.status, "pending")))
    .all()
    .filter((job) => (JSON.parse(job.inputs) as { taskId?: unknown }).taskId === taskId)
    .sort((a, b) => a.when.localeCompare(b.when));

const rowOf = (taskId: string) => db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get()!;

beforeEach(() => {
  resetDb();
  db.delete(people).run();
  person(SAGE, "owner");
  person(MARLOW, "adult");
});

describe("AUTO-06 edit and pause a scheduled message by chat", () => {
  test("an edit moves the next run and leaves exactly one pending run behind", () => {
    const made = createTurnSchedule({ person: { id: SAGE, role: "owner" }, text: "Tell me the weather", time: "07:00", days: [1], zone: ZONE, now: NOW });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const taskId = made.task.id;
    expect(made.task.next_run).not.toBeNull();
    expect(firesOf(taskId).map((job) => job.when)).toEqual([made.task.next_run!]);

    const changed = updateTurnSchedule(SAGE, taskId, { text: "Tell me the weather and the tide", time: "18:30", days: [3] }, NOW);
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.task.text).toBe("Tell me the weather and the tide");
    expect(changed.task.time).toBe("18:30");
    expect(changed.task.days).toEqual([3]);
    // The next run is the new one, and the old pending run was cancelled instead of left to fire twice.
    expect(changed.task.next_run).not.toBe(made.task.next_run);
    expect(rowOf(taskId).what).toContain("the tide");
    const jobs = db.select().from(scheduledJobs).where(eq(scheduledJobs.job, HUB_FIRE_JOB)).all();
    expect(jobs.filter((job) => job.status === "cancelled")).toHaveLength(1);
    expect(firesOf(taskId).map((job) => job.when)).toEqual([changed.task.next_run!]);
    expect(listTurnSchedules(SAGE, NOW)[0]!.next_run).toBe(changed.task.next_run);
  });

  test("pausing holds the message back and resuming queues the next run again", async () => {
    const made = createTurnSchedule({ person: { id: SAGE, role: "owner" }, text: "Read my mail", time: "08:00", days: [2, 4], zone: ZONE, now: NOW });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const taskId = made.task.id;

    const held = setTurnSchedulePaused(SAGE, taskId, true, NOW);
    expect(held.ok).toBe(true);
    if (!held.ok) return;
    expect(held.task.state).toBe("paused");
    expect(held.task.next_run).toBeNull();
    expect(rowOf(taskId).state).toBe("paused");
    expect(firesOf(taskId)).toHaveLength(0);

    // A paused task runs nothing at all, even when a job for it is in hand.
    const ran: string[] = [];
    const jobId = `job-paused-${taskId}`;
    db.insert(scheduledJobs).values({
      id: jobId, kind: "core", packageId: "core", job: HUB_FIRE_JOB, personId: SAGE, inputs: JSON.stringify({ taskId }),
      when: NOW.toISOString(), recurring: false, nextRunAt: NOW.toISOString(), status: "pending", createdAt: NOW.toISOString(),
    }).run();
    await fireHubTurnTask(db.select().from(scheduledJobs).where(eq(scheduledJobs.id, jobId)).get()!, {
      now: () => NOW, allowsBackground: () => true,
      runTurn: async (_actor, _surface, text) => { ran.push(text); return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; },
    });
    expect(ran).toEqual([]);

    const resumed = setTurnSchedulePaused(SAGE, taskId, false, NOW);
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.task.state).toBe("active");
    expect(rowOf(taskId).enabled).toBe(true);
    // Resuming puts the next run on the job table straight away.
    expect(firesOf(taskId).map((job) => job.when)).toEqual([resumed.task.next_run!]);

    await fireHubTurnTask(db.select().from(scheduledJobs).where(eq(scheduledJobs.id, jobId)).get()!, {
      now: () => new Date("2026-11-09T12:00:00.000Z"), allowsBackground: () => true,
      runTurn: async (_actor, _surface, text) => { ran.push(text); return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; },
    });
    expect(ran).toEqual(["Read my mail"]);
  });

  test("someone else's task is refused, in both directions", () => {
    const made = createTurnSchedule({ person: { id: SAGE, role: "owner" }, text: "Water the plants", onceAt: "2026-11-20T15:00:00.000Z", zone: ZONE, now: NOW });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const taskId = made.task.id;

    const other = updateTurnSchedule(MARLOW, taskId, { text: "Water the ferns" }, NOW);
    expect(other).toMatchObject({ ok: false, reason: "not_allowed" });
    const heldOther = setTurnSchedulePaused(MARLOW, taskId, true, NOW);
    expect(heldOther).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(rowOf(taskId).what).toContain("Water the plants");

    const mine = updateTurnSchedule(SAGE, taskId, { text: "Water the ferns" }, NOW);
    expect(mine.ok).toBe(true);
    if (!mine.ok) return;
    expect(mine.task.text).toBe("Water the ferns");
    expect(mine.task.once_at).toBe("2026-11-20T15:00:00.000Z");
  });

  test("a child is refused the gate and the shared functions", async () => {
    person("person-novakid3", "child");
    const kid = "person-novakid3";
    const made = createTurnSchedule({ person: { id: SAGE, role: "owner" }, text: "Count my steps", time: "20:00", days: [5], zone: ZONE, now: NOW });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const taskId = made.task.id;

    expect(assistantVerdict({ actor: db.select().from(people).where(eq(people.id, kid)).get()!, args: { action: "task_update", id: taskId }, tainted: false, adult: false, sources: [] }).allow).toBe(false);
    expect(updateTurnSchedule(kid, taskId, { text: "Count my steps twice" }, NOW)).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(setTurnSchedulePaused(kid, taskId, true, NOW)).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(rowOf(taskId).what).toContain("Count my steps");

    const call = await runAssistantTool({ actor: db.select().from(people).where(eq(people.id, SAGE)).get()!, args: { action: "task_pause", id: taskId, paused: true }, callId: "c1" });
    expect(call.status).toBe("succeeded");
    expect(call.result?.reply?.text).toContain("Held");
  });
});