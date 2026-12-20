// TRUTH-04: a one-shot reminder or alarm never fires twice after a crash.
// The scheduler claims a due row in the database BEFORE its handler runs, so a hub that stops between the handler doing its work
// and the tick recording the result leaves the row already claimed: the next start does not fire it again. Recurring jobs keep
// their current behavior (they stay pending and reschedule forward after each run).
import { describe, expect, test, beforeEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { scheduleCoreJob, runDueJobs, runTimeCriticalJobs, __resetCriticalInFlightForTests, type JobRow } from "@/lib/scheduler";
import { runPlugin, registerAllPackageNotificationTypes } from "@/lib/plugins";
import { db } from "@/db";
import { alarms, people, scheduledJobs } from "@/db/schema";
import { eq } from "drizzle-orm";

beforeEach(() => {
  resetDb();
});

async function owner() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}

const rowOf = (id: string) => db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get()!;

/** A core job that is due now (scheduleCoreJob refuses a time already past, so it is moved back after). */
function dueNow(actor: Awaited<ReturnType<typeof owner>>, job: string, recurring: boolean, inputs: Record<string, unknown> = {}): string {
  const scheduled = scheduleCoreJob(actor, job, recurring ? "every:1h" : "2099-01-01T00:00:00.000Z", inputs);
  if (!scheduled.ok) throw new Error(`setup failed: ${scheduled.error}`);
  db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();
  return scheduled.value.id;
}

describe("TRUTH-04 claim before fire", () => {
  // The hub stops between running the handler and recording the result: the handler does its work, then the process goes away, so
  // nothing after `await handler(row)` in the tick ever runs. The side effect must have happened exactly once when the tick runs
  // again as a fresh start.
  test("a one-shot job whose hub stops mid-handler fires exactly once", async () => {
    const actor = await owner();
    const id = dueNow(actor, "truth.one_shot", false);
    let sideEffects = 0;
    const midHandler: Array<Pick<JobRow, "status" | "lastRunAt">> = [];

    // First start: the handler does its work, then the process stops before the tick records anything.
    const first = await runDueJobs(runPlugin, new Date(), {
      "truth.one_shot": () => {
        sideEffects++;
        const mid = rowOf(id);
        midHandler.push({ status: mid.status, lastRunAt: mid.lastRunAt });
        throw new Error("hub stopped");
      },
    });
    expect(first.errors).toBe(1);
    // Claimed before the handler ran, so a stop here costs the result record and never a second fire.
    expect(midHandler).toHaveLength(1);
    expect(midHandler[0]!.status).toBe("done");
    expect(midHandler[0]!.lastRunAt).not.toBeNull();

    // Second start, after the restart: the job is no longer due, so it does not run again.
    const second = await runDueJobs(runPlugin, new Date(Date.now() + 60_000), { "truth.one_shot": () => { sideEffects++; } });
    expect(second.ran).toBe(0);
    expect(sideEffects).toBe(1);
    expect(rowOf(id).status).toBe("done");
  });

  // Canary: recurring jobs are untouched by the claim - they stay pending and move to their next slot every tick.
  test("a recurring job still runs on each due tick", async () => {
    const actor = await owner();
    const id = dueNow(actor, "truth.recurring", true);
    let runs = 0;
    const midHandler: Array<Pick<JobRow, "status" | "lastRunAt">> = [];
    const handler = () => {
      runs++;
      const mid = rowOf(id);
      midHandler.push({ status: mid.status, lastRunAt: mid.lastRunAt });
    };

    const first = await runDueJobs(runPlugin, new Date(), { "truth.recurring": handler });
    expect(first.ran).toBe(1);
    expect(runs).toBe(1);
    expect(rowOf(id).status).toBe("pending");
    expect(new Date(rowOf(id).nextRunAt).getTime()).toBeGreaterThan(Date.now());

    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, id)).run();
    const second = await runDueJobs(runPlugin, new Date(Date.now() + 3_700_000), { "truth.recurring": handler });
    expect(second.ran).toBe(1);
    expect(runs).toBe(2);
    expect(midHandler.map((m) => m.status)).toEqual(["pending", "pending"]);
  });

  // The alarm's own retry-to-ring behavior survives the claim: a failing ring is delayed and retried, not marked done.
  test("a one-shot alarm that fails to ring is still retried", async () => {
    registerAllPackageNotificationTypes();
    const actor = await owner();
    const now = new Date().toISOString();
    const alarmId = "alarm-truth-04";
    db.insert(alarms).values({ id: alarmId, person: actor.id, time: "07:00", days: "[]", label: "wake up", tag: "", enabled: true, skipUntil: null, sound: "default", snoozeMinutes: null, source: "hub", createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test" }).run();
    const id = dueNow(actor, "alarms.fire", false, { task: "wake up", alarmId, attempts: 0 });

    const result = await runTimeCriticalJobs(runPlugin, new Date(), { "alarms.fire": async () => { throw new Error("delivery failed"); } });
    expect(result.errors).toBe(1);
    const row = rowOf(id);
    expect(row.status).toBe("pending");
    expect(JSON.parse(row.inputs).attempts).toBe(1);
    expect(Date.parse(row.nextRunAt)).toBeGreaterThan(Date.now());
  });

  test("a repeating alarm stopped mid-fire stays queued for its next day", async () => {
    registerAllPackageNotificationTypes();
    const actor = await owner();
    const now = new Date().toISOString();
    const alarmId = "alarm-truth-04-weekly";
    db.insert(alarms).values({ id: alarmId, person: actor.id, time: "07:00", days: "[1,2,3,4,5,6,7]", label: "wake up", tag: "", enabled: true, skipUntil: null, sound: "default", snoozeMinutes: null, source: "hub", createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test" }).run();
    const id = dueNow(actor, "alarms.fire", false, { task: "wake up", alarmId, attempts: 0 });
    let rings = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const sameClock = new Date();
    const stuck = () => { rings++; return held; };

    const inFlight = runTimeCriticalJobs(runPlugin, sameClock, { "alarms.fire": stuck });
    try {
      // Observe the row while the handler is still unresolved, before result/retry bookkeeping can run.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const during = rowOf(id);
      expect(during.status).toBe("pending");
      expect(Date.parse(during.nextRunAt)).toBeGreaterThan(sameClock.getTime());

      // Model a fresh process by clearing only the module-level lane guard; the database row remains untouched.
      __resetCriticalInFlightForTests();
      const restart = await runTimeCriticalJobs(runPlugin, sameClock, { "alarms.fire": () => { rings++; } });
      expect(restart.ran).toBe(0);
      expect(rings).toBe(1);
      expect(rowOf(id).status).toBe("pending");
    } finally {
      release();
      await inFlight;
    }
  });
});
