// AUTO-04: a scheduled turn remembers its last delivered result and stays quiet when the new one is materially the same.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people, scheduledJobs, scheduledTasks } from "@/db/schema";
import { fireHubTurnTask } from "@/lib/schedules/executor";
import { isMateriallyUnchanged, resultHash, tokenOverlap } from "@/lib/schedules/unchangedGate";
import { createTurnSchedule, listTurnSchedules } from "@/lib/schedules/turnSchedules";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";

const OWNER = "person-sagetestowner1";
const AT = "2026-11-06T20:00:00.000Z";
const TWENTY = "the river level at the old mill is steady and the forecast shows light rain for the next two days";
const TWENTY_ONE_CHANGED = "the river level at the old mill is steady and the forecast shows heavy rain for the next two days";

describe("unchanged gate table", () => {
  const rows: Array<[string, string | null, string, boolean]> = [
    ["no previous result is never unchanged", null, "Two new items", false],
    ["identical text", "Two new items", "Two new items", true],
    ["case and punctuation only", "Two new items.", "two NEW items!", true],
    ["extra spaces and a newline", "Two  new\nitems", "Two new items", true],
    ["one word changed in 20 (overlap 0.95)", TWENTY, TWENTY_ONE_CHANGED, true],
    ["a number changed in a short answer", "Two new items", "Three new items", false],
    ["exactly 0.9 overlap is not above it", "a b c d e f g h i j", "a b c d e f g h i k", false],
    ["different text", "Two new items", "Nothing today, all quiet here", false],
    ["empty new result is never unchanged", "Two new items", "   ", false],
  ];
  for (const [name, previous, next, expected] of rows) {
    test(name, () => expect(isMateriallyUnchanged(previous, next)).toBe(expected));
  }
  test("overlap is symmetric and 1 for equal sets", () => {
    expect(tokenOverlap("a b c", "c b a")).toBe(1);
    expect(tokenOverlap("a b", "b a c d")).toBe(tokenOverlap("b a c d", "a b"));
  });
  test("the hash is short, stable and ignores case and punctuation", () => {
    expect(resultHash("Two new items!")).toBe(resultHash("two new items"));
    expect(resultHash("Two new items")).toMatch(/^[0-9a-f]{12}$/);
    expect(resultHash("Two new items")).not.toBe(resultHash("Three new items"));
  });
});

function seed(opts: { alwaysNotify?: boolean; once?: boolean } = {}): { taskId: string; job: any } {
  db.insert(people).values({ id: OWNER, displayName: OWNER, role: "owner", avatarSeed: OWNER, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
  const taskId = "sched-gate-1";
  db.insert(scheduledTasks).values({ id: taskId, person: OWNER, kind: "turn", executor: "hub", onceAt: opts.once ? AT : null, time: "16:00", days: "[]", zone: "UTC", what: JSON.stringify({ text: "Check the river" }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null, provenance: "test", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode", ...(opts.alwaysNotify ? { alwaysNotify: true } : {}) }).run();
  const id = `job-${taskId}`;
  db.insert(scheduledJobs).values({ id, kind: "core", packageId: "core", job: "schedules.device.fire", personId: OWNER, inputs: JSON.stringify({ taskId }), when: AT, recurring: false, nextRunAt: AT, status: "pending", createdAt: AT }).run();
  return { taskId, job: db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get()! };
}
const immediate = (reply: string, unchanged = false) => ({ ok: true, kind: "immediate", value: { conversation_id: "", turn_id: `turn-${reply.slice(0, 20)}`, reply: { text: reply }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: AT }, ...(unchanged ? { scheduled_unchanged: true } : {}) } as any }) as unknown as TurnImmediateResult;
const notices = () => db.select().from(notificationDeliveries).all().filter((n) => n.typeId === "task.finished").length;
const row = () => db.select().from(scheduledTasks).where(eq(scheduledTasks.id, "sched-gate-1")).get()!;
const fire = (job: any, reply: string, seen?: { previous?: string | undefined }, unchanged = false) =>
  fireHubTurnTask(job, { now: () => new Date(AT), allowsBackground: () => true, runTurn: async (_p, _s, _t, opts) => { if (seen) seen.previous = opts?.background?.scheduledPreviousResult; return immediate(reply, unchanged); } });

beforeEach(() => { resetDb(); db.delete(people).run(); });

describe("scheduled turn remembers its last result", () => {
  test("first run always notifies and stores a short hash and the text", async () => {
    const { job } = seed();
    await fire(job, "Two new items");
    expect(notices()).toBe(1);
    expect(row().lastResultHash).toBe(resultHash("Two new items"));
    expect(row().lastResultText).toBe("Two new items");
    expect(row().lastOutcome).toBe("notified");
    expect(row().lastRunAt).toBe(AT);
  });

  test("the same result next time is quiet and the history says ran, nothing new", async () => {
    const { job } = seed();
    await fire(job, "Two new items");
    const seen: { previous?: string } = {};
    await fire(job, "Two new items", seen);
    expect(seen.previous).toBe("Two new items");
    expect(notices()).toBe(1);
    expect(row().lastOutcome).toBe("unchanged");
    expect(row().lastResultText).toBe("Two new items");
    expect(listTurnSchedules(OWNER)[0]).toMatchObject({ last_outcome: "unchanged", always_notify: false });
  });

  test("a near-identical result (overlap above 0.9) is quiet and keeps the delivered baseline", async () => {
    const { job } = seed();
    await fire(job, TWENTY);
    await fire(job, TWENTY_ONE_CHANGED);
    expect(notices()).toBe(1);
    expect(row().lastOutcome).toBe("unchanged");
    expect(row().lastResultText).toBe(TWENTY);
  });

  test("a changed result notifies and replaces the baseline", async () => {
    const { job } = seed();
    await fire(job, "Two new items");
    await fire(job, "Three new items");
    expect(notices()).toBe(2);
    expect(row().lastResultHash).toBe(resultHash("Three new items"));
    expect(row().lastOutcome).toBe("notified");
  });

  test("the model's own unchanged marker is quiet too", async () => {
    const { job } = seed();
    await fire(job, "Two new items");
    await fire(job, "", undefined, true);
    expect(notices()).toBe(1);
    expect(row().lastOutcome).toBe("unchanged");
  });

  test("always_notify keeps the old behavior: every run notifies and no previous result is offered", async () => {
    const { job } = seed({ alwaysNotify: true });
    await fire(job, "Two new items");
    const seen: { previous?: string | undefined } = { previous: "sentinel" };
    await fire(job, "Two new items", seen);
    expect(seen.previous).toBeUndefined();
    expect(notices()).toBe(2);
    expect(row().lastOutcome).toBe("notified");
  });

  test("a task made before the columns existed has no baseline, so its next run notifies", async () => {
    const { job } = seed();
    expect(row().lastResultHash).toBeNull();
    await fire(job, "Two new items");
    expect(notices()).toBe(1);
  });

  test("create accepts always_notify and shows it", () => {
    db.insert(people).values({ id: OWNER, displayName: OWNER, role: "owner", avatarSeed: OWNER, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
    const made = createTurnSchedule({ person: { id: OWNER, role: "owner" }, text: "Check the river", time: "07:00", days: [1], zone: "UTC", alwaysNotify: true, now: new Date(AT) });
    expect(made.ok && made.task.always_notify).toBe(true);
  });
});
