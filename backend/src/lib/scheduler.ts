import { retentionWithSweep } from "@/lib/codingTurnPartsErase";
import { writeDiary } from "@/lib/diary";
import { endReminderSeries, NAG_TIMES, nagAgain, nagKey, queueNextReminder, reminderInputsOf } from "@/lib/repeatReminders";
import { runNewsSummaryTick } from "@/lib/news/summary";
import { recomputeNightlyMixes, pruneReads } from "@/lib/news/records";
// The durable scheduler (platform plan 4.7): "one-shot and recurring
// jobs... persisted, survives restarts. Timers, reminders, routines,
// warming, backups and updates are all jobs." Backs host.schedule for
// real (packageHost.ts) and, separately, is what finally lets
// lib/memory.ts's runMaintenance() run on a timer instead of only by a
// manual `POST /api/memory/maintenance/run` (its own comment has named
// this exact gap since it shipped).
//
// Scope, deliberately narrower than the full 4.7 description, same
// discipline as every other slice this session: no device target (3.1's
// Device record doesn't exist), no quiet-hours policy (no settings key
// declared for it), no notification-system integration (4.13 isn't
// built; a fired job just runs and logs, the way safety.ts's HTTP route
// stands in for the turn engine that doesn't exist yet). `when`'s
// "recurrence expression" (recipe.schema.json's own words) is a
// deliberately minimal `every:<n><unit>` grammar here, not RRULE; a
// one-shot `when` is a plain ISO datetime. See this file's `parseWhen`.
//
// A real gap this file used to document as out of scope, closed in
// step 8: the Host interface's `schedule(when, job)`
// (spec/emulators/ts/host-emulator.ts) used to take no recipe inputs,
// and neither did the interpreter's own schedule-step handling - a job
// scheduled from within a recipe re-fired its package with an EMPTY
// input scope, not the inputs the original call had. Both interpreters
// (kept behaviorally identical, spec/fixtures/recipes/) and this file's
// own `host.schedule` real implementation (packageHost.ts) now carry a
// recipe's own `schedule` step's `inputs` field through for real.
import { fireHubDeviceTask } from "@/lib/schedules/executor";
import { runDueErrands } from "@/lib/errands/errand";
import { checkDueWatches } from "@/lib/priceWatch/watch";
import { checkDuePersonalWatches } from "@/lib/personalWatches";
import { checkMailRules } from "@/lib/accounts/mailRulesCheck";
import { reconcileAllInstances } from "@/lib/schedules/reconcile";
import { sweepLiveViews } from "@/lib/liveView";
import { dispatchRobotOffers, sweepRobotOffers } from "@/lib/robotOffers";
import { eq, and, lt, lte, isNull, inArray, notInArray, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { scheduledJobs, people, jobs } from "@/db/schema";
import { alarms } from "@/db/schema";
import { getSettingValueForPerson } from "@/lib/settings";
import { newJobId } from "@/lib/id";
import { isOwnerOrAdmin } from "@/lib/access";
import { runMaintenance, repairWronglyArchivedDurables, drainPendingEmbeddings } from "@/lib/memory";
import { expireReviewItems } from "@/lib/memoryReview";
import { sweepLearning } from "@/lib/learning/toldFacts";
import { embedPendingEpisodes } from "@/lib/episodes";
import { embedPendingNoteChunks } from "@/lib/notes/search";
import { roleHealth } from "@/lib/roleHealth";
import { pollActiveStackImageJobs } from "@/lib/jobProducers";
import { runJudgeBatch, runHindsightBatch, runConsolidation } from "@/lib/memoryJudge";
import { makeMissingWhisperSamples } from "@/lib/whisperSample";
import { runRetention } from "@/lib/conversationHistory";
import { runBackupAndMirror } from "@/lib/backup";
import { createJob, updateJob } from "@/lib/jobs";
import { checkLeafExpiry } from "@/lib/householdCa";
import { renewTailscaleCert } from "@/lib/tailscale";
import { checkSearxngHealth } from "@/lib/searxngHealth";
import { disableExpiredGuests, applyAgeBandChanges } from "@/lib/personLifecycle";
import { trigger, deliverHeldNotifications } from "@/lib/notifications";
import { checkDiskFull, checkMissingModelFiles } from "@/lib/storage";
import { reconcileFileStore } from "@/lib/storage/usage";
import { reclaimQueuedBlobs } from "@/lib/fileBlobs";
import { syncAllFileReferences } from "@/lib/fileContent";
import { checkForUpdates } from "@/lib/updates";
import { runListSync } from "@/lib/blocklists/listSync";
import { isStackConfigured } from "@/lib/stackEngine";
import { installPlannedToolParts } from "@/lib/toolPartsInstall";
import { purgeExpiredJournal } from "@/lib/accounts/changeJournal";
import { pruneComputerAudit } from "@/lib/computerAudit";
import { runBlocklistRefreshJob } from "@/lib/accounts/mailBlocklistJob";
import { checkStackSelfUpdate, noticeStackUpdate } from "@/lib/stackSelfUpdate";
import { stackUpdatesEnabled, checkStackUpdates, sweepStackStorage } from "@/lib/stackUpdates";
import { runReadinessWithProof } from "@/lib/engineReadiness";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { sweepFavicons } from "@/lib/favicons";
import { sweepAnswerImages } from "@/lib/answerImages/cache";
import { sweepFetchCache } from "@/lib/retrieval/fetchCache";
import { sweepPackageCache } from "@/lib/packageCache";
import { pruneExpiredSessions } from "@/lib/session";
import { localDayKey, hubTimeZone } from "@/lib/news/dayParts";
import { prefetchNewsText } from "@/lib/news/prefetch";
import { prefetchNewsPictures } from "@/lib/news/prefetchPictures";
import { runShelfTick, pruneShelf } from "@/lib/shelf/shelfJobs";
import { withTimeout } from "@maipai/core/src/withTimeout";
import { runRestoreCheck } from "@/lib/restoreCheck";
import { markBusy, markIdle } from "@/lib/perfWatch";
import { validTimeZone } from "@/lib/wallClock";
import { turnActiveWithin } from "@/lib/turnActivity";
import type { PluginOpResult } from "@/lib/plugins";
import type { PluginResult } from "@maipai/spec/interpreters/ts/recipe-interpreter.js";
import type { PersonRow } from "@/types";
import type { Result } from "@/lib/result";

// lib/plugins.ts's runPlugin isn't imported directly: plugins.ts already
// imports lib/packageHost.ts (createHost), and packageHost.ts imports
// this file (its host.schedule needs scheduleJob below), so importing
// plugins.ts here too would close a real circular-import loop. The
// caller (index.ts, or a test) passes its own runPlugin in instead.
type RunPluginFn = (id: string, actor: PersonRow, inputs: Record<string, unknown>) => Promise<PluginOpResult<PluginResult>>;

export type SchedulerOpResult<T> = Result<T, 400 | 403 | 404>;

export type JobKind = "plugin" | "core";

const RECURRENCE = /^every:(\d+)(m|h|d)$/;
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

interface ParsedWhen {
  nextRunAt: Date;
  recurring: boolean;
  intervalMs?: number;
}

/** A plain ISO datetime (one-shot) or `every:<n><m|h|d>` (recurring, a
 * deliberately minimal placeholder for a real recurrence grammar). Null
 * for anything else, including a one-shot time already in the past. */
export function parseWhen(when: string, from: Date = new Date()): ParsedWhen | null {
  const recurrence = RECURRENCE.exec(when);
  if (recurrence) {
    const n = Number(recurrence[1]);
    const unitMs = UNIT_MS[recurrence[2]!]!;
    if (n <= 0) return null;
    const intervalMs = n * unitMs;
    return { nextRunAt: new Date(from.getTime() + intervalMs), recurring: true, intervalMs };
  }
  const oneShot = new Date(when);
  if (Number.isNaN(oneShot.getTime())) return null;
  if (oneShot.getTime() < from.getTime()) return null;
  return { nextRunAt: oneShot, recurring: false };
}

/** Weekly local-wall-clock recurrence shared with ROUTINES-01. */
export function nextOccurrence(input: { time: string; days: number[]; zone: string; after: Date; skipUntil?: string | null }): Date | null {
  const [hour, minute] = input.time.split(":").map(Number) as [number, number];
  // One formatter for the whole call: building one per probe made this ~100 ms for a weekday alarm.
  const wall = new Intl.DateTimeFormat("en-US", { timeZone: input.zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const wallOf = (date: Date) => {
    const p = Object.fromEntries(wall.formatToParts(date).map((v) => [v.type, v.value])) as Record<string, string>;
    const [y, mo, d] = [Number(p.year), Number(p.month), Number(p.day)] as [number, number, number];
    return { y, mo, d, minutes: Number(p.hour) * 60 + Number(p.minute), utc: Date.UTC(y, mo - 1, d, Number(p.hour), Number(p.minute)) };
  };
  const today = wallOf(input.after);
  const base = Date.UTC(today.y, today.mo - 1, today.d);
  const skipUntil = input.skipUntil ? new Date(input.skipUntil) : null;
  // A one-time alarm rings at the next time that clock reading comes round: today, or tomorrow when today's has passed.
  for (let offset = 0; offset <= (input.days.length ? 14 : 1); offset++) {
    const dayUtc = base + offset * 86400000;
    if (input.days.length && !input.days.includes(((new Date(dayUtc).getUTCDay() + 6) % 7) + 1)) continue;
    const target = new Date(dayUtc);
    const targetY = target.getUTCFullYear(), targetM = target.getUTCMonth() + 1, targetD = target.getUTCDate();
    const targetUtc = dayUtc + (hour * 60 + minute) * 60000;
    // The zone's offset near that wall time, so the search below is a few hours wide, not a whole day.
    const guess = targetUtc - (wallOf(new Date(targetUtc)).utc - targetUtc);
    let found: Date | null = null;
    // The earliest instant on that local date at or after the wall time (a spring-forward gap rings at the first valid minute).
    for (let delta = -180; delta <= 180; delta++) {
      const candidate = new Date(guess + delta * 60000);
      const w = wallOf(candidate);
      if (w.y === targetY && w.mo === targetM && w.d === targetD && w.minutes >= hour * 60 + minute) { found = candidate; break; }
    }
    if (!found || found <= input.after || (skipUntil && found <= skipUntil)) continue;
    return found;
  }
  return null;
}

/** Computes the next scheduled occurrence of a live repeating alarm. */
export function nextAlarmOccurrence(alarm: typeof alarms.$inferSelect, after: Date): Date | null {
  if (!alarm.enabled || alarm.deletedAt || !(JSON.parse(alarm.days) as number[]).length) return null;
  const zoneValue = getSettingValueForPerson(alarm.person, "time.time_zone");
  const zone = validTimeZone(zoneValue) ? zoneValue : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return nextOccurrence({ time: alarm.time, days: JSON.parse(alarm.days) as number[], zone, after, skipUntil: alarm.skipUntil });
}

/** Schedules a "plugin" job: re-runs `packageId` for `actor` with `inputs`
 * when `when` next fires. `job` is the recipe step's own job id (or the
 * recipe id, per the interpreter's fallback), kept for display/audit,
 * not resolved to anything else here. */
export function scheduleJob(
  actor: PersonRow,
  packageId: string,
  job: string,
  when: string,
  inputs: Record<string, unknown>,
): SchedulerOpResult<{ id: string }> {
  const parsed = parseWhen(when);
  if (!parsed) return { ok: false, status: 400, error: `unrecognized or past-due "when": ${when}` };
  const id = newJobId();
  db.insert(scheduledJobs)
    .values({
      id,
      kind: "plugin",
      packageId,
      job,
      personId: actor.id,
      inputs: JSON.stringify(inputs),
      when,
      recurring: parsed.recurring,
      nextRunAt: parsed.nextRunAt.toISOString(),
      status: "pending",
      createdAt: new Date().toISOString(),
    })
    .run();
  return { ok: true, value: { id } };
}

/** Schedules a one-shot "core" job tied to one person, not a package
 * replay - step 8's own reminders/timers case (packageHost.ts's
 * `reminders.set`/`timers.set`): firing raises a notification directly
 * (CORE_JOBS below), it never re-runs any recipe. Distinct from
 * `ensureCoreJob`'s own idempotent, personId-less, usually-recurring
 * household jobs (memory maintenance, backups) - a reminder is a real
 * one-off action one person asked for, visible to them via `listJobs`'s
 * own per-person filter the same way a `scheduleJob` plugin job already
 * is. */
export function scheduleCoreJob(
  actor: PersonRow,
  job: string,
  when: string,
  inputs: Record<string, unknown>,
): SchedulerOpResult<{ id: string }> {
  const parsed = parseWhen(when);
  if (!parsed) return { ok: false, status: 400, error: `unrecognized or past-due "when": ${when}` };
  const id = newJobId();
  db.insert(scheduledJobs)
    .values({
      id,
      kind: "core",
      packageId: "core",
      job,
      personId: actor.id,
      inputs: JSON.stringify(inputs),
      when,
      recurring: parsed.recurring,
      nextRunAt: parsed.nextRunAt.toISOString(),
      status: "pending",
      createdAt: new Date().toISOString(),
    })
    .run();
  return { ok: true, value: { id } };
}

/** Idempotent: only inserts if a pending job with this `job` id doesn't
 * already exist, so calling this on every boot (index.ts) is safe. */
export function ensureCoreJob(job: string, when: string): void {
  const existing = db
    .select({ id: scheduledJobs.id })
    .from(scheduledJobs)
    .where(and(eq(scheduledJobs.kind, "core"), eq(scheduledJobs.job, job), eq(scheduledJobs.status, "pending")))
    .get();
  if (existing) return;
  const parsed = parseWhen(when);
  if (!parsed) throw new Error(`ensureCoreJob: unrecognized "when": ${when}`);
  db.insert(scheduledJobs)
    .values({
      id: newJobId(),
      kind: "core",
      packageId: "core",
      job,
      inputs: "{}",
      when,
      recurring: parsed.recurring,
      nextRunAt: parsed.nextRunAt.toISOString(),
      status: "pending",
      createdAt: new Date().toISOString(),
    })
    .run();
}

export type JobRow = typeof scheduledJobs.$inferSelect;

/** AUDIT-PERF-01: how long a finished one-shot scheduled job (and its activity row) is kept. Repeating jobs are never pruned. */
export const SCHEDULE_PRUNE_DAYS = 30;
/** Delete finished one-shot `scheduled_jobs` rows older than 30 days with their `schedule:<id>` activity rows, and any such activity
 * row left without a scheduled job. Repeating jobs, pending and failed jobs, and recent rows stay. Returns how many of each went. */
export function pruneFinishedSchedules(now: Date = new Date()): { scheduled: number; activity: number } {
  const cutoff = new Date(now.getTime() - SCHEDULE_PRUNE_DAYS * 86_400_000).toISOString();
  const old = db.select({ id: scheduledJobs.id }).from(scheduledJobs)
    .where(and(eq(scheduledJobs.status, "done"), eq(scheduledJobs.recurring, false), lt(scheduledJobs.lastRunAt, cutoff))).all();
  let activity = 0;
  for (let i = 0; i < old.length; i += 200) {
    const ids = old.slice(i, i + 200).map((row) => row.id);
    activity += db.delete(jobs).where(and(inArray(jobs.id, ids.map((id) => `schedule:${id}`)), eq(jobs.state, "done"))).returning({ id: jobs.id }).all().length;
    db.delete(scheduledJobs).where(inArray(scheduledJobs.id, ids)).run();
  }
  activity += db.delete(jobs).where(and(
    like(jobs.id, "schedule:%"),
    eq(jobs.state, "done"),
    lt(jobs.updatedAt, cutoff),
    sql`substr(${jobs.id}, 10) NOT IN (SELECT id FROM scheduled_jobs)`,
  )).returning({ id: jobs.id }).all().length;
  return { scheduled: old.length, activity };
}

/** Owner/admin see every job; anyone else sees only their own. */
export function listJobs(actor: PersonRow): JobRow[] {
  if (isOwnerOrAdmin(actor)) return db.select().from(scheduledJobs).all();
  return db.select().from(scheduledJobs).where(eq(scheduledJobs.personId, actor.id)).all();
}

export function cancelJob(actor: PersonRow, id: string): SchedulerOpResult<true> {
  const row = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "job not found" };
  if (row.personId !== actor.id && !isOwnerOrAdmin(actor)) {
    return { ok: false, status: 403, error: "cannot cancel another person's job" };
  }
  // Cancelling only ever means "don't run this pending job." Without
  // this check, cancelling an already-"done" job flips it to
  // "cancelled" after the fact, corrupting the one field (status) an
  // operator or future UI would read to answer "did this actually run."
  if (row.status !== "pending") {
    return { ok: false, status: 400, error: `job ${id} is already ${row.status}, not pending` };
  }
  db.update(scheduledJobs).set({ status: "cancelled" }).where(eq(scheduledJobs.id, id)).run();
  const series = row.job === "reminders.fire" ? reminderInputsOf(row).taskId : undefined;
  if (series) endReminderSeries(series);
  return { ok: true, value: true };
}

// void | Promise<void>, not void alone: memory.embedding_retry (step 5,
// session-a-intelligence.md) is the first core job whose work is
// genuinely async (drainPendingEmbeddings awaits a real embed() call).
// `await handler(row)` below resolves a plain void return immediately,
// so the three pre-existing synchronous handlers are unaffected. Named as
// its own type because a core job beyond the built-ins here can also be
// injected by the caller (index.ts's own "packages.smoke" ->
// lib/smoke.ts's runAllSmokeTests(), session-d-packages-and-store.md
// step 1) via `extraCoreJobs` below - importing lib/smoke.ts directly
// from this file would recreate the exact plugins.ts/packageHost.ts
// import cycle this file's own header already avoids for runPlugin:
// smoke.ts imports lib/plugins.ts, which imports lib/packageHost.ts,
// which imports this file for scheduleJob(). index.ts, the composition
// root, already imports both freely, so it injects the handler instead -
// the same dependency-injection shape `runPluginFn` already uses.
// `(row: JobRow)`, not `()` (step 8): reminders.fire/timers.fire below
// need the row's own personId and inputs to know WHO to notify and
// WHAT about - every pre-existing handler ignores the parameter it
// wasn't written to take, a safe widen (TS structurally allows a
// fewer-parameter function wherever a more-parameter one is expected).
type CoreJobHandler = (row: JobRow) => void | Promise<void | CoreJobIdle>;

/** AUDIT-PERF-01: a handler of a QUIET_CORE_JOBS job returns this when its tick found nothing to do; the run then writes no `jobs`
 * activity row. Such a job also writes no "running" row up front, so a tick that does work records one finished row. */
export type CoreJobIdle = { idle: true };
const IDLE: CoreJobIdle = { idle: true };
const QUIET_CORE_JOBS = new Set(["notifications.deliver_held", "robot.offers.tick", "memory.embedding_retry", "memory.judge", "memory.hindsight", "memory.follow_through", "news.full_text.prefetch", "stack.image_jobs", "talent.history.refresh", "voice.whisper_samples", "ratings.sweep", "coding.parts_sweep", "coding.checks_watch", "youtube.exits.watch"]);
let talentShowsDuePromise: Promise<void> | null = null;
export function isQuietCoreJob(job: string): boolean { return QUIET_CORE_JOBS.has(job); }
const PERSON_BUSY_WINDOW_MS = 90_000;

const CORE_JOBS: Record<string, CoreJobHandler> = {
  "media.youtube_follows": async () => { const { runDueYouTubeChecks } = await import("@/lib/media/youtubeSaved"); const { runYouTubeExport } = await import("@/lib/media/youtubeExport"); const { getHouseholdSettingValue } = await import("@/lib/settings"); await runDueYouTubeChecks(); if (String(getHouseholdSettingValue("youtube.export.folder") ?? "").trim()) { const { db } = await import("@/db"); const { people } = await import("@/db/schema"); const admin = db.select().from(people).all().find((person) => person.role === "owner" || person.role === "admin"); if (admin) await runYouTubeExport(admin as never); } return IDLE; },
  "youtube.exits.watch": async () => { const { checkYouTubeExitNotices } = await import("@/lib/youtubeExitNotice"); await checkYouTubeExitNotices(); return IDLE; },
  // RATE-INGEST-01 (RULES.md C9): stored content is rated here, in the background, never while a person waits for a list.
  "ratings.sweep": async () => {
    const { runRatingsSweep } = await import("@/lib/filter/ratingsSweep");
    return (await runRatingsSweep()) === 0 ? IDLE : undefined;
  },
  // CODE-08 (C12): the bounded divergence check of the chat copy of Code messages; counts only, repairs by rerunning the copy writer, never throws.
  // CODE-PR-05: the checks watcher; reads the checks of pushed branches with a stored pull request on a paced schedule, one quiet tick a minute, idle when nothing is due.
  "coding.checks_watch": async () => {
    const { runChecksWatch } = await import("@/lib/codingChecksWatch");
    return (await runChecksWatch()).idle ? IDLE : undefined;
  },
  "coding.parts_sweep": async () => {
    const { runPartsSweep } = await import("@/lib/codingTurnPartsSweep");
    const r = await runPartsSweep();
    return r.sessionsDiverged === 0 ? IDLE : undefined;
  },
  "notifications.deliver_held": async () => { return (await deliverHeldNotifications()) === 0 ? IDLE : undefined; },
  // INITIATIVE-01: send the queued robot offers whose gates pass, after closing the expired ones into the centre (so a backoff sees them).
  "robot.offers.tick": async () => {
    const { dispatchRobotNotices } = await import("@/lib/robotNoticeQueue");
    await dispatchRobotNotices();
    const closed = await sweepRobotOffers();
    const dispatched = dispatchRobotOffers();
    const views = sweepLiveViews();
    return closed.length === 0 && dispatched.sent.length === 0 && views.length === 0 ? IDLE : undefined;
  },
  // MEM-09: hourly so a notice skipped for quiet hours goes out when they end; the lib sends at most one a day per person.
  "memory.follow_through": async () => {
    const { runFollowThroughSweep } = await import("@/lib/memoryFollowThrough");
    return (await runFollowThroughSweep()) === 0 ? IDLE : undefined;
  },
  "memory.maintenance": () => {
    const result = runMaintenance();
    expireReviewItems(); // MEM-03: held facts older than 30 days go
    const wronglyArchivedDurables = repairWronglyArchivedDurables();
    const learned = sweepLearning(new Date().toISOString()); // unconfirmed guesses past 30 or 90 days go; faded facts step down
    console.log(`memory.maintenance archived=${result.archived} wrongly_archived_durable=${wronglyArchivedDurables} learning_deleted=${learned.deleted} learning_changed=${learned.changed}`);
  },
  "talent.life.tick": async () => {
    const [{ listHouseholdCompanionIds }, { allCompanions }, { isCompanionFork, isChosenSynth, ownerActor, synthById }, { isOnAir, tickLife }] = await Promise.all([
      import("@/lib/householdCompanions"), import("@/lib/robotCompanion"), import("@/lib/synths"), import("@/lib/talent/life"),
    ]);
    const started = Date.now();
    let synths = 0, beats = 0, errors = 0;
    const ids = [...new Set([...listHouseholdCompanionIds(), ...allCompanions().map((companion) => companion.id)])];
    const today = localDayKey(new Date(), hubTimeZone());
    for (const id of ids) {
      const synth = synthById(id);
      if (!synth?.life.enabled || (!isOnAir(id) && !isCompanionFork(id) && !isChosenSynth(id))) continue;
      const actor = ownerActor(synth);
      if (!actor) continue;
      synths++;
      try { if (await tickLife(synth, actor, today) === "beat") beats++; } catch { errors++; }
    }
    console.log(`talent.life.tick synths=${synths} beats=${beats} errors=${errors} ms=${Date.now() - started}`);
  },
  "talent.history.refresh": async () => {
    const [{ listHouseholdCompanionIds }, { allCompanions }, { ownerActor, synthById }, { researchSynth }, { talentResearchRuns }] = await Promise.all([
      import("@/lib/householdCompanions"), import("@/lib/robotCompanion"), import("@/lib/synths"), import("@/lib/talent/researcher"), import("@/db/schema"),
    ]);
    const { db } = await import("@/db");
    const started = Date.now(); let synths = 0, facts = 0, views = 0, errors = 0;
    const ids = [...new Set([...listHouseholdCompanionIds(), ...allCompanions().map((companion) => companion.id)])];
    for (const id of ids) {
      const synth = synthById(id);
      if (!synth || synth.forked_from || synth.based_on.kind !== "real_person") continue;
      const actor = ownerActor(synth); if (!actor) continue;
      const last = db.select().from(talentResearchRuns).where(eq(talentResearchRuns.synthId, synth.id)).all().sort((a, b) => b.ranAt.localeCompare(a.ranAt))[0];
      const age = last ? Date.now() - Date.parse(last.ranAt) : Number.POSITIVE_INFINITY;
      if (synth.based_on.refresh !== "1d" && age < 7 * 86_400_000) continue;
      synths++;
      try { const result = await researchSynth(synth, actor, { since: last?.ranAt.slice(0, 10) ?? null }); facts += result.facts; views += result.views; } catch { errors++; }
    }
    console.log(`talent.history.refresh synths=${synths} facts=${facts} views=${views} errors=${errors} ms=${Date.now() - started}`);
    return synths === 0 ? IDLE : undefined;
  },
  "talent.shows.due": async () => {
    if (talentShowsDuePromise) return talentShowsDuePromise;
    talentShowsDuePromise = (async () => {
    const { getHouseholdSettingValue } = await import("@/lib/settings");
    if (getHouseholdSettingValue("talent.shows.enabled") !== true) return;
    const { dueShows, makeEpisode } = await import("@/lib/talent/shows");
    const started = Date.now(); let due = 0, made = 0, errors = 0;
    for (const entry of dueShows(new Date())) {
      due++;
      try { await makeEpisode(entry.owner, entry.production.id); made++; } catch { errors++; }
    }
    console.log(`talent.shows.due due=${due} made=${made} errors=${errors} ms=${Date.now() - started}`);
    })().finally(() => { talentShowsDuePromise = null; });
    return talentShowsDuePromise;
  },
  "scheduler.prune": () => { pruneFinishedSchedules(); pruneComputerAudit(); },
  "conversation.retention": () => {
    retentionWithSweep(runRetention); // CODE-08: then up to 500 unreachable part rows per tick, in its own guard
  },
  "backup.run": async () => {
    await runBackupAndMirror();
  },
  // SAFE-03: weekly restore check of the newest backup into a temp folder. Records its own result and never throws.
  "backup.restore_check": async () => { await runRestoreCheck(); },
  // TOOLS-AUTO-01: a required or recommended tools part (SponsorSieve) installs itself after the speech models are present.
  "tools.install_planned": async () => { await installPlannedToolParts(); },
  // ACTION-UNDO-03: expired change-journal rows go away; the mail, events and contacts they describe never do.
  "journal.purge": async () => { purgeExpiredJournal(); },
  // The diary of notable moments: writes yesterday's entry and deletes entries older than a week.
  "diary.daily": async () => { writeDiary(); },
  // MAIL-ANALYZE-01 part D: weekly mirror of the public scam-site blocklists; no-op unless the household setting is on.
  "mail.blocklist_refresh": async () => { await runBlocklistRefreshJob(); },
  // MAIL-ANALYZE-06: approved local mail rules run on the mail that arrived since the last sync.
  "mail.rules_check": async () => { await checkMailRules(); },
  "storage.check_disk_full": async () => {
    await checkDiskFull();
    await checkMissingModelFiles();
  },
  // STORE-CAP-01: bytes on disk with no File record, or a record with no
  // bytes - reported as a health item, never purged (lib/storage/usage.ts's
  // reconcileFileStore()).
  "storage.reconcile_files": async () => {
    await reclaimQueuedBlobs(); // LIBRARY-DEDUP-01: duplicate copies the migration folded into one stored file
    syncAllFileReferences(); // and any reference row a write path missed
    reconcileFileStore();
  },
  // MINOR-SEARCH-01e-4: blocked-site lists. Hourly tick; the job itself keeps the daily (or hourly until the
  // first load) schedule and the back-off, and makes no connection when no list is in use.
  "lists.sync": async () => {
    await runListSync();
  },
  "updates.check": async () => {
    await checkForUpdates();
  },
  // HOME-STACK-05: the maintenance the Stack does not schedule for
  // itself (stack/docs/integrations.md) - gated on the household's own
  // stack.updates.enabled (a Stack setting, read live through the
  // client, never mirrored into Home's own registry) on top of the
  // standing engines.stack.url gate, so a configured-but-opted-out
  // Stack still runs nothing here.
  "stack.updates.maintenance": async () => {
    if (!isStackConfigured() || !(await stackUpdatesEnabled())) return;
    const check = await checkStackUpdates();
    console.log(check.ok ? `[stack-updates] catalog check ok, ${check.value.engines.length} engine(s)` : `[stack-updates] catalog check failed: ${check.error}`);
    const self = await checkStackSelfUpdate();
    console.log(self ? `[stack-updates] stack release check ok, installed ${self.installed}, available ${self.available ?? "none"}` : "[stack-updates] stack release check unavailable");
    const readiness = await runReadinessWithProof();
    console.log(readiness.ok ? `[stack-updates] readiness check ${readiness.run.ok ? "ok" : "failed"}: ${readiness.run.reason ?? "no reason given"}; structured output ${readiness.structured}` : `[stack-updates] readiness check failed: ${readiness.error}`);
    const sweep = await sweepStackStorage();
    console.log(sweep.ok ? `[stack-updates] storage sweep removed ${sweep.value.removed.length} blob(s)` : `[stack-updates] storage sweep failed: ${sweep.error}`);
  },
  // STACK-SELFUPDATE-HOME-02: the Stack's own newer release, from its self-update read (no network leaves the home). The Stack's check is on by default
  // and its own schedule finds the release; this only tells the household once per release and never updates anything.
  "stack.self_update_notice": async () => {
    if (!isStackConfigured()) return IDLE;
    return (await noticeStackUpdate()) === "none" ? IDLE : undefined;
  },
  "stack.image_jobs": async () => {
    const polled = await pollActiveStackImageJobs();
    // Style installs are Stack jobs now (STACK-LORAS-01): Home reconciles none of them.
    return polled === 0 ? IDLE : undefined;
  },
  // WHISPER-01: every household voice gets its whisper sample as soon as the recorded engine is installed, so nobody waits for the first whisper.
  "voice.whisper_samples": async () => {
    const { made, missing } = await makeMissingWhisperSamples();
    return made === 0 && missing === 0 ? IDLE : undefined;
  },
  "memory.embedding_retry": async () => {
    // VISION-EVICT-01: while the Stack says the embed role has no installed model there is nothing to retry; asking every minute made the Stack try to start the
    // missing engine each time. The job resumes by itself once the role is installed (the next tick reads it ready).
    const embedRole = await roleHealth("embed");
    if (embedRole.availability === "unavailable" && embedRole.cause === "not_installed") return IDLE;
    const drained = await drainPendingEmbeddings();
    const episodes = await embedPendingEpisodes();
    const noteChunks = await embedPendingNoteChunks();
    return drained.embedded === 0 && drained.stillPending === 0 && episodes === 0 && noteChunks === 0 ? IDLE : undefined;
  },
  // Step 6: the memory judge's own batch tick and the weekly consolidate
  // sweep (lib/memoryJudge.ts). Both real LLM-touching core jobs, unlike
  // the pure-code entries above - a slow or down chat model just means
  // this tick's batch takes longer or a turn's own attempt counter ticks
  // up, never a stuck scheduler (runDueJobsUnguarded's own in-flight
  // guard already serializes overlapping ticks).
  "memory.judge": async () => {
    const batch = await runJudgeBatch();
    return batch.processed === 0 ? IDLE : undefined;
  },
  "memory.hindsight": async () => {
    const batch = await runHindsightBatch();
    return batch.processed === 0 ? IDLE : undefined;
  },
  "memory.consolidate": async () => {
    await runConsolidation();
  },
  // KS-05: the news shelf. A poll tick that fetches only what is due and only
  // while the house is quiet (lib/shelf/shelfPoller.ts), and a daily prune
  // to the household's retention (news.retention_days).
  "news.full_text.prefetch": async () => {
    const texts = await prefetchNewsText();
    const pictures = await prefetchNewsPictures();
    return texts === 0 && pictures === 0 ? IDLE : undefined;
  },
  "news.shelf.summaries": async () => { await runNewsSummaryTick(); },
  "news.shelf.poll": async () => {
    await runShelfTick();
    recomputeNightlyMixes();
  },
  "news.shelf.prune": async () => {
    pruneShelf();
    pruneReads();
  },
  // Session F (platform and trust), step 5: lib/householdCa.ts's own
  // "rotation as a Repairs item" - a real Repairs warning well before the
  // hub's own TLS leaf certificate actually expires.
  "householdCa.check_leaf_expiry": async () => {
    await checkLeafExpiry();
  },
  "tailscale.renew_certificate": async () => {
    await renewTailscaleCert();
  },
  // Jesse, 2026-09-07: "we need to be able to detect if search is down,
  // outdated, or simply not returning results - or if the URL is
  // invalid - and notify on all of those." lib/searxngHealth.ts's own
  // header has the full reasoning; a no-op every tick a household hasn't
  // configured web search at all, same posture as every other optional
  // integration.
  "websearch.check_searxng_health": async () => {
    await checkSearxngHealth();
  },
  // Step 7: person.schema.json's own "past this timestamp a guest
  // profile stops signing in on its own" - daily is plenty, the same
  // cadence householdCa's own 30-day warning window uses for a much
  // tighter check.
  "people.disable_expired_guests": () => {
    disableExpiredGuests();
  },
  // Retired date-driven aging job: keep persisted schedules harmless.
  "people.apply_age_band_changes": async () => {
    await applyAgeBandChanges();
  },
  "sessions.prune_expired": () => {
    pruneExpiredSessions();
  },
  // SRC-ICON-01: the favicon cache's own daily sweep (lib/favicons.ts) -
  // an entry nobody has opened in 30 days goes, and the whole cache
  // stays under its 20 MB ceiling. Same daily cadence as the other
  // per-day maintenance jobs above; a favicon changing that rarely
  // needs no tighter check.
  "favicons.sweep": () => {
    sweepFavicons();
  },
  // PRICEWATCH-01: each watch is read at most once every six hours.
  "watch.check": async () => { await checkDueWatches(); },
  "personal_watch.check": async () => { await checkDuePersonalWatches(); },
  // ERRAND-01: one step of each working errand.
  "errand.tick": async () => { await runDueErrands(); },
  "answer_images.sweep": () => {
    sweepAnswerImages();
  },
  // KS-07: the search fetch cache in knowledge.db - expired rows go, then the least recently used until it
  // fits search.fetch_cache_gb.
  "fetch_cache.sweep": () => {
    sweepFetchCache();
  },
  "package_cache.sweep": () => {
    sweepPackageCache();
  },
  // Step 8: reminders/timers (packageHost.ts's `reminders.set`/
  // `timers.set`, scheduled via scheduleCoreJob above) fire by raising
  // their declared notification directly - never a recipe replay, the
  // real fix for "a recipe's own schedule step can't branch on whether
  // it's being asked to set a reminder or fire one" (recipe.schema.json
  // has no conditional step). `row.personId` is always set:
  // scheduleCoreJob's own only caller path.
  "reminders.fire": async (row) => {
    const { task, taskId, nag, from, untilDone } = reminderInputsOf(row);
    const on = untilDone === true || !!row.personId && getSettingValueForPerson(row.personId, "reminders.repeat_until_done") === true;
    // REMIND-NAG-01: a reminder already coming back is dropped quietly once the person turns the switch off.
    if (nag && !on) return;
    // The next occurrence is queued before the alert, so a failed send never ends a series. A repeat of one occurrence queues none.
    if (taskId && !nag) queueNextReminder(taskId, new Date(Math.max(Date.now(), Date.parse(row.nextRunAt))), untilDone);
    if (on) nagAgain(row, nag?.left ?? NAG_TIMES);
    // REMIND-OTHER: the sender's name goes with the words, and a recipient who muted that sender is not told.
    const sender = from ? db.select({ name: people.displayName }).from(people).where(eq(people.id, from)).get() : undefined;
    await trigger("remind.due", { task: sender ? `${task ?? ""} (${sender.name})` : task ?? "" }, { personId: row.personId ?? undefined, ...(from ? { mutedSenderId: from } : {}), ...(on ? { repeatKey: nagKey(row) } : {}) });
  },
  "alarms.fire": async (row) => {
    const { task, alarmId } = JSON.parse(row.inputs) as { task: string; alarmId?: string };
    // An alarm with no label of its own is stored as "Alarm"; the line reads "Alarm" (or "Alarma"), never "Alarm: Alarm".
    const labelled = !!task && task !== "Alarm";
    await trigger("alarm.due", labelled ? { task } : { task: "Alarm", labelled: "no" }, { personId: row.personId ?? undefined, subjectJobId: row.id });
    if (alarmId) {
      const alarm = db.select().from(alarms).where(eq(alarms.id, alarmId)).get();
      if (alarm && !alarm.deletedAt && alarm.enabled) {
        const days = JSON.parse(alarm.days) as number[];
        if (!days.length) {
          db.update(alarms).set({ enabled: false, updatedAt: new Date().toISOString() }).where(eq(alarms.id, alarm.id)).run();
          db.update(scheduledJobs).set({ status: "done", lastRunAt: new Date().toISOString() }).where(eq(scheduledJobs.id, row.id)).run();
        }
        else {
          const next = nextAlarmOccurrence(alarm, new Date(Math.max(Date.now(), Date.parse(row.nextRunAt))));
          if (next) db.update(scheduledJobs).set({ nextRunAt: next.toISOString(), when: next.toISOString(), status: "pending", lastRunAt: null }).where(eq(scheduledJobs.id, row.id)).run();
          else db.update(scheduledJobs).set({ status: "done", lastRunAt: new Date().toISOString() }).where(eq(scheduledJobs.id, row.id)).run();
        }
      }
    }
  },
  // SCHED-02: a device schedule the hub runs itself (executor hub); the creator's access is rechecked each run.
  "schedules.device.fire": async (row) => { await fireHubDeviceTask(row); },
  // SCHED-02: every 5 minutes, one list read and one registry read per Home Assistant instance, and nothing when no automation task exists.
  "schedules.reconcile": async () => { await reconcileAllInstances(); },
  "timers.fire": async (row) => {
    const { label } = JSON.parse(row.inputs) as { label: string };
    await trigger("timer.done", { duration_text: label }, { personId: row.personId ?? undefined });
  },
};

// Keep model calls and heavy Stack work pending while a household turn is live or recent.
// Delivery and time-critical jobs must remain runnable during turns.
const DEFERRABLE_CORE_JOBS = new Set([
  "backup.restore_check",
  "talent.life.tick",
  "talent.history.refresh",
  "talent.shows.due",
  "tools.install_planned",
  "stack.updates.maintenance",
  "stack.image_jobs",
  "voice.whisper_samples",
  "memory.embedding_retry",
  "memory.judge",
  "memory.hindsight",
  "memory.consolidate",
  "news.full_text.prefetch",
  "news.shelf.summaries",
  "news.shelf.poll",
]);

// A code review (2026-09-05, the same pass that made this function async
// so a `fetch` step could really await host.fetch) found the "no
// concurrent invocations" guarantee this function's own header comment
// claims was true only by accident, back when the function was
// synchronous - JS's single-threaded execution made re-entry physically
// impossible then. Once a job can await a real host.fetch for up to
// 10 seconds, index.ts's 60s interval firing again mid-run, or a manual
// POST /scheduler/run-due landing while the interval is also mid-run,
// both become real: two runs would SELECT the same still-"pending" row
// (the status/nextRunAt UPDATE only happens after the awaited plugin
// resolves) and fire a one-shot job twice, or race a recurring job's own
// reschedule math. This module-level in-flight guard makes every caller
// share the SAME run instead: a second call while one is already running
// gets back the exact same promise (and so the exact same real result)
// rather than starting a duplicate pass over the same due rows.
let inFlight: Promise<{ ran: number; errors: number }> | null = null;

// A person's alarm, reminder or timer must go off on time, so these jobs run in their own lane with their own in-flight guard: a
// background job that is slow or stuck (on 2026-10-29 the news poll held the one shared loop and an alarm waited behind it) never
// holds one back. The general loop leaves them out so a job is never run by both lanes.
/** WORKBENCH-01: `bun run workbench` (scripts/dev.sh) starts a long-running development hub on the Stack the live hub shares, with
 * MAIPAI_WORKBENCH=1. There these jobs stay pending and never run: each one starts heavy Stack work (warming models, making a show,
 * a companion's daily life, engine updates) or reaches outside the hub (devices through Home Assistant, the Tailscale certificate,
 * the update check). Everything a person starts by hand still works. */
export const WORKBENCH_SKIPPED_JOBS = ["packages.warm", "stack.updates.maintenance", "talent.life.tick", "talent.history.refresh", "talent.shows.due",
  "schedules.device.fire", "schedules.reconcile", "tailscale.renew_certificate", "updates.check", "voice.whisper_samples", "watch.check", "errand.tick", "mail.rules_check", "coding.checks_watch"] as const;
export function isWorkbench(env: Record<string, string | undefined> = process.env): boolean {
  return env.MAIPAI_WORKBENCH === "1";
}

const TIME_CRITICAL_JOBS = ["alarms.fire", "reminders.fire", "timers.fire", "schedules.device.fire"] as const;
let criticalInFlight: Promise<{ ran: number; errors: number }> | null = null;

/** Simulates a process restart in scheduler tests without waiting for a hung handler. */
export function __resetCriticalInFlightForTests(): void { criticalInFlight = null; }

/** Runs only the due alarms, reminders and timers. Safe to call often and while the general loop is busy. */
export function runTimeCriticalJobs(
  runPluginFn: RunPluginFn,
  now: Date = new Date(),
  extraCoreJobs: Record<string, CoreJobHandler> = {},
): Promise<{ ran: number; errors: number }> {
  if (criticalInFlight) return criticalInFlight;
  criticalInFlight = runDueJobsUnguarded(runPluginFn, now, extraCoreJobs, JOB_TIMEOUT_MS, "critical").finally(() => {
    criticalInFlight = null;
  });
  return criticalInFlight;
}

// COR-2 (code review, 2026-09-06): one hung job (a wedged llama-server a
// memory.judge/memory.consolidate tick awaited with no timeout of its
// own - now fixed at the LLM client itself, spec/llm/ts/client.ts, but
// this is the generic backstop for anything else that can hang: a stuck
// plugin, a future core job) used to wedge this file's own single
// `inFlight` promise forever - every OTHER due job (backup.run,
// conversation.retention, householdCa.check_leaf_expiry, every plugin
// job) silently never ran again until the process restarted, with
// nothing anywhere raising a Repairs issue for it. A per-job timeout
// can't truly cancel a stuck promise (nothing here owns an
// AbortController for an arbitrary CoreJobHandler), but it does let the
// LOOP move on to the next due job instead of waiting on this one
// forever - the actual bug this closes.
//
// Generous on purpose, not a tight leash: a background review of the
// first version of this fix (120_000ms, the same magnitude as
// chatComplete's own per-call timeout) found memory.judge alone can
// legitimately issue up to 50 turns' worth of sequential LLM calls in
// one tick (MAX_JUDGE_BATCH_TURNS, lib/memoryJudge.ts), and
// runAllSmokeTests's packages.smoke job runs every bundled package's
// deno_test check (each up to 60s, lib/smoke.ts) one after another -
// either could genuinely, healthily exceed a 120s outer budget with
// nothing actually hung, firing a false timeout and a spurious Repairs
// issue. 20 minutes comfortably covers both real worst cases while still
// bounding a truly wedged job to well under "forever."
const JOB_TIMEOUT_MS = 1_200_000;
const ISSUE_SOURCE = "scheduler";

class JobTimeoutError extends Error {}

function withJobTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return withTimeout(promise, ms, () => new JobTimeoutError(`${label} exceeded its ${ms}ms budget`));
}

/** Fires every pending job whose nextRunAt has passed. A recurring job's
 * next fire is computed from its own recurrence interval, not from "now",
 * so a late tick doesn't compress the schedule. A one-shot job never
 * retries: a failure is recorded on the row and it's marked done, the
 * same "never a silent retry loop" choice lib/memory.ts's forget() makes
 * for its own one-shot erasure. */
export function runDueJobs(
  runPluginFn: RunPluginFn,
  now: Date = new Date(),
  extraCoreJobs: Record<string, CoreJobHandler> = {},
  jobTimeoutMs: number = JOB_TIMEOUT_MS,
): Promise<{ ran: number; errors: number }> {
  // The time-critical lane starts first and is never held by the general one; a caller gets both lanes' totals.
  const critical = runTimeCriticalJobs(runPluginFn, now, extraCoreJobs);
  if (!inFlight) {
    inFlight = runDueJobsUnguarded(runPluginFn, now, extraCoreJobs, jobTimeoutMs, "general").finally(() => {
      inFlight = null;
    });
  }
  return Promise.all([critical, inFlight]).then(([c, g]) => ({ ran: c.ran + g.ran, errors: c.errors + g.errors }));
}

// getmaipai/home#63: memory.judge/memory.consolidate can each hold the
// shared chat engine for real time (a judge tick's own extraction call
// alone measured 2 to 4.7 seconds of contention with a live turn) - a
// household's own reminder or timer firing in the SAME tick must never
// wait behind that. A stable sort (Array.prototype.sort's own guarantee)
// moves just those two jobs to the end, leaving every other pair's
// relative order (including two reminders due at once) exactly as the
// query returned it. A plain, exported function (not inlined into
// runDueJobsUnguarded below) so the ordering rule itself is directly
// testable without running real jobs.
const LOW_PRIORITY_CORE_JOBS = new Set(["backup.restore_check", "voice.whisper_samples", "memory.judge", "memory.hindsight", "memory.consolidate", "news.shelf.poll", "news.shelf.prune", "news.shelf.summaries", "news.full_text.prefetch", "ratings.sweep"]);
export function sortDueJobsForPriority<T extends { job: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => Number(LOW_PRIORITY_CORE_JOBS.has(a.job)) - Number(LOW_PRIORITY_CORE_JOBS.has(b.job)));
}

async function runDueJobsUnguarded(
  runPluginFn: RunPluginFn,
  now: Date,
  extraCoreJobs: Record<string, CoreJobHandler>,
  jobTimeoutMs: number,
  lane: "general" | "critical",
): Promise<{ ran: number; errors: number }> {
  const laneFilter = and(lane === "critical"
    ? and(eq(scheduledJobs.kind, "core"), inArray(scheduledJobs.job, [...TIME_CRITICAL_JOBS]))
    : notInArray(scheduledJobs.job, [...TIME_CRITICAL_JOBS]),
  isWorkbench() ? notInArray(scheduledJobs.job, [...WORKBENCH_SKIPPED_JOBS]) : undefined);
  const due = sortDueJobsForPriority(
    db
      .select()
      .from(scheduledJobs)
      .where(and(eq(scheduledJobs.status, "pending"), lte(scheduledJobs.nextRunAt, now.toISOString()), laneFilter))
      .all(),
  );

  let ran = 0;
  let errors = 0;
  for (const row of due) {
    // Leave model/heavy core work pending while a household turn is live or recent.
    // Time-critical jobs run in their separate lane and never reach this gate.
    if (lane === "general" && row.kind === "core" && DEFERRABLE_CORE_JOBS.has(row.job) && turnActiveWithin(PERSON_BUSY_WINDOW_MS)) continue;
    // core jobs are unique by name; a plugin job's own `job` label isn't
    // guaranteed unique ACROSS packages, so it's qualified by packageId
    // too - the same key shape lib/denoHost.ts's own Repairs issues use
    // (source "packages.deno", key <package id>).
    const issueKey = row.kind === "core" ? row.job : `${row.packageId}:${row.job}`;
    let error: string | null = null;
    const activityId = `schedule:${row.id}`;
    const quiet = row.kind === "core" && QUIET_CORE_JOBS.has(row.job);
    let idle = false;
    const writeActivity = (state: "running" | "done" | "failed", phase: string, failed: boolean) => {
      const priorActivity = db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, activityId)).get();
      if (priorActivity) updateJob(activityId, { state, progress: { phase }, errorKind: failed ? "failed" : null, raw: null });
      else createJob({ id: activityId, kind: row.kind === "core" && row.job === "backup.run" ? "backup" : "routine", startedBy: row.personId ?? "system", forPerson: row.personId, title: row.job, state, progress: { phase }, conversationId: null, resultRef: null, waitingReason: null, errorKind: failed ? "failed" : null, raw: null, provenance: { producer: "scheduler", sourceId: row.id } });
    };
    if (!quiet) writeActivity("running", "running", false);
    const busyName = row.kind === "core" ? row.job : `scheduler:${row.packageId}:${row.job}`;
    markBusy(busyName);
    // TRUTH-04: claim a one-shot job in the database BEFORE its handler runs. Today the row is only written after the awaited
    // handler resolves, so a hub that stops in between leaves the row still "pending" and past due, and the next start fires the
    // same reminder or alarm a second time. Claiming first means a stop costs the result record, never a second fire. The claim is
    // scoped to rows still pending, so a job another lane already took is left alone. Recurring jobs keep their own reschedule
    // math below untouched.
    const claimInputs = row.job === "alarms.fire" ? JSON.parse(row.inputs || "{}") as { alarmId?: string } : {};
    const claimAlarm = claimInputs.alarmId ? db.select().from(alarms).where(eq(alarms.id, claimInputs.alarmId)).get() : undefined;
    const repeatingAlarm = !!claimAlarm && !!(JSON.parse(claimAlarm.days) as number[]).length && claimAlarm.enabled && !claimAlarm.deletedAt;
    if (repeatingAlarm) {
      const next = nextAlarmOccurrence(claimAlarm, new Date(Math.max(Date.now(), Date.parse(row.nextRunAt))));
      if (next) db.update(scheduledJobs).set({ status: "pending", nextRunAt: next.toISOString(), when: next.toISOString(), lastRunAt: now.toISOString() }).where(and(eq(scheduledJobs.id, row.id), eq(scheduledJobs.status, "pending"))).run();
      else db.update(scheduledJobs).set({ status: "done", lastRunAt: now.toISOString() }).where(and(eq(scheduledJobs.id, row.id), eq(scheduledJobs.status, "pending"))).run();
    } else if (!row.recurring) {
      db.update(scheduledJobs)
        .set({ status: "done", lastRunAt: now.toISOString() })
        .where(and(eq(scheduledJobs.id, row.id), eq(scheduledJobs.status, "pending")))
        .run();
    }
    try {
      if (row.kind === "core") {
        const handler = extraCoreJobs[row.job] ?? CORE_JOBS[row.job];
        if (!handler) throw new Error(`no core job registered for ${row.job}`);
        const outcome = await withJobTimeout(Promise.resolve(handler(row)), jobTimeoutMs, row.job);
        idle = quiet && (outcome as CoreJobIdle | void)?.idle === true;
      } else {
        if (!row.personId) throw new Error(`plugin job ${row.id} has no personId`);
        const actor = db.select().from(people).where(and(eq(people.id, row.personId), isNull(people.deletedAt))).get();
        if (!actor) throw new Error(`person ${row.personId} no longer exists`);
        const result = await withJobTimeout(runPluginFn(row.packageId, actor, JSON.parse(row.inputs)), jobTimeoutMs, issueKey);
        if (!result.ok) throw new Error(result.error);
      }
      ran++;
      resolveIssue(ISSUE_SOURCE, issueKey);
    } catch (err) {
      errors++;
      error = err instanceof Error ? err.message : String(err);
      if (err instanceof JobTimeoutError) {
        void raiseIssue({
          source: ISSUE_SOURCE,
          key: issueKey,
          severity: "error",
          title: `${issueKey} exceeded its scheduled time budget`,
          detail: error,
        });
      }
    } finally {
      markIdle(busyName);
    }

    const currentAfterHandler = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, row.id)).get();
    const isAlarm = row.job === "alarms.fire" && !!JSON.parse(row.inputs || "{}").alarmId;
    if (isAlarm) {
      const inputs = JSON.parse(row.inputs || "{}") as { alarmId?: string; attempts?: number };
      const alarm = inputs.alarmId ? db.select().from(alarms).where(eq(alarms.id, inputs.alarmId)).get() : undefined;
      if (error && alarm && !alarm.deletedAt && alarm.enabled) {
        const attempts = (inputs.attempts ?? 0) + 1;
        if (attempts >= 3) {
          db.update(scheduledJobs).set({ inputs: JSON.stringify({ ...inputs, attempts }), status: "failed", lastRunAt: now.toISOString(), lastError: error }).where(eq(scheduledJobs.id, row.id)).run();
          await trigger("alarm.due", { task: "Your alarm could not ring" }, { personId: alarm.person, repeatKey: `alarm-failed:${row.id}` });
        } else {
          const nextRunAt = new Date(Math.max(now.getTime(), Date.parse(row.nextRunAt)) + (JSON.parse(alarm.days).length ? 86_400_000 : 60_000));
          db.update(scheduledJobs).set({ inputs: JSON.stringify({ ...inputs, attempts }), nextRunAt: nextRunAt.toISOString(), when: nextRunAt.toISOString(), status: "pending", lastRunAt: now.toISOString(), lastError: error }).where(eq(scheduledJobs.id, row.id)).run();
        }
      } else if (currentAfterHandler?.status === "pending") {
        // The handler already chose the next wall-clock occurrence.
      } else if (currentAfterHandler?.status !== "failed") {
        db.update(scheduledJobs).set({ status: "done", lastRunAt: now.toISOString(), lastError: error }).where(eq(scheduledJobs.id, row.id)).run();
      }
    } else if (row.job === "reminders.fire" && currentAfterHandler?.status === "pending") {
      // REMIND-NAG-01: the handler put the same reminder back to fire again; keep it pending.
      db.update(scheduledJobs).set({ lastRunAt: now.toISOString(), lastError: error }).where(eq(scheduledJobs.id, row.id)).run();
    } else if (row.recurring) {
      // Advance from the job's own scheduled nextRunAt, not from `now`,
      // and land on the next slot at or after `now` in one step rather
      // than one interval at a time: a late tick (the process was down,
      // or many jobs came due at once) must not push a daily job's
      // time-of-day later, and a long outage must not mean firing once
      // per missed day to catch up. `originalNextRunAt + N*intervalMs`
      // keeps the original phase exactly, however large N is.
      const parsed = parseWhen(row.when, new Date(row.nextRunAt));
      let nextRunAt = parsed?.nextRunAt ?? new Date(now.getTime() + 3_600_000);
      if (parsed?.intervalMs && nextRunAt.getTime() < now.getTime()) {
        const originalNextRunAt = new Date(row.nextRunAt).getTime();
        const steps = Math.ceil((now.getTime() - originalNextRunAt) / parsed.intervalMs);
        nextRunAt = new Date(originalNextRunAt + steps * parsed.intervalMs);
      }
      db.update(scheduledJobs)
        .set({
          lastRunAt: now.toISOString(),
          lastError: error,
          nextRunAt: nextRunAt.toISOString(),
        })
        .where(eq(scheduledJobs.id, row.id))
        .run();
      } else if (currentAfterHandler?.status === "pending" && JSON.parse(row.inputs || "{}").alarmId) {
        db.update(scheduledJobs).set({ lastRunAt: now.toISOString(), lastError: error }).where(eq(scheduledJobs.id, row.id)).run();
      } else {
      db.update(scheduledJobs)
        .set({ status: "done", lastRunAt: now.toISOString(), lastError: error })
        .where(eq(scheduledJobs.id, row.id))
        .run();
      }
    if (!(quiet && idle && !error)) writeActivity(error ? "failed" : "done", error ? "failed" : "complete", !!error);
  }
  return { ran, errors };
}
