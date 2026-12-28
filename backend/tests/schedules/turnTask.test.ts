// W3-A: a scheduled turn task (row.kind "turn") runs as the person with no one present: a normal chat turn whose state carries `background`.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people, scheduledJobs, scheduledTasks } from "@/db/schema";
import type { JobRow } from "@/lib/scheduler";
import { fireHubDeviceTask, fireHubTurnTask } from "@/lib/schedules/executor";
import { modelAllowsBackgroundTurns } from "@/lib/schedules/backgroundTurns";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { resetDb } from "../reset-db";

const OWNER = "person-sagetestowner1";
const AT = "2026-11-06T20:00:00.000Z";
const weekly = { time: "16:00", days: [1, 2, 3, 4, 5] };

function person(id: string): void {
  db.insert(people).values({ id, displayName: id, role: "owner", avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
}

function turnTask(extra: { onceAt?: string; time?: string; days?: number[] } = {}): string {
  const id = `sched-turn-${db.select().from(scheduledTasks).all().length}`;
  db.insert(scheduledTasks).values({
    id, person: OWNER, kind: "turn", executor: "hub",
    onceAt: extra.onceAt ?? null, time: extra.time ?? weekly.time, days: JSON.stringify(extra.days ?? weekly.days), zone: "America/New_York",
    what: JSON.stringify({ text: "Summarize my day." }), enabled: true, state: "active", pausedReason: null, externalRef: null,
    grantSnapshot: "[]", deliverOn: null, provenance: "test", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode",
  }).run();
  return id;
}

function fireJob(taskId: string, when: string = AT): JobRow {
  const id = `job-${taskId}-${db.select().from(scheduledJobs).all().length}`;
  db.insert(scheduledJobs).values({
    id, kind: "core", packageId: "core", job: "schedules.device.fire", personId: OWNER, inputs: JSON.stringify({ taskId }),
    when, recurring: false, nextRunAt: when, status: "pending", createdAt: AT,
  }).run();
  return db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get()!;
}

type Call = { actorId: string; surface: string; text: string; grants: readonly string[] };

beforeEach(() => {
  resetDb();
  db.delete(people).run();
  person(OWNER);
});

describe("a scheduled turn task fires as the person with no one present", () => {
  test("calls runTurn once with the owner's row, surface chat, and background set", async () => {
    const taskId = turnTask();
    const job = fireJob(taskId);
    const calls: Array<{ actorId: string; surface: string; text: string; grants: readonly string[] }> = [];
    await fireHubDeviceTask(job, {
      now: () => new Date(AT),
      allowsBackground: () => true,
      runTurn: async (actor, surface, text, opts) => {
        calls.push({ actorId: actor.id, surface, text, grants: opts.background?.grants() ?? ["missing"] });
        return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult;
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.actorId).toBe(OWNER);
    expect(calls[0]!.surface).toBe("chat");
    expect(calls[0]!.text).toBe("Summarize my day.");
    expect(calls[0]!.grants).toEqual([]);
    // The following run was queued first, so a repeating schedule survives this run.
    expect(db.select().from(scheduledJobs).all().filter((item) => item.job === "schedules.device.fire")).toHaveLength(2);
  });

  test("with allowsBackground false nothing runs and the error says why", async () => {
    const taskId = turnTask();
    const job = fireJob(taskId);
    const calls: string[] = [];
    const runTurn = async (): Promise<TurnImmediateResult> => { calls.push("ran"); return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; };
    let message = "";
    try { await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => false, runTurn }); } catch (error) { message = String(error); }
    expect(message).toContain("This model is not marked for unattended turns, so the scheduled message did not run.");
    expect(calls).toEqual([]);
    // The default reads the model record itself, which is not marked today.
    expect(await modelAllowsBackgroundTurns()).toBe(false);
    message = "";
    try { await fireHubTurnTask(fireJob(turnTask()), { now: () => new Date(AT), runTurn }); } catch (error) { message = String(error); }
    expect(message).toContain("not marked for unattended turns");
    expect(calls).toEqual([]);
  });

  test("a disabled person starts nothing and the task pauses", async () => {
    const taskId = turnTask();
    const job = fireJob(taskId);
    db.update(people).set({ enabled: false }).where(eq(people.id, OWNER)).run();
    const calls: string[] = [];
    await fireHubTurnTask(job, {
      now: () => new Date(AT), allowsBackground: () => true,
      runTurn: async () => { calls.push("ran"); return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; },
    });
    expect(calls).toEqual([]);
    const row = db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get()!;
    expect(row.state).toBe("paused");
    expect(row.pausedReason).toBe("grant_revoked");
  });

  test("a once task is claimed done before the run, so firing the same job again runs nothing", async () => {
    const taskId = turnTask({ onceAt: "2026-11-06T20:30:00.000Z", time: undefined, days: undefined });
    const job = fireJob(taskId, "2026-11-06T20:30:00.000Z");
    let stateDuringRun = "";
    const calls: string[] = [];
    const runTurn = async (): Promise<TurnImmediateResult> => {
      stateDuringRun = db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get()!.state;
      calls.push("ran");
      return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult;
    };
    await fireHubTurnTask(job, { now: () => new Date("2026-11-06T20:30:10.000Z"), allowsBackground: () => true, runTurn });
    expect(stateDuringRun).toBe("done");
    expect(db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get()!.state).toBe("done");
    await fireHubTurnTask(job, { now: () => new Date("2026-11-06T20:31:00.000Z"), allowsBackground: () => true, runTurn });
    expect(calls).toEqual(["ran"]);
  });

  const failedNotices = () => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "task.failed")).all();
  const stateOf = (id: string) => db.select().from(scheduledTasks).where(eq(scheduledTasks.id, id)).get()!.state;
  const ran = async () => ({ ok: true, kind: "immediate", value: {} }) as unknown as TurnImmediateResult;
  const once = () => turnTask({ onceAt: "2026-11-06T20:30:00.000Z", time: undefined, days: undefined });

  test("a run that was not allowed is marked failed and told once", async () => {
    const taskId = once();
    const job = fireJob(taskId, "2026-11-06T20:30:00.000Z");
    const deps = { now: () => new Date("2026-11-06T20:30:10.000Z"), allowsBackground: () => false, runTurn: ran };
    await expect(fireHubTurnTask(job, deps)).rejects.toThrow("not marked");
    expect(stateOf(taskId)).toBe("failed");
    expect(failedNotices()).toHaveLength(1);
  });

  test("a one-shot an hour late is failed and told, not silently done", async () => {
    const taskId = once();
    await fireHubTurnTask(fireJob(taskId, "2026-11-06T20:30:00.000Z"), { now: () => new Date("2026-11-06T21:30:00.000Z"), allowsBackground: () => true, runTurn: ran });
    expect(stateOf(taskId)).toBe("failed");
    expect(failedNotices()).toHaveLength(1);
  });

  test("a turn that throws is failed and told", async () => {
    const taskId = once();
    const runTurn = async (): Promise<TurnImmediateResult> => { throw new Error("engine gone"); };
    await expect(fireHubTurnTask(fireJob(taskId, "2026-11-06T20:30:00.000Z"), { now: () => new Date("2026-11-06T20:30:10.000Z"), allowsBackground: () => true, runTurn })).rejects.toThrow("engine gone");
    expect(stateOf(taskId)).toBe("failed");
    expect(failedNotices()).toHaveLength(1);
  });

  test("a turn that did not finish is an error, and a one-shot is marked failed", async () => {
    const taskId = turnTask({ onceAt: "2026-11-06T20:30:00.000Z", time: undefined, days: undefined });
    const job = fireJob(taskId, "2026-11-06T20:30:00.000Z");
    const runTurn = async () => ({ ok: false, status: 503, code: "unavailable", error: "x" }) as unknown as TurnImmediateResult;
    await expect(fireHubTurnTask(job, { now: () => new Date("2026-11-06T20:30:10.000Z"), allowsBackground: () => true, runTurn })).rejects.toThrow("did not finish");
    expect(db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get()!.state).toBe("failed");
  });
});
