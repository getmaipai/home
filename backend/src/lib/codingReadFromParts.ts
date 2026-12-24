// CODE-08 step 5a: the first reader of a coding session's messages that may read from conversation_turn_parts instead of coding_messages.
// One function, one caller (GET /api/code/sessions/:id/messages). The old reader stays the fallback and the source of truth: the copy is served only
// while the household setting `coding.read_from_parts` is on, the actor is the owner of the session's chat at adult band (the one workspaceReadableBy
// helper, no second definition), and the structural shadow compare for this session is EQUAL with nothing skipped or unplaced. Anything else, and any
// thrown error, serves the old reader for that call and is counted (counts only, never ids or content). The wire shape is the same either way.
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { codingMessages, codingSessions, conversationTurnParts, conversationTurns, conversations } from "@/db/schema";
import type { PersonRow } from "@/types";
import { listCodingMessages, listCodingMessagesAfter, type CodingMessageWire } from "@/lib/codingTranscript";
import { MAX_COPY_PARTS_CHARS, type CodingMessageRow, type TurnPartRow } from "@/lib/codingTurnParts";
import { compareTurnParts } from "@/lib/codingTurnPartsShadow";
import { workspaceReadableBy } from "@/lib/conversationHistory";
import { getHouseholdSettingValue } from "@/lib/settings";
import { appendLogLine } from "@/lib/log";
import { CODING_READ_FROM_PARTS_KEY } from "@/settings/codingTranscriptKeys";

export interface PartsReadCounts { served: number; flagOff: number; gate: number; notEqual: number; incomplete: number; failed: number; polled: number }
const counts: PartsReadCounts = { served: 0, flagOff: 0, gate: 0, notEqual: 0, incomplete: 0, failed: 0, polled: 0 };
export function codingReadFromPartsCounts(): Readonly<PartsReadCounts> { return { ...counts }; }

let fault: (() => void) | null = null;
/** Test hook: runs inside the parts read, so a thrown error stands for any read failure. */
export function __setPartsReadFaultForTests(fn: (() => void) | null): void { fault = fn; }
export function __resetPartsReadCountsForTests(): void { for (const k of Object.keys(counts) as (keyof PartsReadCounts)[]) counts[k] = 0; fault = null; }

export function readFromPartsOn(): boolean { return getHouseholdSettingValue(CODING_READ_FROM_PARTS_KEY) === true; }

type Fallback = Exclude<keyof PartsReadCounts, "served" | "polled">;

/** The session's messages, newest last, as the old reader returns them: from the copy when every guard holds, else from coding_messages. Never throws. */
export function readCodingMessagesFromParts(sessionId: string, actor: PersonRow, after?: number): CodingMessageWire[] {
  // The poll cursor (`after`) always uses the old tail reader: one indexed seq filter, never a whole-transcript load, on every path (flag off, flag on, any fallback).
  // Serving a tail from the copy would need the full compare anyway, so the old reader is both the cheaper and the correct answer.
  const old = (): CodingMessageWire[] => (after === undefined ? listCodingMessages(actor.id, sessionId) : listCodingMessagesAfter(actor.id, sessionId, after));
  const fallback = (why: Fallback): CodingMessageWire[] => {
    counts[why]++;
    appendLogLine(`coding read_from_parts_fallback why=${why} served=${counts.served} flagOff=${counts.flagOff} gate=${counts.gate} notEqual=${counts.notEqual} incomplete=${counts.incomplete} failed=${counts.failed}`);
    return old();
  };
  if (!readFromPartsOn()) { counts.flagOff++; return old(); }
  if (after !== undefined) { counts.polled++; return old(); }
  try {
    fault?.();
    // The gate: the session is this actor's, its chat is this actor's own (a workspace is never read through anyone else's or a shared chat), and the
    // actor is its owner at adult band by the same helper the turns routes use.
    const session = db.select({ personId: codingSessions.personId }).from(codingSessions).where(and(eq(codingSessions.id, sessionId), eq(codingSessions.personId, actor.id))).get();
    const chat = session ? db.select({ id: conversations.id, personId: conversations.personId }).from(conversations)
      .where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, actor.id), ne(conversations.status, "deleted"))).get() : undefined;
    if (!session || !chat || !workspaceReadableBy(actor, chat.personId)) return fallback("gate");

    const source: CodingMessageRow[] = db.select().from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, actor.id))).orderBy(asc(codingMessages.seq)).all()
      .map((r) => ({ id: r.id, sessionId: r.sessionId, personId: r.personId, seq: r.seq, role: r.role, parts: r.parts as unknown[], createdAt: r.createdAt, hlc: r.hlc }));
    // Only part rows whose turn is in this chat count; a row hanging from another conversation reads as missing, so the compare refuses it.
    const rows = source.length === 0 ? [] : db.select({ part: conversationTurnParts }).from(conversationTurnParts)
      .innerJoin(conversationTurns, eq(conversationTurns.id, conversationTurnParts.turnId))
      .where(and(eq(conversationTurns.conversationId, chat.id), inArray(conversationTurnParts.messageId, source.map((m) => m.id)))).orderBy(asc(conversationTurnParts.seq)).all().map((r) => r.part);
    const stored: TurnPartRow[] = rows.map((r) => ({ ...r, parts: r.parts as unknown[] }));
    const report = compareTurnParts(source, stored, MAX_COPY_PARTS_CHARS);
    // A message the copy never took (too large, or with no turn row to hang from) means the copy is not whole: the old reader answers.
    if (report.skippedTooLarge.length > 0 || report.differences.some((d) => d.kind === "missing")) return fallback("incomplete");
    if (!report.ok) return fallback("notEqual");
    const out: CodingMessageWire[] = stored.map((r) => ({ id: r.messageId, session_id: sessionId, seq: r.seq, role: r.role, parts: r.parts as CodingMessageWire["parts"], created_at: r.messageCreatedAt }));
    counts.served++;
    return out;
  } catch (e) {
    counts.failed++;
    try { appendLogLine(`coding read_from_parts_failed failed=${counts.failed} kind=${e instanceof Error ? e.name : "error"}`); } catch { /* the log is never the reason a read fails */ }
    return old();
  }
}
