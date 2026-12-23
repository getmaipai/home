import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { artifacts, conversationTurns, notificationDeliveries, people, scheduledJobs, scheduledTasks } from "@/db/schema";
import { fireHubTurnTask } from "@/lib/schedules/executor";
import { logTurn } from "@/lib/conversationHistory";
import { createConversation } from "@/lib/conversationHistory";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";

const OWNER = "person-sagetestowner1";
const AT = "2026-11-06T20:00:00.000Z";

function seed(once = false): { taskId: string; job: any } {
  db.insert(people).values({ id: OWNER, displayName: OWNER, role: "owner", avatarSeed: OWNER, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
  const taskId = `sched-quiet-${once ? "once" : "recurring"}`;
  db.insert(scheduledTasks).values({ id: taskId, person: OWNER, kind: "turn", executor: "hub", onceAt: once ? AT : null, time: "16:00", days: "[]", zone: "UTC", what: JSON.stringify({ text: "Check for new items" }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null, provenance: "test", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
  const id = `job-${taskId}`;
  db.insert(scheduledJobs).values({ id, kind: "core", packageId: "core", job: "schedules.device.fire", personId: OWNER, inputs: JSON.stringify({ taskId }), when: AT, recurring: false, nextRunAt: AT, status: "pending", createdAt: AT }).run();
  return { taskId, job: db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get()! };
}

const immediate = (reply: string, unchanged = false, conversationId = "") => ({ ok: true, kind: "immediate", value: { conversation_id: conversationId, turn_id: `turn-${reply}`, reply: { text: reply }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: AT }, ...(unchanged ? { scheduled_unchanged: true } : {}) } as any }) as unknown as TurnImmediateResult;
const noticeCount = () => db.select().from(notificationDeliveries).all().filter((n) => n.typeId === "task.finished").length;
const messageCount = () => db.select().from(conversationTurns).all().length;
function thread() {
  const made = createConversation(db.select().from(people).get()!);
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
}
function turnValue(result: TurnImmediateResult) { if (!result.ok || result.kind !== "immediate") throw new Error("test turn failed"); return result.value; }

beforeEach(() => { resetDb(); db.delete(people).run(); });

describe("scheduled turn quiet unchanged results", () => {
  test("first result delivers a notice, chat message and artifact-producing reply", async () => {
    const { job } = seed();
    const conversationId = thread();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (p, s, t) => { const result = immediate("Two new items", false, conversationId); logTurn(p, s, t, turnValue(result), { createdAt: AT } as any); return result; } });
    const prior = db.select().from(conversationTurns).get()!;
    db.insert(artifacts).values({ id: "artifact-previous", artifactKey: "artifact-key-previous", conversationId, turnId: prior.id, kind: "markdown", title: "Previous", body: "Two new items", version: 1, parentVersion: null, createdBy: OWNER, provenance: "scheduled task", createdAt: AT, hlc: "1:0:testnode", isCurrent: true, originKind: "task", originRef: "sched-quiet-recurring" }).run();
    expect(noticeCount()).toBe(1);
    expect(messageCount()).toBe(1);
  });

  test("reworded unchanged result is silent and leaves no chat row", async () => {
    const { job } = seed();
    const conversationId = thread();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (p, s, t) => { const result = immediate("Two new items", false, conversationId); logTurn(p, s, t, turnValue(result), { createdAt: AT } as any); return result; } });
    const prior = db.select().from(conversationTurns).get()!;
    db.insert(artifacts).values({ id: "artifact-previous", artifactKey: "artifact-key-previous", conversationId, turnId: prior.id, kind: "markdown", title: "Previous", body: "Two new items", version: 1, parentVersion: null, createdBy: OWNER, provenance: "scheduled task", createdAt: AT, hlc: "1:0:testnode", isCurrent: true, originKind: "task", originRef: "sched-quiet-recurring" }).run();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (_p, _s, _t, opts) => {
      expect(opts?.background?.scheduledPreviousResult).toBe("Two new items");
      return immediate("<scheduled-unchanged>", true);
    } });
    expect(noticeCount()).toBe(1);
    expect(messageCount()).toBe(1);
  });

  test("identical result is silent", async () => {
    const { job } = seed();
    const conversationId = thread();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (p, s, t) => { const result = immediate("Two new items", false, conversationId); logTurn(p, s, t, turnValue(result), { createdAt: AT } as any); return result; } });
    const task = db.select().from(scheduledTasks).get()!;
    db.insert(artifacts).values({ id: "artifact-identical", artifactKey: "artifact-key-identical", conversationId, turnId: "turn-Two new items", kind: "markdown", title: "Previous", body: "Two new items", version: 1, parentVersion: null, createdBy: OWNER, provenance: "scheduled task", createdAt: AT, hlc: "1:0:testnode", isCurrent: true, originKind: "task", originRef: task.id }).run();
    const firstNotices = noticeCount();
    const firstMessages = messageCount();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async () => immediate("Two new items") });
    expect(noticeCount()).toBe(firstNotices);
    expect(messageCount()).toBe(firstMessages);
  });

  test("changed result delivers", async () => {
    const { job } = seed();
    const conversationId = thread();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (p, s, t) => { const result = immediate("Two new items", false, conversationId); logTurn(p, s, t, turnValue(result), { createdAt: AT } as any); return result; } });
    const task = db.select().from(scheduledTasks).get()!;
    db.insert(artifacts).values({ id: "artifact-changed", artifactKey: "artifact-key-changed", conversationId, turnId: "turn-Two new items", kind: "markdown", title: "Previous", body: "Two new items", version: 1, parentVersion: null, createdBy: OWNER, provenance: "scheduled task", createdAt: AT, hlc: "1:0:testnode", isCurrent: true, originKind: "task", originRef: task.id }).run();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (p, s, t) => { const result = immediate("Three new items", false, conversationId); logTurn(p, s, t, turnValue(result), { createdAt: AT } as any); return result; } });
    expect(noticeCount()).toBe(2);
    expect(messageCount()).toBe(2);
  });

  test("one-time task always delivers", async () => {
    const { job } = seed(true);
    const conversationId = thread();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (p, s, t) => { const result = immediate("One-time result", false, conversationId); logTurn(p, s, t, turnValue(result), { createdAt: AT } as any); return result; } });
    expect(noticeCount()).toBe(1);
    expect(messageCount()).toBe(1);
  });

  test("recurring run leaves the task's own fields unchanged (only the last-run memory moves)", async () => {
    const { taskId, job } = seed();
    const before = db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get();
    await fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async () => immediate("A result") });
    const memory = { lastResultHash: null, lastResultText: null, lastRunAt: null, lastOutcome: null };
    expect({ ...db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get(), ...memory }).toEqual({ ...before, ...memory });
  });
});
