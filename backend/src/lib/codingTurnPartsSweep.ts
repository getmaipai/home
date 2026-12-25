// CODE-08 step 7 (conditions C12 and C13): the periodic divergence sweep. The structural compare of the chat copy (conversation_turn_parts) against
// coding_messages, one WHOLE session at a time, run by the `coding.parts_sweep` core job. It runs whatever the `coding.read_from_parts` flag says,
// because the copy is written on every message either way and the detection is permanent until the old table goes (step 9). It reads one session inside
// one read transaction, so a write landing mid-compare cannot read as a difference. Bounded: at most SESSION_CAP sessions and MESSAGE_CAP messages
// per tick, a cursor in memory carries a pass across ticks, and nothing here reads outside the database.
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
import { appendLogLine } from "@/lib/log";

export const PARTS_SWEEP_ISSUE_SOURCE = "code.turn_parts_divergence";
const ISSUE_KEY = "copy";
export const SWEEP_SESSION_CAP = 20;
export const SWEEP_MESSAGE_CAP = 5000;

export interface SweepOptions { repair?: boolean; sessionCap?: number; messageCap?: number; log?: (line: string) => void }
export interface SweepPass { sessionsChecked: number; sessionsDiverged: number; repaired: number; remaining: number; messages: number; unplaced: number; skippedTooLarge: number; differences: Record<string, number> }
export interface SweepResult extends SweepPass { ran: boolean; passComplete: boolean; error?: boolean; busy?: boolean; /** True when nothing changed since the last clean pass, so the compare was skipped after one guard statement. */ unchanged?: boolean }
export interface SweepStatus { passes: number; errors: number; skippedUnchanged: number; equal: boolean | null; lastPassAt: string | null; lastPass: SweepPass | null; cursorActive: boolean }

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
let beforeRepair: ((sessionId: string) => void) | null = null;
export function __setPartsSweepBeforeRepairForTests(fn: ((sessionId: string) => void) | null): void { beforeRepair = fn; }
export function __setPartsSweepFaultForTests(fn: (() => void) | null): void { fault = fn; }
export function __resetPartsSweepForTests(): void { pass = emptyPass(); cursor = null; passes = 0; errors = 0; skippedUnchanged = 0; cleanAt = null; passStart = null; beforeRepair = null; equal = null; lastPass = null; lastPassAt = null; running = false; fault = null; }
export function partsSweepStatus(): SweepStatus { return { passes, errors, skippedUnchanged, equal, lastPassAt, lastPass: lastPass && { ...lastPass, differences: { ...lastPass.differences } }, cursorActive: cursor !== null }; }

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

/** The backfill rerun for one session: the same idempotent writer every message already goes through. Counted by the writer's own counters. */
function rerunCopy(sessionId: string, personId: string): void {
  // A purged, trashed or erased session is never touched: its rows are gone or on their way out, and a rerun must not bring any of them back.
  const live = db.select({ id: codingSessions.id }).from(codingSessions).where(and(eq(codingSessions.id, sessionId), isNull(codingSessions.deletedAt))).get();
  const owner = db.select({ id: people.id }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
  if (!live || !owner) return;
  for (const m of db.select({ id: codingMessages.id }).from(codingMessages).where(eq(codingMessages.sessionId, sessionId)).orderBy(asc(codingMessages.seq)).all()) writeThroughCodingMessage(m.id);
}

const sum = (into: Record<string, number>, from: Record<string, number>) => { for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v; };

async function finishPass(done: SweepPass, log: (l: string) => void): Promise<void> {
  cleanAt = done.sessionsDiverged === 0 ? passStart : null;
  passes++; lastPass = done; lastPassAt = new Date().toISOString(); equal = done.remaining === 0;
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
  const idle = (extra: Partial<SweepResult>): SweepResult => ({ ...emptyPass(), ran: false, passComplete: false, ...extra });
  if (running) return idle({ busy: true });
  running = true;
  const log = opts.log ?? ((l: string) => { try { appendLogLine(l); } catch { /* logging never breaks the sweep */ } });
  const repair = opts.repair !== false, sessionCap = opts.sessionCap ?? SWEEP_SESSION_CAP, messageCap = opts.messageCap ?? SWEEP_MESSAGE_CAP;
  try {
    fault?.();
    if (cursor === null) {
      const now = stampNow();
      if (cleanAt && cleanAt.gen === now.gen && cleanAt.dv === now.dv) { skippedUnchanged++; return { ...emptyPass(), ran: true, passComplete: true, unchanged: true }; }
      passStart = now;
    }
    const tick = emptyPass();
    const batch = db.select({ id: codingSessions.id, personId: codingSessions.personId }).from(codingSessions)
      .where(cursor === null ? isNull(codingSessions.deletedAt) : and(isNull(codingSessions.deletedAt), gt(codingSessions.id, cursor)))
      .orderBy(asc(codingSessions.id)).limit(sessionCap).all();
    let exhausted = batch.length < sessionCap;
    let sliceStart = performance.now();
    for (const s of batch) {
      // One 1400-message session compares in about 11 ms; after 15 ms of work the loop lets other requests run before the next session.
      if (performance.now() - sliceStart > 15) { await new Promise<void>((resolve) => setImmediate(resolve)); sliceStart = performance.now(); }
      const size = (sqlite.query("SELECT COUNT(*) AS n FROM coding_messages WHERE session_id = ?").get(s.id) as { n: number }).n;
      if (tick.sessionsChecked > 0 && tick.messages + size > messageCap) { exhausted = false; break; }
      let check = checkSession(s.id, s.personId);
      tick.sessionsChecked++; tick.messages += check.messages; tick.unplaced += check.unplaced; tick.skippedTooLarge += check.tooLarge;
      if (check.diverged) {
        tick.sessionsDiverged++; sum(tick.differences, check.differences);
        if (repair) { beforeRepair?.(s.id); rerunCopy(s.id, s.personId); check = checkSession(s.id, s.personId); }
        if (!check.diverged && repair) tick.repaired++; else tick.remaining++;
      }
      cursor = s.id;
    }
    for (const k of Object.keys(tick) as (keyof SweepPass)[]) {
      if (k === "differences") sum(pass.differences, tick.differences);
      else pass[k] += tick[k] as number;
    }
    const passComplete = exhausted;
    if (passComplete) { const done = pass; pass = emptyPass(); cursor = null; await finishPass(done, log); }
    return { ...tick, ran: true, passComplete };
  } catch {
    errors++; cleanAt = null; cursor = null; pass = emptyPass();
    return idle({ error: true });
  } finally { running = false; }
}
