// CODE-08 step 7 (conditions C12 and C13): the periodic divergence sweep. The structural compare of the chat copy (conversation_turn_parts) against
// coding_messages, one WHOLE session at a time, run by the `coding.parts_sweep` core job. It runs whatever the `coding.read_from_parts` flag says,
// because the copy is written on every message either way and the detection is permanent until the old table goes (step 9). It reads one session inside
// one read transaction, so a write landing mid-compare cannot read as a difference. Bounded: at most SESSION_CAP sessions and MESSAGE_CAP messages
// per tick, a cursor in memory carries a pass across ticks, and nothing here reads outside the database.
// Time budget: a tick stops after about BUDGET_MS of work and the next tick carries on from the cursor. The repair of one session is split into chunks of
// about CHUNK_MS (the event loop gets a turn between chunks); before every chunk the session is checked again (not trashed, purged or erased, owner alive)
// and so is the transcript generation and data_version: if any other writer touched the database since the previous chunk the repair of that session is
// resumed with a fresh id list (each row copy is idempotent and reads fresh). A write elsewhere never disturbs it. A session trashed, purged or erased
// mid-pass is dropped silently (not counted, no Repairs row, nothing written). Nothing is recreated for a session that went away mid-repair.
// A session that differs is repaired only by rerunning the idempotent copy writer for its messages (the backfill rerun of C13; never a write on read).
// What it reports is counts: one log line per pass that found a difference, and one Repairs row (the existing status mechanism) while a difference
// remains after the repair. Never message text, titles, paths or ids. It never throws into its caller and never touches a turn.
import { and, asc, eq, gt, isNull, like, or, inArray } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, codingSessions, conversationTurnParts, conversationTurns, conversations, people } from "@/db/schema";
import { MAX_COPY_PARTS_CHARS, mapMessagesToTurnParts, type CodingMessageRow, type TurnPartRow } from "@/lib/codingTurnParts";
import { compareTurnParts } from "@/lib/codingTurnPartsShadow";
import { transcriptGeneration } from "@/lib/codingTranscriptGeneration";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { codeTranscriptShadow } from "@/lib/codingTranscriptImport";
import { appendLogLine } from "@/lib/log";

export const PARTS_SWEEP_ISSUE_SOURCE = "code.turn_parts_divergence";
const ISSUE_KEY = "copy";
const UNCOPIED_ISSUE_KEY = "uncopied";
export const SWEEP_SESSION_CAP = 20;
export const SWEEP_MESSAGE_CAP = 5000;
export const SWEEP_BUDGET_MS = 100;
/** A tick that stopped because of its budget with work left schedules one continuation tick after this delay, at most CONT_MAX per regular tick. */
export const SWEEP_CONTINUATION_DELAY_MS = 2000;
let contDelay = SWEEP_CONTINUATION_DELAY_MS;
let longestBlockMs = 0;
export function __setPartsSweepContinuationDelayForTests(ms: number | null): void { contDelay = ms ?? SWEEP_CONTINUATION_DELAY_MS; }
export const SWEEP_CONTINUATION_MAX = 40;
const CHUNK_MS = 15;

export interface SweepOptions { /** Internal: set by the continuation timer. */ continuation?: boolean; repair?: boolean; budgetMs?: number; sessionCap?: number; messageCap?: number; log?: (line: string) => void }
export interface SweepPass { sessionsChecked: number; sessionsDiverged: number; repaired: number; remaining: number; messages: number; unplaced: number; skippedTooLarge: number; differences: Record<string, number> }
export interface SweepResult extends SweepPass { /** The longest stretch of synchronous work in this tick, in ms (a chunk or one compare). */ blockMs: number; ran: boolean; passComplete: boolean; error?: boolean; busy?: boolean; /** True when nothing changed since the last clean pass, so the compare was skipped after one guard statement. */ unchanged?: boolean }
export interface SweepStatus { passes: number; errors: number; skippedUnchanged: number; equal: boolean | null; lastPassAt: string | null; lastPass: SweepPass | null; cursorActive: boolean; longestBlockMs: number }

const emptyPass = (): SweepPass => ({ sessionsChecked: 0, sessionsDiverged: 0, repaired: 0, remaining: 0, messages: 0, unplaced: 0, skippedTooLarge: 0, differences: {} });
let pass = emptyPass();
let cursor: string | null = null;
let passes = 0, errors = 0, skippedUnchanged = 0, equal: boolean | null = null;
let lastPass: SweepPass | null = null, lastPassAt: string | null = null;
let running = false;
// The guard: the transcript generation (every in-process write to coding_messages or the copy bumps it) and PRAGMA data_version (a commit by any other connection)
// as they were when the last CLEAN pass began. While both are unchanged a new pass has nothing to find, so it costs one PRAGMA.
interface Stamp { gen: number; dv: number }
const stampNow = (): Stamp => ({ gen: transcriptGeneration(), dv: (sqlite.query("PRAGMA data_version").get() as { data_version: number }).data_version });
let cleanAt: Stamp | null = null, passStart: Stamp | null = null;
let fault: (() => void) | null = null;
let clock: () => number = () => performance.now();
let copyHook: (() => void) | null = null;
let chunkHook: ((sessionId: string) => void) | null = null;
/** `fp` is the session's own fingerprint (count, last seq, newest hlc): a write elsewhere never disturbs a repair, a write to this session refreshes the id list and resumes. */
interface Work { sessionId: string; personId: string; ids: string[]; idx: number; fp: string; changes: number; first: SessionCheck }
/** After this many writes to the same session during its repair, the sweep moves on (fairness) and revisits it at the next regular tick. */
const MAX_SESSION_CHANGES = 3;
let hot = false;
let work: Work | null = null;
// The continuation: one pending timer at most (unref'd, so it never keeps the process alive), cancelled by a regular tick, bounded per regular tick.
type Timer = (fn: () => Promise<void>, ms: number) => () => void;
const realTimer: Timer = (fn, ms) => { const t = setTimeout(() => { void fn(); }, ms); (t as { unref?: () => void }).unref?.(); return () => clearTimeout(t); };
let timer: Timer = realTimer;
let cancelPending: (() => void) | null = null;
let continuations = 0;
let lastOpts: SweepOptions = {};
export function __setPartsSweepTimerForTests(fn: Timer | null): void { timer = fn ?? realTimer; }
export function partsSweepContinuations(): { count: number; pending: boolean } { return { count: continuations, pending: cancelPending !== null }; }
function clearContinuation(): void { cancelPending?.(); cancelPending = null; }
/** Stops any pending continuation (shutdown). */
export function stopPartsSweepContinuation(): void { clearContinuation(); }
let beforeRepair: ((sessionId: string) => void) | null = null;
export function __setPartsSweepBeforeRepairForTests(fn: ((sessionId: string) => void) | null): void { beforeRepair = fn; }
export function __setPartsSweepClockForTests(fn: (() => number) | null): void { clock = fn ?? (() => performance.now()); }
/** Runs once per message copied by the repair (a slow-copy stand-in). */
export function __setPartsSweepCopyHookForTests(fn: (() => void) | null): void { copyHook = fn; }
/** Runs after each repair chunk, before the next one is checked (a writer landing mid-repair). */
export function __setPartsSweepChunkHookForTests(fn: ((sessionId: string) => void) | null): void { chunkHook = fn; }
export function __setPartsSweepFaultForTests(fn: (() => void) | null): void { fault = fn; }
export function __resetPartsSweepForTests(): void { pass = emptyPass(); cursor = null; passes = 0; errors = 0; skippedUnchanged = 0; cleanAt = null; passStart = null; beforeRepair = null; equal = null; lastPass = null; lastPassAt = null; running = false; fault = null; work = null; clock = () => performance.now(); copyHook = null; chunkHook = null; clearContinuation(); continuations = 0; lastOpts = {}; hot = false; timer = realTimer; contDelay = SWEEP_CONTINUATION_DELAY_MS; longestBlockMs = 0; }
export function partsSweepStatus(): SweepStatus { return { passes, errors, skippedUnchanged, equal, lastPassAt, lastPass: lastPass && { ...lastPass, differences: { ...lastPass.differences } }, cursorActive: cursor !== null || work !== null, longestBlockMs }; }

interface SessionCheck { messages: number; unplaced: number; tooLarge: number; differences: Record<string, number>; diverged: boolean }

/** One whole session, compared inside one read transaction. */
function checkSession(sessionId: string, personId: string): SessionCheck {
  return db.transaction((): SessionCheck => {
    const messages: CodingMessageRow[] = db.select().from(codingMessages).where(eq(codingMessages.sessionId, sessionId)).orderBy(asc(codingMessages.seq)).all()
      .map((r) => ({ id: r.id, sessionId: r.sessionId, personId: r.personId, seq: r.seq, role: r.role, parts: r.parts as unknown[], createdAt: r.createdAt, hlc: r.hlc }));
    const ids = messages.map((m) => m.id);
    const turnLike = like(conversationTurnParts.turnId, `coding:${sessionId}:%`);
    const stored = db.select().from(conversationTurnParts).where(ids.length ? or(inArray(conversationTurnParts.messageId, ids), turnLike) : turnLike).all()
      .map((r): TurnPartRow => ({ id: r.id, turnId: r.turnId, messageId: r.messageId, seq: r.seq, role: r.role, parts: r.parts as unknown[], messageCreatedAt: r.messageCreatedAt, sourceHlc: r.sourceHlc, hlc: r.hlc }));
    const chat = db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, personId))).get();
    const turnIds = new Set(chat ? db.select({ id: conversationTurns.id }).from(conversationTurns).where(and(eq(conversationTurns.conversationId, chat.id), like(conversationTurns.id, `coding:${sessionId}:%`))).all().map((t) => t.id) : []);
    // A message that has no turn row yet cannot be copied (the dual write counts it unplaced); that is not a difference, the import places it first.
    const unplaced = new Set(mapMessagesToTurnParts(sessionId, messages, turnIds, () => "").unplaced);
    const report = compareTurnParts(messages, stored, MAX_COPY_PARTS_CHARS);
    const differences: Record<string, number> = {};
    for (const d of report.differences) {
      if (d.kind === "missing" && unplaced.has(d.messageId)) continue;
      // A skipped (unplaced) message may have no part row; the order check only matters when a real difference exists beside it.
      if (d.kind === "order" && report.differences.every((x) => x.kind === "order" || (x.kind === "missing" && unplaced.has(x.messageId)))) continue;
      const k = d.kind === "field" ? "field" : d.kind;
      differences[k] = (differences[k] ?? 0) + 1;
    }
    return { messages: messages.length, unplaced: unplaced.size, tooLarge: report.skippedTooLarge.length, differences, diverged: Object.keys(differences).length > 0 };
  });
}

const sessionFp = (id: string) => { const r = sqlite.query("SELECT COUNT(*) AS n, MAX(seq) AS s, MAX(hlc) AS h FROM coding_messages WHERE session_id = ?").get(id) as { n: number; s: number | null; h: string | null }; return `${r.n}|${r.s}|${r.h}`; };
const messageIds = (id: string) => (sqlite.query("SELECT id FROM coding_messages WHERE session_id = ? ORDER BY seq").all(id) as { id: string }[]).map((r) => r.id);

/** A purged, trashed or erased session is never touched: its rows are gone or on their way out, and a rerun must not bring any of them back. */
function sessionLive(sessionId: string, personId: string): boolean {
  const live = db.select({ id: codingSessions.id }).from(codingSessions).where(and(eq(codingSessions.id, sessionId), isNull(codingSessions.deletedAt))).get();
  const owner = db.select({ id: people.id }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
  return !!live && !!owner;
}

/** One chunk of the backfill rerun: the same idempotent writer every message already goes through, for about CHUNK_MS of messages. */
function copyChunk(w: Work): void {
  const start = clock();
  do { writeThroughCodingMessage(w.ids[w.idx++]!); copyHook?.(); } while (w.idx < w.ids.length && clock() - start < CHUNK_MS);
}

const sum = (into: Record<string, number>, from: Record<string, number>) => { for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v; };

async function finishPass(done: SweepPass, log: (l: string) => void): Promise<void> {
  cleanAt = done.sessionsDiverged === 0 && !hot ? passStart : null;
  passes++; lastPass = done; lastPassAt = new Date().toISOString(); equal = done.remaining === 0;
  // A message with no turn row, or too large to copy, is not a difference a rerun can fix; it is still reported, never passed over in silence.
  const uncopied = done.unplaced + done.skippedTooLarge;
  if (uncopied > 0 && codeTranscriptShadow()) {
    log(`coding turn_parts_sweep uncopied unplaced=${done.unplaced} tooLarge=${done.skippedTooLarge}`);
    await raiseIssue({
      source: PARTS_SWEEP_ISSUE_SOURCE, key: UNCOPIED_ISSUE_KEY, severity: "warning",
      title: "Some Code messages are not in the saved copy",
      detail: `${uncopied} ${uncopied === 1 ? "message is" : "messages are"} only in Code's own record: ${done.unplaced} not placed in a chat turn yet, ${done.skippedTooLarge} too large to copy. Code still shows them. Keep the old record until this clears; ask the person who looks after Home if it stays.`,
      suppressNotification: true,
    });
  } else resolveIssue(PARTS_SWEEP_ISSUE_SOURCE, UNCOPIED_ISSUE_KEY, { suppressNotification: true });
  if (done.sessionsDiverged > 0) {
    const kinds = Object.entries(done.differences).map(([k, v]) => `${k}=${v}`).join(" ");
    log(`coding turn_parts_sweep sessions=${done.sessionsChecked} diverged=${done.sessionsDiverged} repaired=${done.repaired} remaining=${done.remaining} unplaced=${done.unplaced} ${kinds}`.trim());
  }
  if (done.remaining > 0) {
    // A copy row with no message behind it (extra or duplicate) cannot be repaired by copying again; a missing or different row can, so it is retried on the next check.
    const stuck = (done.differences.extra ?? 0) + (done.differences.duplicate ?? 0) > 0;
    await raiseIssue({
      source: PARTS_SWEEP_ISSUE_SOURCE, key: ISSUE_KEY, severity: "warning",
      title: "Some Code chats are out of step with their saved copy",
      detail: `${done.remaining} of ${done.sessionsChecked} Code sessions differ from their chat copy. Code still shows every message from its own record, so nothing is lost or hidden. ` +
        (stuck ? "Part of this is copy rows that no message backs, which Home cannot fix by copying again. Ask the person who looks after Home to rebuild the copy from the messages."
               : "Home copies them again at its next check, about every ten minutes. If this stays, ask the person who looks after Home to rebuild the copy from the messages."),
      suppressNotification: true,
    });
  } else resolveIssue(PARTS_SWEEP_ISSUE_SOURCE, ISSUE_KEY, { suppressNotification: true });
}

/** One bounded tick of the sweep. Never throws. */
export async function runPartsSweep(opts: SweepOptions = {}): Promise<SweepResult> {
  const idle = (extra: Partial<SweepResult>): SweepResult => ({ ...emptyPass(), blockMs: 0, ran: false, passComplete: false, ...extra });
  if (running) return idle({ busy: true });
  running = true;
  if (!opts.continuation) { clearContinuation(); continuations = 0; lastOpts = opts; }
  let wantMore = false;
  const log = opts.log ?? ((l: string) => { try { appendLogLine(l); } catch { /* logging never breaks the sweep */ } });
  const repair = opts.repair !== false, sessionCap = opts.sessionCap ?? SWEEP_SESSION_CAP, messageCap = opts.messageCap ?? SWEEP_MESSAGE_CAP, budget = opts.budgetMs ?? SWEEP_BUDGET_MS;
  const tickStart = clock();
  let blockMs = 0;
  const timed = <T>(fn: () => T): T => { const t = clock(); try { return fn(); } finally { blockMs = Math.max(blockMs, clock() - t); } };
  const overBudget = () => clock() - tickStart >= budget;
  const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    fault?.();
    if (cursor === null && work === null) {
      const now = stampNow();
      if (cleanAt && cleanAt.gen === now.gen && cleanAt.dv === now.dv) { skippedUnchanged++; return { ...emptyPass(), blockMs: 0, ran: true, passComplete: true, unchanged: true }; }
      passStart = now; hot = false;
    }
    const tick = emptyPass();
    const settle = (w: Work, check: SessionCheck | null) => {
      tick.sessionsChecked++; tick.messages += w.first.messages; tick.unplaced += w.first.unplaced; tick.skippedTooLarge += w.first.tooLarge;
      tick.sessionsDiverged++; sum(tick.differences, w.first.differences);
      if (check && !check.diverged) tick.repaired++; else tick.remaining++;
      cursor = w.sessionId; work = null;
    };
    /** Runs the repair in hand chunk by chunk. "done": settled or dropped; "budget": stopped with the work kept. */
    const advance = async (): Promise<"done" | "budget"> => {
      while (work) {
        const w = work;
        // Gone, trashed or erased during the pass: dropped silently. Nothing is counted for it and nothing is written.
        if (!sessionLive(w.sessionId, w.personId)) { work = null; cursor = w.sessionId; continue; }
        const fp = sessionFp(w.sessionId);
        if (fp !== w.fp) {
          if (++w.changes > MAX_SESSION_CHANGES) { work = null; cursor = w.sessionId; hot = true; continue; } // a hot session cannot starve the others; the next regular pass revisits it
          w.fp = fp; w.ids = messageIds(w.sessionId);
        }
        if (w.idx < w.ids.length) {
          timed(() => copyChunk(w));
          chunkHook?.(w.sessionId);
          if (overBudget()) return "budget";
          await yieldNow();
          continue;
        }
        settle(w, timed(() => checkSession(w.sessionId, w.personId)));
      }
      return "done";
    };
    let exhausted = false;
    let more = true;
    if (work) { const r = await advance(); if (r !== "done") { exhausted = false; more = false; } }
    if (more) {
      const batch = db.select({ id: codingSessions.id, personId: codingSessions.personId }).from(codingSessions)
        .where(cursor === null ? isNull(codingSessions.deletedAt) : and(isNull(codingSessions.deletedAt), gt(codingSessions.id, cursor)))
        .orderBy(asc(codingSessions.id)).limit(sessionCap).all();
      exhausted = batch.length < sessionCap;
      let sliceStart = clock();
      for (const s of batch) {
        // One 1400-message session compares in about 11 ms; after 15 ms of work the loop lets other requests run before the next session.
        if (clock() - sliceStart > 15) { await yieldNow(); sliceStart = clock(); }
        if ((tick.sessionsChecked > 0 || blockMs > 0) && overBudget()) { exhausted = false; break; }
        const size = (sqlite.query("SELECT COUNT(*) AS n FROM coding_messages WHERE session_id = ?").get(s.id) as { n: number }).n;
        if (tick.sessionsChecked > 0 && tick.messages + size > messageCap) { exhausted = false; break; }
        const check = timed(() => checkSession(s.id, s.personId));
        if (!check.diverged) { tick.sessionsChecked++; tick.messages += check.messages; tick.unplaced += check.unplaced; tick.skippedTooLarge += check.tooLarge; cursor = s.id; continue; }
        if (!repair) {
          tick.sessionsChecked++; tick.messages += check.messages; tick.unplaced += check.unplaced; tick.skippedTooLarge += check.tooLarge;
          tick.sessionsDiverged++; sum(tick.differences, check.differences); tick.remaining++; cursor = s.id; continue;
        }
        work = { sessionId: s.id, personId: s.personId, ids: messageIds(s.id), idx: 0, fp: sessionFp(s.id), changes: 0, first: check };
        beforeRepair?.(s.id);
        const r = await advance();
        if (r !== "done") { exhausted = false; break; }
      }
    }
    for (const k of Object.keys(tick) as (keyof SweepPass)[]) {
      if (k === "differences") sum(pass.differences, tick.differences);
      else pass[k] += tick[k] as number;
    }
    const passComplete = exhausted && work === null;
    if (passComplete) { const done = pass; pass = emptyPass(); cursor = null; await finishPass(done, log); }
    wantMore = !passComplete; longestBlockMs = Math.max(longestBlockMs, blockMs);
    return { ...tick, blockMs, ran: true, passComplete };
  } catch {
    errors++; cleanAt = null; cursor = null; work = null; pass = emptyPass();
    return idle({ error: true });
  } finally {
    running = false;
    if (wantMore && continuations < SWEEP_CONTINUATION_MAX && cancelPending === null) {
      continuations++;
      cancelPending = timer(async () => { cancelPending = null; await runPartsSweep({ ...lastOpts, continuation: true }).catch(() => { try { appendLogLine(`coding turn_parts_sweep_continuation_failed errors=${errors}`); } catch { /* logging never breaks the sweep */ } }); }, contDelay);
    }
  }
}
