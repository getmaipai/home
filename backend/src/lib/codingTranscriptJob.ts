// Rule 12 steps 9 and 11: the hub-side job that walks the coding transcript move without anyone signed in. The household setting
// `coding.transcript_shadow` is off by default (it grew the hub process past many GB on 2026-12-23); while it is on the job runs ONE bounded batch of runTranscriptMove per tick (first tick after a delay at boot, then every
// 5 minutes), keeps the cursor in memory, and starts over after a full pass. When a full pass ends with no mismatch and no missing tail it
// writes one "move complete" audit line and idles until the setting is switched off and on again or a new session appears. A pass that ends with a
// mismatch, a missing tail or an error waits RETRY_AFTER_UNCLEAN_MS before the next pass, so one stuck session cannot write an audit row every tick.
// At the start of each pass a live session of an admitted adult that has no chat yet gets its workspace chat (a child, a teen or a denied person never does).
// Every audit row it writes says `by=hub-job` and holds counts and checksums only, never message text. It never overlaps itself and never throws out of its timer.
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { ensureWorkspaceConversationsFor } from "@/lib/codeWorkspaceConversations";
import type { PersonRow } from "@/types";
import { codeTranscriptShadow } from "@/lib/codingTranscriptImport";
import { DEFAULT_MOVE_BATCH, runTranscriptMove, writeTranscriptMoveNote, type MoveRun } from "@/lib/codingTranscriptMove";

export const TRANSCRIPT_JOB_BY = "hub-job";
export const TRANSCRIPT_JOB_DELAY_MS = 90_000;
export const TRANSCRIPT_JOB_INTERVAL_MS = 5 * 60_000;
export const RSS_CEILING_BYTES = 3 * 1024 ** 3;
export const RETRY_AFTER_UNCLEAN_MS = 60 * 60_000;

export interface TranscriptJobDeps {
  shadowOn: () => boolean;
  actor: () => PersonRow | undefined;
  /** How many live sessions the hub holds now; a rise after completion re-arms the job. */
  sessionCount: () => number;
  /** Gives each live session of an admitted adult its workspace chat; returns how many were made. Called once at the start of a pass. */
  backfill: () => number;
  now: () => number;
  run: (actor: PersonRow, opts: { after: string | null; limit: number; by: string }) => MoveRun;
  note: (actor: PersonRow, action: string) => void;
  batch: number;
  /** Resident memory of this process in bytes; the job skips a tick while it is above RSS_CEILING_BYTES. */
  rss: () => number;
}
export type TickResult = "off" | "idle" | "busy" | "no-actor" | "ran" | "completed" | "error";

const defaultActor = (): PersonRow | undefined =>
  db.select().from(people).where(and(eq(people.role, "owner"), isNull(people.deletedAt))).orderBy(asc(people.createdAt)).get() as PersonRow | undefined;
const defaultSessionCount = (): number => db.select({ id: codingSessions.id }).from(codingSessions).where(isNull(codingSessions.deletedAt)).all().length;
const defaultBackfill = (): number => {
  let made = 0;
  const owners = db.selectDistinct({ personId: codingSessions.personId }).from(codingSessions).where(isNull(codingSessions.deletedAt)).all();
  for (const { personId } of owners) {
    const person = db.select().from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get() as PersonRow | undefined;
    if (person) made += ensureWorkspaceConversationsFor(person);
  }
  return made;
};

export function createTranscriptMoveJob(overrides: Partial<TranscriptJobDeps> = {}) {
  const deps: TranscriptJobDeps = { rss: () => process.memoryUsage().rss, shadowOn: codeTranscriptShadow, actor: defaultActor, sessionCount: defaultSessionCount, backfill: defaultBackfill, now: Date.now, run: runTranscriptMove, note: (actor, action) => { writeTranscriptMoveNote(actor, action); }, batch: DEFAULT_MOVE_BATCH, ...overrides };
  let cursor: string | null = null;
  let pass = { batches: 0, sessions: 0, mismatches: 0, tailMissing: 0, errors: 0 };
  let completedAt: number | null = null; // the session count when the last pass finished clean
  let retryAt = 0; // an unclean pass does not start again before this time
  let running = false;
  const fresh = () => { cursor = null; pass = { batches: 0, sessions: 0, mismatches: 0, tailMissing: 0, errors: 0 }; };

  function tick(): TickResult {
    if (running) return "busy";
    running = true;
    try {
      if (!deps.shadowOn()) { fresh(); completedAt = null; retryAt = 0; return "off"; }
      if (deps.rss() > RSS_CEILING_BYTES) { console.warn(`[perf] transcript move skipped: process rss ${Math.round(deps.rss() / 1048576)} MB is above the ${Math.round(RSS_CEILING_BYTES / 1048576)} MB ceiling`); return "idle"; }
      const actor = deps.actor();
      if (!actor) return "no-actor";
      if (completedAt !== null) {
        if (deps.sessionCount() <= completedAt) return "idle";
        completedAt = null; fresh();
      }
      if (cursor === null && pass.batches === 0) {
        if (deps.now() < retryAt) return "idle";
        try { deps.backfill(); } catch { /* a failed backfill never stops the copy of the chats that exist */ }
      }
      const rssBefore = deps.rss();
      const run = deps.run(actor, { after: cursor, limit: deps.batch, by: TRANSCRIPT_JOB_BY });
      console.info(`[perf] transcript move tick rss ${Math.round(rssBefore / 1048576)} -> ${Math.round(deps.rss() / 1048576)} MB sessions=${run.sessionsSeen}`);
      if (!run.ran) return "off";
      pass.batches++; pass.sessions += run.sessionsSeen; pass.mismatches += run.mismatches; pass.tailMissing += run.tailMissing; pass.errors += run.errors;
      if (run.nextAfter) { cursor = run.nextAfter; return "ran"; }
      const done = pass;
      fresh();
      if (done.mismatches === 0 && done.tailMissing === 0 && done.errors === 0) {
        completedAt = deps.sessionCount();
        deps.note(actor, `by=${TRANSCRIPT_JOB_BY} move complete equality=mapper+source_text sessions=${done.sessions} batches=${done.batches} mismatches=0 tail_missing=0`);
        return "completed";
      }
      retryAt = deps.now() + RETRY_AFTER_UNCLEAN_MS;
      return "ran";
    } catch {
      return "error"; // the next tick tries again; a timer must never throw
    } finally { running = false; }
  }
  return { tick, state: () => ({ cursor, completed: completedAt !== null, running }) };
}

export interface TranscriptTimers {
  setTimeout: (fn: () => void, ms: number) => unknown; setInterval: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void; clearInterval: (handle: unknown) => void;
}
const realTimers: TranscriptTimers = {
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  setInterval: (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

/** Starts the job: one tick after `delayMs`, then one every `intervalMs`. close() clears both. */
export function startTranscriptMoveJob(opts: { delayMs?: number; intervalMs?: number; timers?: TranscriptTimers; job?: { tick: () => TickResult } } = {}): { close(): void } {
  const timers = opts.timers ?? realTimers, job = opts.job ?? createTranscriptMoveJob();
  const safeTick = () => { try { job.tick(); } catch { /* never throw out of a timer */ } };
  let interval: unknown = null;
  const first = timers.setTimeout(() => { safeTick(); interval = timers.setInterval(safeTick, opts.intervalMs ?? TRANSCRIPT_JOB_INTERVAL_MS); }, opts.delayMs ?? TRANSCRIPT_JOB_DELAY_MS);
  return { close() { timers.clearTimeout(first); if (interval !== null) timers.clearInterval(interval); interval = null; } };
}
