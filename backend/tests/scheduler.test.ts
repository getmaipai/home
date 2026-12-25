import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { parseWhen, scheduleJob, scheduleCoreJob, ensureCoreJob, listJobs, cancelJob, runDueJobs, runTimeCriticalJobs, sortDueJobsForPriority } from "@/lib/scheduler";
import { runPlugin, registerAllPackageNotificationTypes } from "@/lib/plugins";
import { db } from "@/db";
import { jobs, people, scheduledJobs, pendingEmbeddings, memoryEmbeddings, alarms } from "@/db/schema";
import { eq } from "drizzle-orm";
import { recall, remember } from "@/lib/memory";
import { listPending } from "@/lib/notifications";
import { listIssues } from "@/lib/issues";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { startStackFixture, IDENTITY_HEADERS, type StackFixture, restoreDefaultScriptedStack } from "./stackFixture";
import { cachedFetch } from "@/lib/packageCache";
import { cacheDir } from "@/lib/paths";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { explainPlan } from "./openStatements";

// A one-shot time must be ahead of the clock or scheduleJob refuses it. A fixed date (2026-12-25) went past and
// turned three tests red, so the time is always one day ahead of the run.
const ONE_SHOT_AT = new Date(Date.now() + 86_400_000).toISOString();

beforeEach(() => {
  resetDb();
  const quietStart = (new Date().getHours() + 2) % 24;
  const quietEnd = (quietStart + 1) % 24;
  setHouseholdSettingValue("household.quiet_hours.from", `${String(quietStart).padStart(2, "0")}:00`);
  setHouseholdSettingValue("household.quiet_hours.to", `${String(quietEnd).padStart(2, "0")}:00`);
  __resetThrottleForTests();
});

async function owner() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  return { client, row };
}

describe("parseWhen", () => {
  // A hardcoded target datetime compared against the real wall clock
  // (parseWhen's own default `from: Date = new Date()`) is a ticking time
  // bomb - this test passed for months, then started failing the moment
  // real time caught up to the "future" date it hardcoded, on
  // 2026-09-05, the exact day this fix landed. `parseWhen` already takes
  // an injectable `from` for exactly this reason (the recurring test
  // below already used it); this test just hadn't.
  test("parses a one-shot ISO datetime as non-recurring", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const parsed = parseWhen("2026-09-05T08:00:00.000Z", from);
    expect(parsed?.recurring).toBe(false);
    expect(parsed?.nextRunAt.toISOString()).toBe("2026-09-05T08:00:00.000Z");
  });

  test("parses every:<n><unit> as recurring, relative to `from`", () => {
    const from = new Date("2026-09-04T00:00:00.000Z");
    const parsed = parseWhen("every:2h", from);
    expect(parsed?.recurring).toBe(true);
    expect(parsed?.nextRunAt.toISOString()).toBe("2026-09-04T02:00:00.000Z");
  });

  test("rejects garbage", () => {
    expect(parseWhen("whenever")).toBeNull();
    expect(parseWhen("every:0h")).toBeNull();
    expect(parseWhen("every:1y")).toBeNull();
  });

  // A review (2026-09-04) found this wasn't actually enforced: a past
  // one-shot time was silently accepted and scheduled as immediately
  // due, contradicting both this docstring and scheduleJob's own error
  // message.
  test("rejects a one-shot time already in the past, relative to `from`", () => {
    const from = new Date("2026-09-04T12:00:00.000Z");
    expect(parseWhen("2026-09-04T11:59:59.000Z", from)).toBeNull();
    expect(parseWhen("2026-09-04T12:00:01.000Z", from)).not.toBeNull();
  });
});

describe("scheduleJob / listJobs / cancelJob", () => {
  test("a scheduled job is only visible to its owner, not another non-admin person", async () => {
    const { row: ownerRow, client: ownerClient } = await owner();
    const created = await ownerClient.post("/api/people", { displayName: "Bramble", role: "adult", secret: "0000" });
    const other = (await created.json()) as { id: string };
    const otherRow = db.select().from(people).where(eq(people.id, other.id)).get()!;

    const scheduled = scheduleJob(ownerRow, "remember", "remember", ONE_SHOT_AT, { fact: "x" });
    expect(scheduled.ok).toBe(true);

    expect(listJobs(ownerRow).length).toBe(1); // owner sees everything
    expect(listJobs(otherRow).length).toBe(0); // a non-admin sees only their own
  });

  test("rejects an unparseable when", async () => {
    const { row } = await owner();
    const result = scheduleJob(row, "remember", "remember", "not a time", {});
    expect(result.ok).toBe(false);
  });

  test("only the owner or an admin can cancel someone else's job", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleJob(ownerRow, "remember", "remember", ONE_SHOT_AT, {});
    if (!scheduled.ok) throw new Error("setup failed");
    const cancelled = cancelJob(ownerRow, scheduled.value.id);
    expect(cancelled.ok).toBe(true);
    expect(listJobs(ownerRow).find((j) => j.id === scheduled.value.id)?.status).toBe("cancelled");
  });

  // A review (2026-09-04) found cancelJob didn't check the job was
  // still pending: an already-"done" job could be flipped to
  // "cancelled" after the fact, corrupting the one field an operator
  // reads to answer "did this actually run."
  test("cannot cancel a job that already ran", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleJob(ownerRow, "remember", "remember", "2099-01-01T00:00:00.000Z", { fact: "x" });
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();
    await runDueJobs(runPlugin);
    expect(listJobs(ownerRow).find((j) => j.id === scheduled.value.id)?.status).toBe("done");

    const cancelled = cancelJob(ownerRow, scheduled.value.id);
    expect(cancelled.ok).toBe(false);
    expect(listJobs(ownerRow).find((j) => j.id === scheduled.value.id)?.status).toBe("done"); // unchanged
  });
});

// getmaipai/home#63: a live diagnosis (2026-09-07) measured a memory
// judge tick alone adding 2 to 4.7 seconds of contention to a chat
// reply on the shared engine - a reminder or timer due in the same
// scheduler tick must never queue behind it.
describe("sortDueJobsForPriority()", () => {
  test("moves memory.judge and memory.consolidate after everything else due in the same tick", () => {
    const rows = [{ job: "memory.judge" }, { job: "reminders.fire" }, { job: "memory.consolidate" }, { job: "timers.fire" }];
    expect(sortDueJobsForPriority(rows).map((r) => r.job)).toEqual(["reminders.fire", "timers.fire", "memory.judge", "memory.consolidate"]);
  });

  test("a stable sort: jobs sharing a priority tier keep their original relative order", () => {
    const rows = [{ job: "memory.maintenance" }, { job: "memory.judge" }, { job: "reminders.fire" }, { job: "memory.consolidate" }];
    expect(sortDueJobsForPriority(rows).map((r) => r.job)).toEqual(["memory.maintenance", "reminders.fire", "memory.judge", "memory.consolidate"]);
  });

  test("nothing due in the low-priority set is left untouched", () => {
    const rows = [{ job: "reminders.fire" }, { job: "backup.run" }, { job: "timers.fire" }];
    expect(sortDueJobsForPriority(rows).map((r) => r.job)).toEqual(["reminders.fire", "backup.run", "timers.fire"]);
  });
});

describe("ensureCoreJob", () => {
  test("is idempotent: calling it twice inserts one row", () => {
    ensureCoreJob("memory.maintenance", "every:1d");
    ensureCoreJob("memory.maintenance", "every:1d");
    const rows = db.select().from(scheduledJobs).where(eq(scheduledJobs.kind, "core")).all();
    expect(rows.length).toBe(1);
  });
});

describe("runDueJobs", () => {
  test("fires a due core job (memory.maintenance) for real", async () => {
    ensureCoreJob("memory.maintenance", "every:1d");
    // Force it due: ensureCoreJob schedules a day out by design.
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();
    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(1);
    expect(result.errors).toBe(0);
    const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.kind, "core")).get()!;
    expect(row.recurring).toBe(true);
    expect(row.status).toBe("pending"); // recurring: stays pending, reschedules forward
    expect(new Date(row.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  // Step 5 (session-a-intelligence.md): memory.embedding_retry is the
  // first core job whose own handler is genuinely async
  // (drainPendingEmbeddings awaits a real embed() call). This proves
  // runDueJobsUnguarded's `await handler()` actually waits for it,
  // rather than firing it and moving on: if it didn't, `ran` would still
  // report 1 but the pending row would still be sitting there un-drained
  // when this assertion runs immediately after.
  test("fires the async core job (memory.embedding_retry) for real and waits for it to finish", async () => {
    const { row: ownerRow } = await owner();
    const created = remember(ownerRow, {
      text: "the wifi password is on the fridge",
      category: "fact",
      tier: "durable",
      scope: "household",
      source: "test",
      importance: 0.5,
    });
    if (!created.ok) throw new Error("setup failed");
    // remember()'s own fire-and-forget embed hasn't run yet (it's still
    // a pending microtask); queue it explicitly so this test doesn't
    // race that background call.
    db.insert(pendingEmbeddings).values({ memoryId: created.value.id, queuedAt: new Date().toISOString() }).onConflictDoNothing().run();

    ensureCoreJob("memory.embedding_retry", "every:1m");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "memory.embedding_retry")).run();

    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(1);
    expect(result.errors).toBe(0);

    const stillPending = db.select().from(pendingEmbeddings).where(eq(pendingEmbeddings.memoryId, created.value.id)).all();
    expect(stillPending.length).toBe(0);
    const stored = db.select().from(memoryEmbeddings).where(eq(memoryEmbeddings.memoryId, created.value.id)).get();
    expect(stored).toBeTruthy();
  });

  // VISION-EVICT-01: the per-minute retry used to ask the Stack for an embedding even when the Stack said the embed role has no installed model; each ask made the
  // Stack try to start the missing engine (and, before the Stack fix, unload a picture-checking engine to do it). The job now waits for the install.
  test("memory.embedding_retry does not ask for embeddings while the embed role is not installed, and drains once it is", async () => {
    const { row: ownerRow } = await owner();
    const created = remember(ownerRow, { text: "the spare key is under the blue pot", category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5 });
    if (!created.ok) throw new Error("setup failed");
    db.insert(pendingEmbeddings).values({ memoryId: created.value.id, queuedAt: new Date().toISOString() }).onConflictDoNothing().run();
    const { __setRoleHealthForTests } = await import("@/lib/roleHealth");
    __setRoleHealthForTests({ embed: { availability: "unavailable", reason: "not_installed", cause: "not_installed" } });
    try {
      ensureCoreJob("memory.embedding_retry", "every:1m");
      for (let i = 0; i < 3; i++) {
        db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "memory.embedding_retry")).run();
        expect((await runDueJobs(runPlugin)).errors).toBe(0);
      }
      expect(db.select().from(pendingEmbeddings).where(eq(pendingEmbeddings.memoryId, created.value.id)).all().length).toBe(1);
      expect(db.select().from(memoryEmbeddings).where(eq(memoryEmbeddings.memoryId, created.value.id)).get()).toBeFalsy();
    } finally { __setRoleHealthForTests({}); }
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "memory.embedding_retry")).run();
    expect((await runDueJobs(runPlugin)).errors).toBe(0);
    expect(db.select().from(pendingEmbeddings).where(eq(pendingEmbeddings.memoryId, created.value.id)).all().length).toBe(0);
  });

  // Step 6's own two core jobs (lib/memoryJudge.ts): a real wiring test,
  // not a behavioral one (memoryJudge.test.ts already covers what each
  // job actually does) - this just proves the CORE_JOBS map's own keys
  // match what index.ts registers via ensureCoreJob, the exact kind of
  // typo a code review wouldn't necessarily catch by reading either file
  // alone.
  test("fires memory.judge and memory.consolidate for real (no matching turns/records - both complete as real no-ops)", async () => {
    ensureCoreJob("memory.judge", "every:1m");
    ensureCoreJob("memory.consolidate", "every:7d");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();

    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(2);
    expect(result.errors).toBe(0);
  });

  test("fires package_cache.sweep as a daily core job", async () => {
    const packageId = "scheduler-package-cache";
    const url = "https://example.com/scheduler-expired";
    await cachedFetch(packageId, { ttl_s: 60 }, url, undefined, async () => ({ v: 1 }));
    const key = createHash("sha256").update(`GET\n${url}\n\n`).digest("hex");
    const path = join(cacheDir, packageId, `${key}.json`);
    const entry = JSON.parse(readFileSync(path, "utf8"));
    entry.staleUntil = new Date(Date.now() - 1000).toISOString();
    writeFileSync(path, JSON.stringify(entry));

    ensureCoreJob("package_cache.sweep", "every:1d");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "package_cache.sweep")).run();
    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(1);
    expect(result.errors).toBe(0);
    expect(existsSync(path)).toBe(false);
  });

  test("fires a due plugin job and marks a one-shot job done", async () => {
    const { row: ownerRow, client } = await owner();
    const scheduled = scheduleJob(ownerRow, "remember", "remember", "2099-01-01T00:00:00.000Z", { fact: "the garage code is 4471" });
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();

    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(1);
    expect(result.errors).toBe(0);

    const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, scheduled.value.id)).get()!;
    expect(row.status).toBe("done");
    expect(row.lastError).toBeNull();

    const matches = recall(ownerRow, "garage code");
    expect(matches.some((m) => m.record.text.includes("garage code"))).toBe(true);
  });

  test("records lastError and still marks a failing one-shot job done, not retried", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleJob(ownerRow, "does-not-exist", "x", "2099-01-01T00:00:00.000Z", {});
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();

    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(0);
    expect(result.errors).toBe(1);

    const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, scheduled.value.id)).get()!;
    expect(row.status).toBe("done");
    expect(row.lastError).toContain("no bundled package");
  });

  // A review (2026-09-04) found the reschedule advanced from `now`
  // (when it actually fired) rather than from the job's own scheduled
  // nextRunAt, which would permanently shift a daily job's time-of-day
  // forward by however late each tick was. This pins the fixed
  // behavior: a job overdue by 3 hours reschedules to exactly one
  // interval past its ORIGINAL due time, not past the moment it fired.
  test("a late-firing recurring job reschedules from its own due time, not from when it fired", async () => {
    ensureCoreJob("memory.maintenance", "every:1d");
    const originalDue = new Date("2026-09-04T06:00:00.000Z");
    db.update(scheduledJobs).set({ nextRunAt: originalDue.toISOString() }).run();

    const firedAt = new Date("2026-09-04T09:00:00.000Z"); // 3 hours late
    await runDueJobs(runPlugin, firedAt);

    const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.kind, "core")).get()!;
    expect(row.nextRunAt).toBe(new Date(originalDue.getTime() + 86_400_000).toISOString());
  });

  test("does nothing when no job is due", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleJob(ownerRow, "remember", "remember", "2099-01-01T00:00:00.000Z", { fact: "future" });
    if (!scheduled.ok) throw new Error("setup failed");
    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(0);
    expect(result.errors).toBe(0);
  });

  // A code review (2026-09-05, the same pass that made this function
  // async so a job could really await host.fetch) found "no concurrent
  // invocations" was true only by accident, back when this was
  // synchronous: once a due job can await a slow real fetch, a second
  // call arriving mid-run (index.ts's interval firing again, or a manual
  // POST /scheduler/run-due) would SELECT the same still-"pending" row
  // and fire a one-shot job twice. Proven directly with a controllable
  // slow runPluginFn rather than trusting real timing.
  test("two overlapping calls share the same run - a one-shot job fires exactly once, not twice", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleJob(ownerRow, "remember", "remember", "2099-01-01T00:00:00.000Z", { fact: "the garage code is 4471" });
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();

    let callCount = 0;
    const slowRunPlugin = (id: string, actor: typeof ownerRow, inputs: Record<string, unknown>) => {
      callCount++;
      return new Promise<Awaited<ReturnType<typeof runPlugin>>>((resolve) => {
        setTimeout(() => resolve(runPlugin(id, actor, inputs)), 30);
      });
    };

    // Fired without awaiting the first, on purpose - this is the exact
    // overlap ("the interval fires again mid-run") the fix guards against.
    const first = runDueJobs(slowRunPlugin);
    const second = runDueJobs(slowRunPlugin);
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(callCount).toBe(1); // the plugin itself only ever actually ran once
    expect(firstResult).toEqual(secondResult); // both callers got back the exact same real result
    expect(firstResult.ran).toBe(1);

    const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, scheduled.value.id)).get()!;
    expect(row.status).toBe("done"); // not somehow re-queued by the second, overlapping call
  });

  // HOME-STACK-05: the maintenance actions the Stack does not schedule
  // for itself - gated on both engines.stack.url (this suite's own
  // default is empty) and the Stack's own stack.updates.enabled.
  describe("stack.updates.maintenance", () => {
    let fixture: StackFixture;

    afterEach(() => {
      fixture?.stop();
      __resetStackEngineForTests();
      restoreDefaultScriptedStack();
    });

    test("does nothing when no Stack is configured", async () => {
      __setStackClientForTests(null);
      ensureCoreJob("stack.updates.maintenance", "every:1d");
      db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();
      const result = await runDueJobs(runPlugin);
      expect(result.ran).toBe(1);
      expect(result.errors).toBe(0);
    });

    test("does nothing when the Stack is configured but stack.updates.enabled is off", async () => {
      const hits: string[] = [];
      fixture = startStackFixture({
        "GET /stack/v1/settings": async () => Response.json({ sections: [], settings: [{ key: "stack.updates.enabled", scope: "device", selector: "boolean", default: false, label: "Check for updates", level: "basic", lives_in: "stack", honoured_by: ["home"], needs_restart: false, in_effect: false, pending: null }] }),
        "POST /stack/v1/updates/check": async () => { hits.push("check"); return Response.json({}); },
        "POST /stack/v1/check": async () => { hits.push("readiness"); return Response.json({}); },
        "POST /stack/v1/storage/sweep": async () => { hits.push("sweep"); return Response.json({ removed: [] }); },
      });
      setHouseholdSettingValue("engines.stack.url", fixture.url);
      __setStackClientForTests(fixture.client);

      ensureCoreJob("stack.updates.maintenance", "every:1d");
      db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();
      await runDueJobs(runPlugin);
      expect(hits).toEqual([]);
    });

    test("runs the catalog check, the readiness check and the storage sweep, and logs each", async () => {
      fixture = startStackFixture({
        "GET /stack/v1/settings": async () => Response.json({ sections: [], settings: [{ key: "stack.updates.enabled", scope: "device", selector: "boolean", default: false, label: "Check for updates", level: "basic", lives_in: "stack", honoured_by: ["home"], needs_restart: false, in_effect: true, pending: null }] }),
        "POST /stack/v1/updates/check": async () => Response.json({ checksEnabled: true, engines: [{ name: "llama-server", installed: "b1", available: "b2", availableKnown: true, lastChecked: "2026-09-20T00:00:00Z", notes: null }], models: { lastChecked: null, entries: [] } }, { headers: IDENTITY_HEADERS }),
        "POST /stack/v1/check": async () => Response.json({ at: "2026-09-20T00:00:00Z", ok: true, results: [], fitTogether: { ok: true, reason: null }, reason: null, generation: 1 }),
        "POST /stack/v1/storage/sweep": async () => Response.json({ removed: ["sha256:aaaa"] }),
      });
      setHouseholdSettingValue("engines.stack.url", fixture.url);
      __setStackClientForTests(fixture.client);

      ensureCoreJob("stack.updates.maintenance", "every:1d");
      db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();

      const logs: string[] = [];
      const originalLog = console.log;
      console.log = (...args: unknown[]) => { logs.push(String(args[0])); originalLog(...args); };
      try {
        const result = await runDueJobs(runPlugin);
        expect(result.ran).toBe(1);
        expect(result.errors).toBe(0);
      } finally {
        console.log = originalLog;
      }
      expect(logs.some((l) => l.includes("[stack-updates] catalog check ok, 1 engine(s)"))).toBe(true);
      expect(logs.some((l) => l.includes("[stack-updates] readiness check ok"))).toBe(true);
      expect(logs.some((l) => l.includes("[stack-updates] storage sweep removed 1 blob(s)"))).toBe(true);
    });
  });
});

// Step 8: reminders/timers fire as "core" jobs (scheduleCoreJob), never
// a replay of the recipe that scheduled them - firing raises the
// declared notification directly (CORE_JOBS' own reminders.fire/
// timers.fire). Real package manifests (remind/timer), not an inline
// fake one: registerAllPackageNotificationTypes() is the same boot-time
// pass production runs, proving the two actually match what's declared
// rather than a typo neither file alone would catch.
describe("reminders.fire and timers.fire (session-d-packages-and-store.md step 8)", () => {
  beforeEach(() => registerAllPackageNotificationTypes());

  test("fires reminders.fire for real and raises a real remind.due notification", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleCoreJob(ownerRow, "reminders.fire", "2099-01-01T00:00:00.000Z", { task: "call Nadia" });
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();

    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(1);
    expect(result.errors).toBe(0);

    const pending = listPending(ownerRow);
    expect(pending.some((n) => n.typeId === "remind.due" && n.text.includes("call Nadia"))).toBe(true);
  });

  test("fires timers.fire for real and raises a real timer.done notification", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleCoreJob(ownerRow, "timers.fire", "2099-01-01T00:00:00.000Z", { label: "ten minutes" });
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();

    const result = await runDueJobs(runPlugin);
    expect(result.ran).toBe(1);
    expect(result.errors).toBe(0);

    const pending = listPending(ownerRow);
    expect(pending.some((n) => n.typeId === "timer.done" && n.text.includes("ten minutes"))).toBe(true);
  });
});

describe("alarms.fire retry lifecycle", () => {
  beforeEach(() => registerAllPackageNotificationTypes());
  async function dueAlarm(days: number[]) {
    const { row } = await owner();
    const now = new Date().toISOString();
    const alarmId = `alarm-test-${Math.random().toString(36).slice(2)}`;
    db.insert(alarms).values({ id: alarmId, person: row.id, time: "07:00", days: JSON.stringify(days), label: "wake up", tag: "", enabled: true, skipUntil: null, sound: "default", snoozeMinutes: null, source: "hub", createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test" }).run();
    const scheduled = scheduleCoreJob(row, "alarms.fire", new Date(Date.now() + 60_000).toISOString(), { task: "wake up", alarmId, attempts: 0 });
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();
    return { row, alarmId, id: scheduled.value.id };
  }
  test("a throwing alarm handler is delayed one interval and stops after three attempts", async () => {
    const alarm = await dueAlarm([1]);
    const broken = async () => { throw new Error("delivery failed"); };
    for (let n = 1; n <= 3; n++) {
      await runTimeCriticalJobs(runPlugin, new Date(), { "alarms.fire": broken });
      const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, alarm.id)).get()!;
      if (n < 3) {
        expect(row.status).toBe("pending");
        expect(JSON.parse(row.inputs).attempts).toBe(n);
        expect(Date.parse(row.nextRunAt)).toBeGreaterThan(Date.now());
        db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, alarm.id)).run();
      } else expect(row.status).toBe("failed");
    }
  });
  test("a repeating alarm whose next time is null is marked done, not left to re-fire", async () => {
    const alarm = await dueAlarm([1]);
    db.update(alarms).set({ skipUntil: "2100-01-01T00:00:00.000Z" }).where(eq(alarms.id, alarm.alarmId)).run();
    await runTimeCriticalJobs(runPlugin);
    expect(db.select().from(scheduledJobs).where(eq(scheduledJobs.id, alarm.id)).get()?.status).toBe("done");
  });
  test("a successful one-shot with no next occurrence is done", async () => {
    const alarm = await dueAlarm([]);
    await runTimeCriticalJobs(runPlugin);
    expect(db.select().from(scheduledJobs).where(eq(scheduledJobs.id, alarm.id)).get()?.status).toBe("done");
    expect(db.select().from(alarms).where(eq(alarms.id, alarm.alarmId)).get()?.enabled).toBe(false);
  });
});

function insertHangingCoreJob(id: string, job: string): void {
  db.insert(scheduledJobs)
    .values({
      id,
      kind: "core",
      packageId: "core",
      job,
      inputs: "{}",
      when: "every:1d",
      recurring: true,
      nextRunAt: new Date(0).toISOString(),
      status: "pending",
      createdAt: new Date().toISOString(),
    })
    .run();
}

// COR-2 (code review, 2026-09-06): one hung job used to wedge this
// file's own single `inFlight` promise forever - every OTHER due job
// silently never ran again until the process restarted, with nothing
// raising a Repairs issue for it. `jobTimeoutMs` (runDueJobs' own 4th
// param, defaulting to the real 120s budget every other test in this
// file relies on implicitly) lets these prove the fix in milliseconds.
describe("runDueJobs timeouts (COR-2)", () => {
  test("a hung core job times out instead of wedging every other due job", async () => {
    ensureCoreJob("memory.maintenance", "every:1d");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();
    insertHangingCoreJob("job-hangs", "test.hangs");

    const result = await runDueJobs(runPlugin, new Date(), { "test.hangs": () => new Promise(() => {}) }, 50);
    expect(result.ran).toBe(1); // memory.maintenance still ran
    expect(result.errors).toBe(1); // the hung one counted as a failure, not a wedge

    const hungRow = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, "job-hangs")).get()!;
    expect(hungRow.lastError).toContain("exceeded its");

    const issue = listIssues().find((i) => i.source === "scheduler" && i.key === "test.hangs");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
  });

  test("a hung plugin job also times out and is attributed by package id, not just job label", async () => {
    const { row: ownerRow } = await owner();
    const scheduled = scheduleJob(ownerRow, "remember", "remember", "2099-01-01T00:00:00.000Z", { fact: "x" });
    if (!scheduled.ok) throw new Error("setup failed");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, scheduled.value.id)).run();

    const neverResolves = () => new Promise<Awaited<ReturnType<typeof runPlugin>>>(() => {});
    const result = await runDueJobs(neverResolves, new Date(), {}, 50);
    expect(result.ran).toBe(0);
    expect(result.errors).toBe(1);

    const issue = listIssues().find((i) => i.source === "scheduler" && i.key === "remember:remember");
    expect(issue).toBeDefined();
  });

  test("a job that later succeeds resolves the previously-raised timeout issue", async () => {
    insertHangingCoreJob("job-flaky", "test.flaky");
    await runDueJobs(runPlugin, new Date(), { "test.flaky": () => new Promise(() => {}) }, 50);
    expect(listIssues().find((i) => i.source === "scheduler" && i.key === "test.flaky")).toBeDefined();

    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.id, "job-flaky")).run();
    await runDueJobs(runPlugin, new Date(), { "test.flaky": () => {} }, 50);
    expect(listIssues().find((i) => i.source === "scheduler" && i.key === "test.flaky")).toBeUndefined();
  });

  test("a job that finishes comfortably inside its budget is unaffected", async () => {
    insertHangingCoreJob("job-fast", "test.fast");
    const result = await runDueJobs(runPlugin, new Date(), { "test.fast": () => {} }, 5_000);
    expect(result.ran).toBe(1);
    expect(result.errors).toBe(0);
  });
});

describe("HTTP: GET/POST /api/scheduler", () => {
  test("requires auth", async () => {
    const res = await new TestClient().get("/api/scheduler/jobs");
    expect(res.status).toBe(401);
  });

  test("a package's real host.schedule() persists a job, listed via the API", async () => {
    // remember's own recipe never calls schedule; exercised at the
    // packageHost unit level (tests/packageHost.test.ts). Here: confirm
    // the HTTP surface round-trips a job scheduleJob() itself created.
    const { client, row } = await owner();
    const scheduled = scheduleJob(row, "remember", "remember", ONE_SHOT_AT, {});
    if (!scheduled.ok) throw new Error("setup failed");

    const res = await client.get("/api/scheduler/jobs");
    const body = (await res.json()) as Array<{ id: string }>;
    expect(body.some((j) => j.id === scheduled.value.id)).toBe(true);
  });

  test("owner can run-due on demand", async () => {
    const { client } = await owner();
    ensureCoreJob("memory.maintenance", "every:1d");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();
    const res = await client.post("/api/scheduler/run-due", {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ran: number };
    expect(body.ran).toBe(1);
  });

  test("run-due is owner/admin only", async () => {
    const { client: ownerClient } = await owner();
    const created = await ownerClient.post("/api/people", { displayName: "Bramble", role: "adult", secret: "0000" });
    const adult = (await created.json()) as { id: string };
    const adultClient = new TestClient();
    await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
    const res = await adultClient.post("/api/scheduler/run-due", {});
    expect(res.status).toBe(403);
  });
});

describe("quiet core jobs (AUDIT-PERF-01)", () => {
  const makeDue = () => db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).run();
  test("a quiet job that reports nothing to do writes no jobs activity row", async () => {
    ensureCoreJob("memory.judge", "every:1m");
    makeDue();
    const result = await runDueJobs(runPlugin, new Date(), { "memory.judge": async () => ({ idle: true as const }) });
    expect(result.ran).toBe(1);
    expect(db.select().from(jobs).all().filter((row) => row.title === "memory.judge")).toHaveLength(0);
    expect(new Date(db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "memory.judge")).get()!.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  test("a quiet job that did work records one finished row, reused by the next work tick", async () => {
    ensureCoreJob("memory.judge", "every:1m");
    makeDue();
    await runDueJobs(runPlugin, new Date(), { "memory.judge": async () => undefined });
    const rows = () => db.select().from(jobs).all().filter((row) => row.title === "memory.judge");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.state).toBe("done");
    makeDue();
    await runDueJobs(runPlugin, new Date(), { "memory.judge": async () => undefined });
    expect(rows()).toHaveLength(1);
  });

  test("a failing quiet job still records its failure, and a job outside the quiet set keeps its row when idle", async () => {
    ensureCoreJob("memory.judge", "every:1m");
    ensureCoreJob("memory.maintenance", "every:1d");
    makeDue();
    const result = await runDueJobs(runPlugin, new Date(), { "memory.judge": async () => { throw new Error("boom"); }, "memory.maintenance": async () => ({ idle: true as const }) });
    expect(result.errors).toBe(1);
    const all = db.select().from(jobs).all();
    expect(all.find((row) => row.title === "memory.judge")?.state).toBe("failed");
    expect(all.find((row) => row.title === "memory.maintenance")?.state).toBe("done");
  });
});

describe("pruneFinishedSchedules (AUDIT-PERF-01)", () => {
  const day = 86_400_000;
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString();
  const add = (id: string, fields: Partial<typeof scheduledJobs.$inferInsert>) => db.insert(scheduledJobs).values({ id, kind: "core", packageId: "core", job: "reminders.fire", inputs: "{}", when: "x", recurring: false, nextRunAt: at(60), status: "done", createdAt: at(61), lastRunAt: at(60), ...fields }).run();
  const activity = (id: string, updatedDaysAgo: number) => db.insert(jobs).values({ id: `schedule:${id}`, kind: "routine", startedBy: "system", title: "t", state: "done", provenance: "{}", createdAt: at(updatedDaysAgo), updatedAt: at(updatedDaysAgo) }).run();

  test("deletes old done one-shots with their activity rows, and keeps repeating, pending, failed and recent rows", async () => {
    const { pruneFinishedSchedules } = await import("@/lib/scheduler");
    add("old-one", {}); activity("old-one", 60);
    add("old-repeat", { recurring: true, status: "pending" }); activity("old-repeat", 60);
    add("old-failed", { status: "failed" });
    add("recent-one", { lastRunAt: at(5) }); activity("recent-one", 5);
    activity("orphan-old", 90);
    activity("orphan-recent", 3);
    const result = pruneFinishedSchedules();
    expect(result).toEqual({ scheduled: 1, activity: 2 });
    const left = db.select({ id: scheduledJobs.id }).from(scheduledJobs).all().map((row) => row.id).sort();
    expect(left).toEqual(["old-failed", "old-repeat", "recent-one"]);
    const kept = db.select({ id: jobs.id }).from(jobs).all().map((row) => row.id).sort();
    expect(kept).toEqual(["schedule:old-repeat", "schedule:orphan-recent", "schedule:recent-one"]);
  });
});

describe("hot-path indexes (AUDIT-PERF-01)", () => {
  test("the four indexes exist and the due-job query uses one", async () => {
    const { sqlite } = await import("@/db");
    const names = (sqlite.query("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map((row) => row.name);
    for (const name of ["scheduled_jobs_status_next_run_idx", "device_commands_device_delivered_idx", "jobs_state_kind_idx", "conversation_turns_created_idx"]) expect(names).toContain(name);
    const plan = explainPlan(sqlite, "SELECT * FROM scheduled_jobs WHERE status = 'pending' AND next_run_at <= 'z'").join(" ");
    expect(plan).toContain("scheduled_jobs_status_next_run_idx");
  });
});
