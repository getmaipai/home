// SCHED-02 part A: the hub executor. A device_action or scene task whose executor is `hub` (a recurrence an automation
// cannot express, or Home Assistant's automation API was unavailable when it was made) runs from the scheduler's job loop
// as the core job `schedules.device.fire`. The creator's access is checked again every time it runs. Nothing here writes a
// tool audit row, a log line or an error that carries a task, entity, instance or person id (rule 6a).
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { artifacts, people, scheduledJobs, scheduledTasks } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newJobId } from "@/lib/id";
import { nextOccurrence, type JobRow } from "@/lib/scheduler";
import { effectivePermissions } from "@/lib/permissions";
import { houseInstanceLanFetch, type HouseLanFetchDeps } from "@/lib/house/connection";
import { performHouseAction, type HouseActionInput, type HouseActionResult } from "@/lib/house/act";
import type { EffectivePermission } from "@/lib/house/access";
import type { HouseEntity, HouseRegistryResult } from "@/lib/house/registry";
import { checkTargets, instancesOf, isUnknownReason, loadScheduleRegistry, scheduleActor } from "./guard";
import { trigger } from "@/lib/notifications";
import { proactivePaused } from "@/lib/proactivePause";
import { modelAllowsBackgroundTurns } from "./backgroundTurns";
import type { RunTurnNextOpts, TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import type { Surface } from "@/lib/turnShared";
import type { PersonRow } from "@/types";
import type { TaskRow } from "./store";
import { capReached, recordSpend, UNATTENDED_LIMIT_LINE } from "@/lib/unattendedUsage";
import { isMateriallyUnchanged, RESULT_TEXT_MAX, resultHash } from "./unchangedGate";

export const HUB_FIRE_JOB = "schedules.device.fire";

export type ExecutorDeps = {
  house?: HouseLanFetchDeps;
  loadRegistry?: () => Promise<HouseRegistryResult>;
  permissionsOf?: (personId: string) => EffectivePermission[];
  perform?: (entity: HouseEntity, action: HouseActionInput) => Promise<HouseActionResult>;
  now?: () => Date;
  /** W3-A: whether this model may run an unattended turn; defaults to the model record's own flag. */
  allowsBackground?: () => boolean | Promise<boolean>;
  runTurn?: (actor: PersonRow, surface: Surface, text: string, opts: RunTurnNextOpts) => Promise<TurnImmediateResult>;
};

/** The next time a hub task is due after `after`, or null when it has no further run. Recurrence is the scheduler's own `nextOccurrence`. */
export function nextRunOf(row: TaskRow, after: Date): Date | null {
  if (row.onceAt !== null) return Date.parse(row.onceAt) > after.getTime() ? new Date(row.onceAt) : null;
  if (row.time === null || row.zone === null) return null;
  return nextOccurrence({ time: row.time, days: JSON.parse(row.days ?? "[]") as number[], zone: row.zone, after });
}

/** Queues the task's next run on the scheduler's job table (one pending job per run; the handler queues the following one). */
export function queueHubRun(row: TaskRow, now: Date = new Date()): void {
  const next = nextRunOf(row, now);
  if (!next) return;
  insertFireJob(row, next, now);
}

/** How long after its time a hub one-shot may still fire when earlier attempts were skipped as unknown. */
export const ONCE_GRACE_MS = 30 * 60_000;
const RETRY_MS = 5 * 60_000;

function insertFireJob(row: TaskRow, next: Date, now: Date): void {
  db.insert(scheduledJobs).values({
    id: newJobId(), kind: "core", packageId: "core", job: HUB_FIRE_JOB, personId: row.person, inputs: JSON.stringify({ taskId: row.id }),
    when: next.toISOString(), recurring: false, nextRunAt: next.toISOString(), status: "pending", createdAt: now.toISOString(),
  }).run();
}

export function pauseTask(taskId: string, reason: "grant_revoked" | "scene_changed" | "automation_unavailable" | "owner_removed", now: Date = new Date()): void {
  db.update(scheduledTasks).set({ state: "paused", pausedReason: reason, externalRef: null, updatedAt: now.toISOString(), hlc: nextHlc() }).where(eq(scheduledTasks.id, taskId)).run();
}

/** A run that did not happen is said, in fixed words and once per task per day (rule 6a: no text or id in the words). */
async function tellFailed(row: TaskRow, now: Date): Promise<void> {
  await trigger("task.failed", {}, { personId: row.person, repeatKey: `task-failed:${row.id}:${now.toISOString().slice(0, 10)}` });
}

function inputOf(name: string, value: number | undefined): HouseActionInput { return { name, ...(value !== undefined ? { value } : {}) } as HouseActionInput; }

/** A one-shot is done only once it has fired. A skipped run keeps it active and tries again in five minutes, until 30 minutes after its time; then it has failed and the person is told. */
async function retryOnce(row: TaskRow, now: Date): Promise<void> {
  if (now.getTime() <= Date.parse(row.onceAt!) + ONCE_GRACE_MS) { insertFireJob(row, new Date(now.getTime() + RETRY_MS), now); return; }
  markFailed(row.id, now);
  await tellFailed(row, now);
}
function markFailed(taskId: string, now: Date): void {
  db.update(scheduledTasks).set({ state: "failed", updatedAt: now.toISOString(), hlc: nextHlc() }).where(eq(scheduledTasks.id, taskId)).run();
}
/** No pending run of this task other than the one in hand is left behind. */
function cancelOtherFires(taskId: string, exceptJobId: string): void {
  for (const pending of db.select().from(scheduledJobs).where(and(eq(scheduledJobs.job, HUB_FIRE_JOB), eq(scheduledJobs.status, "pending"))).all()) {
    if (pending.id !== exceptJobId && (JSON.parse(pending.inputs) as { taskId?: unknown }).taskId === taskId) db.update(scheduledJobs).set({ status: "cancelled" }).where(eq(scheduledJobs.id, pending.id)).run();
  }
}
function markDone(taskId: string, now: Date): void {
  db.update(scheduledTasks).set({ state: "done", updatedAt: now.toISOString(), hlc: nextHlc() }).where(eq(scheduledTasks.id, taskId)).run();
}

/** The core job handler. Never throws a message that names anything; a failure is recorded on the job row as plain text. */
export async function fireHubDeviceTask(job: JobRow, deps: ExecutorDeps = {}): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const taskId = (JSON.parse(job.inputs) as { taskId?: unknown }).taskId;
  const row = typeof taskId === "string" ? db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get() : undefined;
  if (!row || row.deletedAt !== null || row.state !== "active" || row.executor !== "hub") return;
  if (row.kind === "turn") { await fireHubTurnTask(job, deps); return; }

  // Queue the following run first, so a failed run never ends a repeating schedule. A one-shot is marked done only after it fires.
  const once = row.onceAt !== null;
  if (!once) queueHubRun(row, new Date(Math.max(now.getTime(), Date.parse(job.nextRunAt))));
  if (once && now.getTime() > Date.parse(row.onceAt!) + ONCE_GRACE_MS) { markFailed(row.id, now); await tellFailed(row, now); return; }

  const person = db.select({ id: people.id, role: people.role, deletedAt: people.deletedAt, enabled: people.enabled }).from(people).where(eq(people.id, row.person)).get();
  const actor = person && person.deletedAt === null && person.enabled ? scheduleActor(person) : null;
  if (!actor) { pauseTask(row.id, "grant_revoked", now); await tellFailed(row, now); return; }
  const what = JSON.parse(row.what) as { targets: string[]; action: string; value?: number };
  const registry = await (deps.loadRegistry ?? (() => loadScheduleRegistry(instancesOf(what.targets))))();
  if (!registry.ok) {
    if (once) await retryOnce(row, now);
    else await tellFailed(row, now);
    throw new Error("Home Assistant did not answer, so a scheduled home action was skipped.");
  }
  const checked = checkTargets({ actor, permissions: (deps.permissionsOf ?? effectivePermissions)(row.person), entities: registry.entities, targets: what.targets });
  // A target the registry could not show (a partial read, Home Assistant restarting) skips this run; only a real denial pauses.
  if (!checked.ok) {
    if (!isUnknownReason(checked.reason)) { pauseTask(row.id, checked.reason === "scene_changed" ? "scene_changed" : "grant_revoked", now); await tellFailed(row, now); }
    else if (once) await retryOnce(row, now);
    else await tellFailed(row, now);
    return;
  }

  const action = inputOf(what.action === "activate" ? "activate" : what.action, what.value);
  // Every check passed and a device will be reached: a one-shot is claimed (done) BEFORE it runs, so a crash mid-run can never fire it twice.
  if (once) markDone(row.id, now);
  let failed = 0;
  try {
    for (const entity of checked.entities) {
      const result = await (deps.perform ?? (async (target, act) => {
        const connection = houseInstanceLanFetch(target.instance ?? "default", deps.house);
        return connection.ok ? performHouseAction({ lanFetch: connection.lanFetch, token: connection.token, entity: target, action: act }) : { ok: false as const, kind: "unreachable" as const };
      }))(entity, action);
      if (!result.ok) failed += 1;
    }
  } catch {
    if (once) { markFailed(row.id, now); cancelOtherFires(row.id, job.id); }
    await tellFailed(row, now);
    throw new Error("A scheduled home action could not run.");
  }
  if (failed > 0) {
    if (once) { markFailed(row.id, now); cancelOtherFires(row.id, job.id); }
    await tellFailed(row, now);
    throw new Error("A scheduled home action could not reach every device.");
  }
  // A one-time action says it ran. A repeating one would tell the person every day, so it stays quiet unless it fails.
  if (once) await trigger("task.finished", {}, { personId: row.person, senderCompanionId: row.companionId });
}

/** W3-A: a scheduled turn task (row.kind "turn") runs as the person with no one present: a normal chat turn whose state carries `background`. Same order as the device path: queue the next run first, load the person, claim a one-shot before running. */
export async function fireHubTurnTask(job: JobRow, deps: ExecutorDeps = {}): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const taskId = (JSON.parse(job.inputs) as { taskId?: unknown }).taskId;
  const row = typeof taskId === "string" ? db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get() : undefined;
  if (!row || row.deletedAt !== null || row.state !== "active" || row.executor !== "hub") return;

  const once = row.onceAt !== null;
  if (!once) queueHubRun(row, new Date(Math.max(now.getTime(), Date.parse(job.nextRunAt))));
  if (once && now.getTime() > Date.parse(row.onceAt!) + ONCE_GRACE_MS) { markFailed(row.id, now); await tellFailed(row, now); return; }

  const person = db.select().from(people).where(eq(people.id, row.person)).get();
  if (!person || person.deletedAt !== null || !person.enabled) { pauseTask(row.id, "grant_revoked", now); await tellFailed(row, now); return; }
  // Pause all: the next run is already queued, so this one is only skipped. "Run now" was asked for and still runs. A one-time message has no later run, so it is told.
  if ((JSON.parse(job.inputs) as { asked?: unknown }).asked !== true && proactivePaused(person.id)) {
    if (once) { markFailed(row.id, now); await tellFailed(row, now); }
    return;
  }
  const what = JSON.parse(row.what) as { text: string };
  if (capReached(person.id)) { if (once) markFailed(row.id, now); await tellFailed(row, now); throw new Error(UNATTENDED_LIMIT_LINE); }

  // A one-shot that can not run is marked failed, so it never stays "active" with no job left to fire it.
  if (!(await (deps.allowsBackground ?? modelAllowsBackgroundTurns)())) {
    if (once) markFailed(row.id, now);
    await tellFailed(row, now);
    throw new Error("This model is not marked for unattended turns, so the scheduled message did not run.");
  }

  // Claimed (done) BEFORE the turn runs, so a crash mid-run can never fire it twice.
  if (once) markDone(row.id, now);
  // Imported late: the turn machine pulls in most of the hub, and a static import here closed a module cycle.
  const { runTurnNext } = await import("@/lib/turnMachine/turnNext");
  // PROJECT-DELIVERY-01: a task that names a project runs in a new chat inside it, so the reply and the alert's chat land there.
  // A project that is gone or no longer the person's is left out: the task still runs.
  let folderChat: { conversationId: string } | undefined;
  if (row.folderId) {
    const { createConversation } = await import("@/lib/conversationHistory");
    const { resolvePersona } = await import("@/lib/persona");
    const { currentCompanionId } = await import("@/lib/companionsApp");
    const folderPersona = row.companionId ? resolvePersona(row.companionId) : null;
    const folderCompanion = row.companionId === null ? currentCompanionId(person) : folderPersona?.id === row.companionId ? row.companionId : null;
    const made = createConversation(person, { folderId: row.folderId, companionId: folderCompanion });
    if (made.ok) folderChat = { conversationId: made.value.id };
  }
  // AUTO-04: the last delivered result is the baseline a repeating check is compared with; `always_notify` skips the comparison.
  const quietCheck = !once && !row.alwaysNotify;
  const previousResult = !quietCheck ? undefined : row.lastResultText ?? db.select({ body: artifacts.body }).from(artifacts)
    .where(and(eq(artifacts.originKind, "task"), eq(artifacts.originRef, row.id)))
    .orderBy(desc(artifacts.createdAt)).limit(1).get()?.body;
  const recordRun = (outcome: "notified" | "unchanged" | "failed", delivered?: string) => {
    db.update(scheduledTasks).set({ lastRunAt: now.toISOString(), lastOutcome: outcome, ...(delivered !== undefined ? { lastResultHash: resultHash(delivered), lastResultText: delivered.slice(0, RESULT_TEXT_MAX) } : {}) }).where(eq(scheduledTasks.id, row.id)).run();
  };
  const { resolvePersona } = await import("@/lib/persona");
  const resolved = row.companionId ? resolvePersona(row.companionId) : null;
  const savedCompanion = row.companionId === null ? undefined : resolved?.id === row.companionId ? row.companionId : null;
  const turnFailed = async () => {
    recordRun("failed");
    if (once) markFailed(row.id, now);
    await tellFailed(row, now);
  };
  let result: TurnImmediateResult;
  try {
    result = await (deps.runTurn ?? runTurnNext)(person, "chat", what.text, { ...(folderChat ?? {}), backgroundCompanionId: savedCompanion, background: { grants: () => [], taskId: row.id, ...(previousResult !== undefined ? { scheduledPreviousResult: previousResult } : {}) } });
  } catch (error) {
    await turnFailed();
    throw error;
  }
  recordSpend(person.id, { modelCalls: 1 });
  if (!result.ok) {
    await turnFailed();
    throw new Error("The scheduled message did not finish. It will run again at its next time, if it has one.");
  }
  const replyText = result.kind === "immediate" && typeof result.value?.reply?.text === "string" ? result.value.reply.text.trim() : "";
  // Same words as last time (or the model said so): nothing is delivered, and the run history records "ran, nothing new".
  if (quietCheck && (result.value.scheduled_unchanged === true || isMateriallyUnchanged(previousResult, replyText))) { recordRun("unchanged"); return; }
  recordRun("notified", replyText || undefined);
  // MADE-FOR-YOU-01: the reply is also kept as a document that names the task, so the person finds it under Made for you.
  // Rule 6: nothing here may fail the run.
  if (result.kind === "immediate") {
    try {
      const { createArtifact } = await import("@/lib/artifacts");
      const { madeTitle } = await import("@/lib/madeForYou");
      const reply = result.value.reply.text.trim();
      if (reply) createArtifact({ conversationId: result.value.conversation_id, turnId: result.value.turn_id, kind: "markdown", title: madeTitle(what.text), body: reply, createdBy: person.id, provenance: "scheduled task", origin: { kind: "task", ref: row.id } });
    } catch { /* the chat still holds the reply */ }
  }
  // The result is told in fixed words; the reply itself stays in its own chat, which the alert opens (rule 6a).
  await trigger("task.finished", {}, { personId: person.id, senderCompanionId: row.companionId, ...(result.kind === "immediate" ? { subjectTurnId: result.value.turn_id } : {}) });
}
