// Rule 12 step 9 prep: the runner, the read-only counts report and the rollback for the coding transcript move. Nothing here runs unless the
// shadow flag (codingTranscriptImport.ts) is on, and the flag is off by default. coding_messages is only ever read: a transcript is never
// edited or re-redacted. Every run writes ONE audit row (tool_audit, counts only, never message content) so the numbers can be read back
// without access to the data directory.
import { createHash } from "node:crypto";
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversationTurns, conversations, people, toolAudit } from "@/db/schema";
import type { PersonRow } from "@/types";
import { newConversationTurnId } from "@/lib/id";
import { listCodingMessages } from "@/lib/codingTranscript";
import { mapTranscriptToTurns } from "@/lib/codingTranscriptTurns";
import { codeTranscriptShadow, importCodingTranscript } from "@/lib/codingTranscriptImport";

export const TRANSCRIPT_MOVE_TOOL = "transcript_move";
export const DEFAULT_MOVE_BATCH = 25;
export const MAX_MOVE_BATCH = 200;

export interface SessionMoveCounts { sessionId: string; messages: number; expectedTurns: number; turns: number; matching: number; tailMissing: number; mismatched: number }
export interface MoveCounts {
  sessionsSeen: number; messages: number; expectedTurns: number; turns: number; matching: number; tailMissing: number; mismatched: number;
  /** Bytes of the stored part JSON on the coding_messages side, in session then seq order. */
  partsBytes: number;
  /** sha256 over that part JSON (the shadow side, never changed by the move). */
  sourceChecksum: string;
  /** sha256 over the turn text the move must produce from those parts, in key order. */
  expectedChecksum: string;
  /** sha256 over the turn text actually stored for those sessions (the keys the move owns). Equals expectedChecksum when nothing is missing or changed. */
  storedChecksum: string;
  sessions: SessionMoveCounts[];
}

const sha = (h: ReturnType<typeof createHash>) => h.digest("hex");

/** The sessions the move walks: not deleted and with a workspace conversation, in id order, after the cursor. */
function batchSessions(after: string | null, limit: number): string[] {
  const rows = db.selectDistinct({ id: codingSessions.id }).from(codingSessions)
    .innerJoin(conversations, eq(conversations.codingSessionId, codingSessions.id))
    .where(and(isNull(codingSessions.deletedAt), after ? gt(codingSessions.id, after) : undefined))
    .orderBy(asc(codingSessions.id)).limit(limit).all();
  return rows.map((row) => row.id);
}

/** Read-only comparison for the given sessions. Writes nothing. */
export function transcriptMoveCountsFor(sessionIds: string[]): MoveCounts {
  const source = createHash("sha256"), expected = createHash("sha256"), stored = createHash("sha256");
  const total: MoveCounts = { sessionsSeen: 0, messages: 0, expectedTurns: 0, turns: 0, matching: 0, tailMissing: 0, mismatched: 0, partsBytes: 0, sourceChecksum: "", expectedChecksum: "", storedChecksum: "", sessions: [] };
  for (const sessionId of sessionIds) {
    const session = db.select().from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
    const conversation = db.select({ id: conversations.id }).from(conversations).where(eq(conversations.codingSessionId, sessionId)).get();
    if (!session || !conversation) continue;
    const messages = listCodingMessages(session.personId, sessionId);
    for (const message of messages) { const json = JSON.stringify(message.parts); total.partsBytes += Buffer.byteLength(json); source.update(json); }
    const drafts = mapTranscriptToTurns(sessionId, messages);
    const prefix = `coding:${sessionId}:`;
    const have = new Map(db.select().from(conversationTurns).where(eq(conversationTurns.conversationId, conversation.id)).all().filter((row) => row.id.startsWith(prefix)).map((row) => [row.id, row]));
    const counts: SessionMoveCounts = { sessionId, messages: messages.length, expectedTurns: drafts.length, turns: have.size, matching: 0, tailMissing: 0, mismatched: 0 };
    for (const draft of drafts) {
      expected.update(`${draft.key}\0${draft.userText}\0${draft.replyText}\n`);
      const row = have.get(draft.key);
      if (!row) { counts.tailMissing++; continue; }
      stored.update(`${row.id}\0${row.userText}\0${row.replyText}\n`);
      if (row.userText === draft.userText && row.replyText === draft.replyText) counts.matching++; else counts.mismatched++;
    }
    total.sessionsSeen++; total.messages += counts.messages; total.expectedTurns += counts.expectedTurns; total.turns += counts.turns;
    total.matching += counts.matching; total.tailMissing += counts.tailMissing; total.mismatched += counts.mismatched;
    total.sessions.push(counts);
  }
  total.sourceChecksum = sha(source); total.expectedChecksum = sha(expected); total.storedChecksum = sha(stored);
  return total;
}

/** The read-only report over one bounded page of sessions (after = the last session id of the previous page). */
export function transcriptMoveCounts(opts: { after?: string | null; limit?: number } = {}): MoveCounts & { nextAfter: string | null } {
  const limit = Math.min(MAX_MOVE_BATCH, Math.max(1, Math.floor(opts.limit ?? DEFAULT_MOVE_BATCH)));
  const ids = batchSessions(opts.after ?? null, limit);
  return { ...transcriptMoveCountsFor(ids), nextAfter: ids.length === limit ? ids[ids.length - 1]! : null };
}

function writeAudit(admin: PersonRow, action: string, decision: "do" | "undo", count: number): string {
  // A direct insert, not recordToolAudit: that one swallows errors, and this row is the only evidence the move ran.
  const id = newConversationTurnId();
  db.insert(toolAudit).values({ id, personId: admin.id, tool: TRANSCRIPT_MOVE_TOOL, action, decision, band: "adult", count, at: new Date().toISOString() }).run();
  return id;
}

export interface MoveRun {
  ran: boolean; reason?: string; sessionsSeen: number; sessionsImported: number; messages: number;
  turnsBefore: number; turnsAfter: number; sourceChecksum: string; storedChecksumBefore: string; storedChecksumAfter: string; expectedChecksum: string;
  mismatches: number; tailMissing: number; errors: number; nextAfter: string | null; auditId: string | null;
}
const emptyRun = (reason: string): MoveRun => ({ ran: false, reason, sessionsSeen: 0, sessionsImported: 0, messages: 0, turnsBefore: 0, turnsAfter: 0, sourceChecksum: "", storedChecksumBefore: "", storedChecksumAfter: "", expectedChecksum: "", mismatches: 0, tailMissing: 0, errors: 0, nextAfter: null, auditId: null });

/** One bounded, resumable, idempotent batch. Does nothing while the shadow period is off. Pass `nextAfter` back as `after` to continue. */
export function runTranscriptMove(admin: PersonRow, opts: { after?: string | null; limit?: number } = {}): MoveRun {
  if (!codeTranscriptShadow()) return emptyRun("The transcript shadow period is off, so nothing ran.");
  const limit = Math.min(MAX_MOVE_BATCH, Math.max(1, Math.floor(opts.limit ?? DEFAULT_MOVE_BATCH)));
  const ids = batchSessions(opts.after ?? null, limit);
  const before = transcriptMoveCountsFor(ids);
  let sessionsImported = 0, errors = 0;
  for (const sessionId of ids) {
    const owner = (() => { const s = db.select({ personId: codingSessions.personId }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get(); return s ? db.select().from(people).where(eq(people.id, s.personId)).get() : undefined; })();
    if (!owner) { errors++; continue; }
    try { const result = importCodingTranscript(owner as PersonRow, sessionId); if (result.imported + result.updated > 0) sessionsImported++; } catch { errors++; }
  }
  const after = transcriptMoveCountsFor(ids);
  const nextAfter = ids.length === limit ? ids[ids.length - 1]! : null;
  const run: MoveRun = {
    ran: true, sessionsSeen: ids.length, sessionsImported, messages: after.messages, turnsBefore: before.turns, turnsAfter: after.turns,
    sourceChecksum: after.sourceChecksum, storedChecksumBefore: before.storedChecksum, storedChecksumAfter: after.storedChecksum, expectedChecksum: after.expectedChecksum,
    mismatches: after.mismatched, tailMissing: after.tailMissing, errors, nextAfter, auditId: null,
  };
  const action = `run seen=${run.sessionsSeen} imported=${run.sessionsImported} messages=${run.messages} turns_before=${run.turnsBefore} turns_after=${run.turnsAfter} parts_bytes=${after.partsBytes} src=${run.sourceChecksum.slice(0, 16)} stored_before=${run.storedChecksumBefore.slice(0, 16)} stored_after=${run.storedChecksumAfter.slice(0, 16)} expected=${run.expectedChecksum.slice(0, 16)} mismatches=${run.mismatches} tail_missing=${run.tailMissing} errors=${run.errors} next=${nextAfter ?? "end"}`;
  run.auditId = writeAudit(admin, action, "do", Math.max(0, run.turnsAfter - run.turnsBefore));
  return run;
}

/** The newest move audit rows (counts lines only), for the admin to read the evidence back. */
export function recentTranscriptMoveAudit(limit = 20): { id: string; at: string; decision: string; line: string }[] {
  return db.select().from(toolAudit).where(eq(toolAudit.tool, TRANSCRIPT_MOVE_TOOL)).orderBy(asc(toolAudit.at)).all().slice(-limit).reverse()
    .map((row) => ({ id: row.id, at: row.at, decision: row.decision, line: row.action }));
}

/**
 * ROLLBACK. Removes only the turns the import created: id `coding:<session>:<seq>` inside that session's own workspace conversation. The
 * workspace conversation, coding_messages, and every other turn (a normal chat's, or one that gained a later part or answer) are left alone.
 * A move turn something else already points at is kept and counted. Safe to run twice. Writes one audit row.
 */
export function undoTranscriptMove(admin: PersonRow, sessionId?: string): { removed: number; kept: number; sessionsSeen: number; auditId: string } {
  const rows = db.select({ id: conversations.id, sessionId: conversations.codingSessionId }).from(conversations)
    .where(sessionId ? eq(conversations.codingSessionId, sessionId) : undefined).all().filter((row) => row.sessionId !== null);
  let removed = 0, kept = 0;
  for (const conv of rows) {
    const prefix = `coding:${conv.sessionId}:`;
    const ids = db.select({ id: conversationTurns.id }).from(conversationTurns).where(eq(conversationTurns.conversationId, conv.id)).all().map((row) => row.id).filter((id) => id.startsWith(prefix));
    for (const id of ids) {
      try { db.delete(conversationTurns).where(eq(conversationTurns.id, id)).run(); removed++; } catch { kept++; }
    }
  }
  const auditId = writeAudit(admin, `undo scope=${sessionId ? "session" : "all"} sessions=${rows.length} removed=${removed} kept=${kept}`, "undo", removed);
  return { removed, kept, sessionsSeen: rows.length, auditId };
}
