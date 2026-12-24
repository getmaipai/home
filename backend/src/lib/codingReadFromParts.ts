// CODE-08 step 5a: the first reader of a coding session's messages that may read from conversation_turn_parts instead of coding_messages.
// One function, one caller (GET /api/code/sessions/:id/messages). The old reader stays the fallback and the source of truth: the copy is served only
// while the household setting `coding.read_from_parts` is on, the actor is the owner of the session's chat at adult band (the one workspaceReadableBy
// helper, no second definition), and the structural shadow compare for this session is EQUAL with nothing skipped or unplaced. Anything else, and any
// thrown error, serves the old reader for that call and is counted (counts only, never ids or content). The wire shape is the same either way.
import { and, asc, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, codingSessions, conversationTurnParts, conversationTurns, conversations } from "@/db/schema";
import type { PersonRow } from "@/types";
import { errorStopOf, lastErrorStopCode, lastUserText, userTextOf, toWire, listCodingMessages, listCodingMessagesAfter, listQuestionParts, listReviewParts, pageCodingMessages, questionPartsOf, reviewPartsOf, type CodingMessageWire, type QuestionPartRow, type ReviewPartRow } from "@/lib/codingTranscript";
import { transcriptGeneration } from "@/lib/codingTranscriptGeneration";
import { MAX_COPY_PARTS_CHARS, type CodingMessageRow, type TurnPartRow } from "@/lib/codingTurnParts";
import { compareTurnParts } from "@/lib/codingTurnPartsShadow";
import { workspaceReadableBy } from "@/lib/conversationHistory";
import { getHouseholdSettingValue, onHouseholdSettingWrite } from "@/lib/settings";
import { appendLogLine } from "@/lib/log";
import { CODING_READ_FROM_PARTS_KEY } from "@/settings/codingTranscriptKeys";

export interface PartsReadCounts { served: number; flagOff: number; gate: number; notEqual: number; incomplete: number; failed: number; polled: number; reused: number }
const counts: PartsReadCounts = { served: 0, flagOff: 0, gate: 0, notEqual: 0, incomplete: 0, failed: 0, polled: 0, reused: 0 };
export function codingReadFromPartsCounts(): Readonly<PartsReadCounts> { return { ...counts }; }

// CODE-08 step 6c: the last whole-session compare that came out EQUAL is remembered per session, actor id and role, with the transcript generation and the database's
// data_version at that moment. While both are unchanged the compare is skipped and the copy rows are read alone. The generation covers every writer in this process;
// PRAGMA data_version changes when ANY OTHER connection commits (a backfill or mapper script, an installer check), which the counter cannot see. It is one
// statement that touches no table. The gate is evaluated on every call; only the compare's verdict is remembered. A flag-off read, a flag flip, a fault, a
// fallback, or any bump drops the verdict; nothing survives a process start.
type VerdictKind = "equal" | "notEqual" | "incomplete";
interface EqualVerdict { gen: number; dataVersion: number; kind: VerdictKind }
const equalAt = new Map<string, EqualVerdict>();
const MAX_VERDICTS = 512;
const compareStats = { compares: 0, shortCircuits: 0 };
/** Test hook: how many verdicts are remembered right now. */
export function codingVerdictCountForTests(): number { return equalAt.size; }
export function codingCompareStats(): Readonly<typeof compareStats> { return { ...compareStats }; }
function dataVersion(): number { return (sqlite.query("PRAGMA data_version").get() as { data_version: number }).data_version; }
// Any write of the flag, either way, drops every remembered verdict (module level: it lives as long as the cache does).
onHouseholdSettingWrite((key) => { if (key === CODING_READ_FROM_PARTS_KEY) equalAt.clear(); });
function verdictKey(sessionId: string, chatId: string, actor: PersonRow): string { return `${sessionId}|${chatId}|${actor.id}|${actor.role}`; }

let fault: (() => void) | null = null;
/** Test hook: runs inside the parts read, so a thrown error stands for any read failure. */
export function __setPartsReadFaultForTests(fn: (() => void) | null): void { fault = fn; }
export function __resetPartsReadCountsForTests(): void { equalAt.clear(); compareStats.compares = 0; compareStats.shortCircuits = 0; memo.clear(); memoScheduled = false; for (const k of Object.keys(counts) as (keyof PartsReadCounts)[]) counts[k] = 0; fault = null; }

/** The flag's value without counting a failure (the list asks it once before deciding to batch; the readers count their own failures). */
export function readFromPartsPeek(): boolean { try { return getHouseholdSettingValue(CODING_READ_FROM_PARTS_KEY) === true; } catch { return false; } }

/** The flag read fails closed: a settings read that throws counts as OFF (counted failed), so no reader or stream ever fails because of the flag. */
export function readFromPartsOn(): boolean {
  try {
    const on = getHouseholdSettingValue(CODING_READ_FROM_PARTS_KEY) === true;
    if (!on && equalAt.size > 0) equalAt.clear(); // a flag flip never reuses a verdict from before it
    return on;
  } catch { counts.failed++; equalAt.clear(); return false; }
}

/** The one gate for every reader of the copy: the session is this actor's, its chat is this actor's own (a workspace is never read through anyone else's or a shared chat),
 *  and the actor is its owner at adult band by the same helper the turns routes use. Returns the chat to read through, or null. */
function readGate(sessionId: string, actor: PersonRow): { id: string; personId: string } | null {
  const session = db.select({ personId: codingSessions.personId }).from(codingSessions).where(and(eq(codingSessions.id, sessionId), eq(codingSessions.personId, actor.id))).get();
  const chat = session ? db.select({ id: conversations.id, personId: conversations.personId }).from(conversations)
    .where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, actor.id), ne(conversations.status, "deleted"))).get() : undefined;
  return gateChat(session !== undefined, chat, actor);
}
/** The one gate predicate: readGate (one session) and the list's batch loader both feed it, so there is no second definition of who may read the copy. */
function gateChat(sessionIsActors: boolean, chat: { id: string; personId: string } | undefined, actor: PersonRow): { id: string; personId: string } | null {
  return !sessionIsActors || !chat || !workspaceReadableBy(actor, chat.personId) ? null : chat;
}

// CODE-08 step 6d: what the session list shares across its sessions WHEN THE FLAG IS ON (flag off never builds this: the list runs the old per-session statements).
// The list reads every session's transcript facts, and each used to pay its own gate and copy queries (about 0.7 ms a session). This context resolves the actor
// once and, per chunk of LIST_CHUNK sessions, reads data_version and then loads the old table's messages, and lazily the workspace chats and the copy rows, one
// statement each, so the statement count does not grow with the number of sessions inside a chunk. Only one chunk is held at a time: moving to the next chunk
// drops the previous one's messages. It only supplies rows: every verdict, counter, fallback and the gate itself are the single-session code, fed from here.
// Anything not in the context (another person, a session outside the list) takes the single-session path.
// data_version is read FIRST for a chunk, before any of its rows are loaded: a write by another connection after that read can only make the stored verdict
// look older than the rows (it is recomputed next time), never newer.
const LIST_CHUNK = 100;
type MessageRow = typeof codingMessages.$inferSelect;
type PartRow = typeof conversationTurnParts.$inferSelect;
export interface ListReadContext {
  readonly personId: string;
  has(sessionId: string): boolean;
  actor(): PersonRow | undefined;
  /** data_version as read before this session's chunk was loaded. */
  dataVersion(sessionId: string): number;
  /** The old table's messages for the session, as listCodingMessages returns them. */
  wire(sessionId: string): CodingMessageWire[];
  raw(sessionId: string): MessageRow[];
  /** The session's workspace chat as readGate's query finds it (not deleted, the actor's own; the lowest rowid when there are several), or undefined. */
  chat(sessionId: string): { id: string; personId: string } | undefined;
  /** The copy rows hanging from the session's chat for this session's own messages, in seq order. */
  copy(sessionId: string, chatId: string): PartRow[];
}
export function listReadContext(personId: string, sessionIds: readonly string[], wantedIds: readonly string[], actorOf: () => PersonRow | undefined): ListReadContext {
  const members = new Set(sessionIds);
  const wanted = new Set(wantedIds);
  const first = new Map<string, number>(); // first position of an id (a duplicated id belongs to the chunk of its first position)
  sessionIds.forEach((id, i) => { if (!first.has(id)) first.set(id, i); });
  interface Chunk { index: number; ids: string[]; dv: number; raw: Map<string, MessageRow[]>; wire: Map<string, CodingMessageWire[]>; chats: Map<string, { id: string; personId: string } | undefined> | null; copy: Map<string, PartRow[]> | null }
  let cur: Chunk | null = null;
  let actorMemo: { v: PersonRow | undefined } | null = null;
  const chunkFor = (sessionId: string): Chunk => {
    const at = first.get(sessionId) ?? 0;
    const index = Math.floor(at / LIST_CHUNK);
    if (cur && cur.index === index) return cur;
    cur = null; // release the previous chunk before loading the next
    const ids = [...new Set(sessionIds.slice(index * LIST_CHUNK, (index + 1) * LIST_CHUNK))];
    const dv = dataVersion(); // before any row of this chunk is read
    const rows = db.select().from(codingMessages).where(and(inArray(codingMessages.sessionId, ids), eq(codingMessages.personId, personId))).orderBy(asc(codingMessages.seq)).all();
    const raw = new Map<string, MessageRow[]>(ids.map((id) => [id, []]));
    for (const r of rows) raw.get(r.sessionId)?.push(r);
    cur = { index, ids, dv, raw, wire: new Map(), chats: null, copy: null };
    return cur;
  };
  const chatsOf = (c: Chunk) => {
    if (!c.chats) {
      const ids = c.ids.filter((id) => wanted.has(id));
      c.chats = new Map(ids.map((id) => [id, undefined]));
      if (ids.length > 0) {
        const rows = db.select({ id: conversations.id, personId: conversations.personId, sessionId: conversations.codingSessionId }).from(conversations)
          .where(and(inArray(conversations.codingSessionId, ids), eq(conversations.personId, personId), ne(conversations.status, "deleted"))).orderBy(sql`rowid`).all();
        for (const r of rows) if (r.sessionId && c.chats.get(r.sessionId) === undefined) c.chats.set(r.sessionId, { id: r.id, personId: r.personId });
      }
    }
    return c.chats;
  };
  const ctx: ListReadContext = {
    personId,
    has: (sessionId) => members.has(sessionId),
    actor: () => { if (!actorMemo) actorMemo = { v: actorOf() }; return actorMemo.v; },
    dataVersion: (sessionId) => chunkFor(sessionId).dv,
    raw: (sessionId) => chunkFor(sessionId).raw.get(sessionId) ?? [],
    wire: (sessionId) => { const c = chunkFor(sessionId); let w = c.wire.get(sessionId); if (!w) { w = (c.raw.get(sessionId) ?? []).map(toWire); c.wire.set(sessionId, w); } return w; },
    chat: (sessionId) => chatsOf(chunkFor(sessionId)).get(sessionId),
    copy: (sessionId, chatId) => {
      const c = chunkFor(sessionId);
      if (!c.copy) {
        const chats = chatsOf(c);
        const bySession = new Map<string, string>(); // chat id -> session id
        for (const [sid, chat] of chats) if (chat) bySession.set(chat.id, sid);
        c.copy = new Map([...bySession.keys()].map((id) => [id, []]));
        if (bySession.size > 0) {
          const rows = db.select({ part: conversationTurnParts, chatId: conversationTurns.conversationId, messageSession: codingMessages.sessionId }).from(conversationTurnParts)
            .innerJoin(conversationTurns, eq(conversationTurns.id, conversationTurnParts.turnId))
            .innerJoin(codingMessages, eq(codingMessages.id, conversationTurnParts.messageId))
            .where(and(inArray(conversationTurns.conversationId, [...bySession.keys()]), inArray(codingMessages.sessionId, [...bySession.values()]), eq(codingMessages.personId, personId)))
            .orderBy(asc(conversationTurnParts.seq)).all();
          // A part row counts only for the session whose message it copies (a row hanging from another session's chat reads as missing, as in the single-session read).
          for (const r of rows) if (r.chatId && bySession.get(r.chatId) === r.messageSession) c.copy.get(r.chatId)!.push(r.part);
        }
      }
      return c.copy.get(chatId) ?? [];
    },
  };
  return ctx;
}

type Fallback = Exclude<keyof PartsReadCounts, "served" | "polled" | "reused">;

/** The session's messages, newest last, as the old reader returns them: from the copy when every guard holds, else from coding_messages. Never throws. */
export function readCodingMessagesFromParts(sessionId: string, actor: PersonRow, after?: number, listCtx?: ListReadContext): CodingMessageWire[] {
  // The list passes its context; it is used only for a session in the list read by the list's own person, anything else is the single-session read.
  const ctx = listCtx && after === undefined && listCtx.personId === actor.id && listCtx.has(sessionId) ? listCtx : undefined;
  // The poll cursor (`after`) always uses the old tail reader: one indexed seq filter, never a whole-transcript load, on every path (flag off, flag on, any fallback).
  // Serving a tail from the copy would need the full compare anyway, so the old reader is both the cheaper and the correct answer.
  const direct = (): CodingMessageWire[] => (after === undefined ? listCodingMessages(actor.id, sessionId) : listCodingMessagesAfter(actor.id, sessionId, after));
  const old = ctx ? (): CodingMessageWire[] => { try { return ctx.wire(sessionId); } catch { return direct(); } } : direct;
  const fallback = (why: Fallback, quiet = false): CodingMessageWire[] => {
    counts[why]++;
    if (!quiet) appendLogLine(`coding read_from_parts_fallback why=${why} served=${counts.served} flagOff=${counts.flagOff} gate=${counts.gate} notEqual=${counts.notEqual} incomplete=${counts.incomplete} failed=${counts.failed}`);
    return old();
  };
  if (!readFromPartsOn()) { counts.flagOff++; return old(); }
  if (after !== undefined) { counts.polled++; return old(); }
  try {
    fault?.();
    const chat = ctx ? gateChat(true, ctx.chat(sessionId), actor) : readGate(sessionId, actor);
    if (!chat) return fallback("gate");

    // Same generation, same data_version and an EQUAL verdict for this actor and role: the compare would read the same rows and say the same thing, so only the copy is read.
    const key = verdictKey(sessionId, chat.id, actor);
    const gen = transcriptGeneration();
    const dv = ctx ? ctx.dataVersion(sessionId) : dataVersion();
    const known = equalAt.get(key);
    // A remembered "not equal" or "incomplete" only means "use the old table", which is always correct; it is dropped by the same bumps and guards.
    if (known && known.gen === gen && known.dataVersion === dv && known.kind !== "equal") { compareStats.shortCircuits++; return fallback(known.kind, true); } // counted, not logged again: the log line was written when the verdict was made
    if (known && known.gen === gen && known.dataVersion === dv) {
      const rows = ctx ? ctx.copy(sessionId, chat.id) : db.select({ part: conversationTurnParts }).from(conversationTurnParts)
        .innerJoin(conversationTurns, eq(conversationTurns.id, conversationTurnParts.turnId))
        .where(and(eq(conversationTurns.conversationId, chat.id), inArray(conversationTurnParts.messageId, db.select({ id: codingMessages.id }).from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, actor.id))))))
        .orderBy(asc(conversationTurnParts.seq)).all().map((r) => r.part);
      compareStats.shortCircuits++;
      counts.served++;
      return rows.map((r) => ({ id: r.messageId, session_id: sessionId, seq: r.seq, role: r.role, parts: r.parts as CodingMessageWire["parts"], created_at: r.messageCreatedAt }));
    }
    equalAt.delete(key);

    const source: CodingMessageRow[] = (ctx ? ctx.raw(sessionId) : db.select().from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, actor.id))).orderBy(asc(codingMessages.seq)).all())
      .map((r) => ({ id: r.id, sessionId: r.sessionId, personId: r.personId, seq: r.seq, role: r.role, parts: r.parts as unknown[], createdAt: r.createdAt, hlc: r.hlc }));
    // Only part rows whose turn is in this chat count; a row hanging from another conversation reads as missing, so the compare refuses it.
    const rows = source.length === 0 ? [] : ctx ? ctx.copy(sessionId, chat.id) : db.select({ part: conversationTurnParts }).from(conversationTurnParts)
      .innerJoin(conversationTurns, eq(conversationTurns.id, conversationTurnParts.turnId))
      .where(and(eq(conversationTurns.conversationId, chat.id), inArray(conversationTurnParts.messageId, source.map((m) => m.id)))).orderBy(asc(conversationTurnParts.seq)).all().map((r) => r.part);
    const stored: TurnPartRow[] = rows.map((r) => ({ ...r, parts: r.parts as unknown[] }));
    compareStats.compares++;
    const report = compareTurnParts(source, stored, MAX_COPY_PARTS_CHARS);
    // A message the copy never took (too large, or with no turn row to hang from) means the copy is not whole: the old reader answers.
    // A verdict made inside an open transaction could describe state that is later rolled back, so it is never remembered there.
    const remember = (kind: VerdictKind) => { if (sqlite.inTransaction) return; if (equalAt.size >= MAX_VERDICTS) equalAt.clear(); equalAt.set(key, { gen, dataVersion: dv, kind }); };
    if (report.skippedTooLarge.length > 0 || report.differences.some((d) => d.kind === "missing")) { remember("incomplete"); return fallback("incomplete"); }
    if (!report.ok) { remember("notEqual"); return fallback("notEqual"); }
    const out: CodingMessageWire[] = stored.map((r) => ({ id: r.messageId, session_id: sessionId, seq: r.seq, role: r.role, parts: r.parts as CodingMessageWire["parts"], created_at: r.messageCreatedAt }));
    remember("equal");
    counts.served++;
    return out;
  } catch (e) {
    equalAt.clear();
    counts.failed++;
    try { appendLogLine(`coding read_from_parts_failed failed=${counts.failed} kind=${e instanceof Error ? e.name : "error"}`); } catch { /* the log is never the reason a read fails */ }
    return old();
  }
}

export interface CodingMessagePage { messages: CodingMessageWire[]; has_earlier: boolean }

const toSourceRow = (r: typeof codingMessages.$inferSelect): CodingMessageRow => ({ id: r.id, sessionId: r.sessionId, personId: r.personId, seq: r.seq, role: r.role, parts: r.parts as unknown[], createdAt: r.createdAt, hlc: r.hlc });

/** One page of the transcript (the old pageCodingMessages' answer): from the copy when the same gate and a window compare hold, else from coding_messages. Never throws.
 *  Cost class kept: at most `limit` rows from each table plus one probe row each, seq-bounded; the whole transcript is never loaded. The compare covers exactly the
 *  window (and has_earlier), so a difference outside it cannot change these bytes and is the full read's business. */
export function readCodingMessagePageFromParts(sessionId: string, actor: PersonRow, before: number | undefined, limit: number): CodingMessagePage {
  const old = (): CodingMessagePage => pageCodingMessages(actor.id, sessionId, before, limit);
  const fallback = (why: Fallback): CodingMessagePage => {
    counts[why]++;
    appendLogLine(`coding read_from_parts_fallback why=${why} served=${counts.served} flagOff=${counts.flagOff} gate=${counts.gate} notEqual=${counts.notEqual} incomplete=${counts.incomplete} failed=${counts.failed}`);
    return old();
  };
  if (!readFromPartsOn()) { counts.flagOff++; return old(); }
  try {
    fault?.();
    const chat = readGate(sessionId, actor);
    if (!chat) return fallback("gate");

    const scope = and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, actor.id));
    const sourceRows = db.select().from(codingMessages).where(before === undefined ? scope : and(scope, lt(codingMessages.seq, before))).orderBy(desc(codingMessages.seq)).limit(limit).all().reverse();
    const source = sourceRows.map(toSourceRow);
    const sourceEarlier = source.length > 0 && db.select({ seq: codingMessages.seq }).from(codingMessages).where(and(scope, lt(codingMessages.seq, source[0]!.seq))).limit(1).get() !== undefined;

    // The copy is asked for its own window by seq (never by the source's ids), so a row the source does not have shows as extra, a row it lacks as missing.
    const inChat = eq(conversationTurns.conversationId, chat.id);
    const copyRows = db.select({ part: conversationTurnParts }).from(conversationTurnParts).innerJoin(conversationTurns, eq(conversationTurns.id, conversationTurnParts.turnId))
      .where(before === undefined ? inChat : and(inChat, lt(conversationTurnParts.seq, before))).orderBy(desc(conversationTurnParts.seq)).limit(limit).all().map((r) => r.part).reverse();
    const stored: TurnPartRow[] = copyRows.map((r) => ({ ...r, parts: r.parts as unknown[] }));
    const copyEarlier = stored.length > 0 && db.select({ id: conversationTurnParts.id }).from(conversationTurnParts).innerJoin(conversationTurns, eq(conversationTurns.id, conversationTurnParts.turnId))
      .where(and(inChat, lt(conversationTurnParts.seq, stored[0]!.seq))).limit(1).get() !== undefined;

    const report = compareTurnParts(source, stored, MAX_COPY_PARTS_CHARS);
    if (report.skippedTooLarge.length > 0 || report.differences.some((d) => d.kind === "missing")) return fallback("incomplete");
    if (!report.ok || sourceEarlier !== copyEarlier) return fallback("notEqual");
    const messages: CodingMessageWire[] = stored.map((r) => ({ id: r.messageId, session_id: sessionId, seq: r.seq, role: r.role, parts: r.parts as CodingMessageWire["parts"], created_at: r.messageCreatedAt }));
    counts.served++;
    return { messages, has_earlier: copyEarlier };
  } catch (e) {
    counts.failed++;
    try { appendLogLine(`coding read_from_parts_failed failed=${counts.failed} kind=${e instanceof Error ? e.name : "error"}`); } catch { /* the log is never the reason a read fails */ }
    return old();
  }
}

// CODE-08 step 6a: the question and review finders. They DECIDE STATE (needs_you, a pending question, a review card), so a stale copy could hide an approval.
// The copy serves them only through readCodingMessagesFromParts, whose compare for this session runs in the same synchronous block as the read it serves
// (no await between the compare and the rows returned), so an answer that landed before this call is in the source and the copy is either equal to it or refused.
// What is remembered, exactly: the list the one compare served (or the old reader's list when the compare refused), per session id, person id and role,
// for the rest of the current synchronous tick only. A microtask clears it, and so does any write to the transcript or its copy (a generation counter every
// writer bumps: append, replace, write-through, import, move and undo, purge, person erasure, conversation tombstone and retention deletes). Nothing is
// remembered across ticks, across a changed role or person, or while the flag is off. The counter only grows and is compared for equality with the value
// captured when the memo was made, so it needs no test reset and a test file that shares it with another cannot be affected. Same rows, same order, same message ids and part objects as the old finders (one shared extraction).
// With no actor row (or one that is not the session's person) the old finder answers. Flag off: the old finder, same arguments, counted flagOff.
// Cost: flag off is the old finder and nothing else (the flag is read first, `who` is never called, so no people lookup and no other query). Flag on: one compare
// per session per tick, remembered until a microtask clears it or any transcript write bumps the generation (a list poll with 20 needs_you rows compares each
// session once however many finders ask). The remembered list is only ever read by the finders, which build new rows from it.
export type PartsActor = PersonRow | undefined | (() => PersonRow | undefined);
const memo = new Map<string, { gen: number; messages: CodingMessageWire[] }>();
let memoScheduled = false;
export function __clearPartsMemoForTests(): void { memo.clear(); memoScheduled = false; }
function remembered(sessionId: string, actor: PersonRow, ctx?: ListReadContext): CodingMessageWire[] {
  const key = `${sessionId}|${actor.id}|${actor.role}`;
  const hit = memo.get(key);
  if (hit && hit.gen === transcriptGeneration()) { counts.reused++; return hit.messages; }
  const gen = transcriptGeneration();
  const messages = readCodingMessagesFromParts(sessionId, actor, undefined, ctx);
  memo.set(key, { gen, messages });
  if (!memoScheduled) { memoScheduled = true; queueMicrotask(() => { memo.clear(); memoScheduled = false; }); }
  return messages;
}
function viaCopy<T>(personId: string, sessionId: string, who: PartsActor, old: () => T, extract: (m: CodingMessageWire[]) => T, ctx?: ListReadContext): T {
  if (!readFromPartsOn()) { counts.flagOff++; return old(); }
  const actor = typeof who === "function" ? who() : who;
  if (!actor || actor.id !== personId) return old();
  return extract(remembered(sessionId, actor, ctx));
}
// With a list context the old table's answer comes from the messages the list already loaded (the same extraction over the same rows), not a query per session.
const inCtx = <T>(ctx: ListReadContext | undefined, sessionId: string, direct: () => T, extract: (m: CodingMessageWire[]) => T): (() => T) => (ctx && ctx.has(sessionId) ? () => { try { return extract(ctx.wire(sessionId)); } catch { return direct(); } } : direct);
export function readQuestionPartsFromParts(personId: string, sessionId: string, actor: PartsActor, ctx?: ListReadContext): QuestionPartRow[] {
  return viaCopy(personId, sessionId, actor, inCtx(ctx, sessionId, () => listQuestionParts(personId, sessionId), questionPartsOf), questionPartsOf, ctx);
}
export function readReviewPartsFromParts(personId: string, sessionId: string, actor: PartsActor, ctx?: ListReadContext): ReviewPartRow[] {
  return viaCopy(personId, sessionId, actor, inCtx(ctx, sessionId, () => listReviewParts(personId, sessionId), reviewPartsOf), reviewPartsOf, ctx);
}
// CODE-08 step 6b: the failure line and Retry. lastErrorStopCode decides the failure sentence a session shows and lastUserText decides which message Retry runs again.
// Same pattern as the finders: flag first (off returns the old function before any lookup), then the one whole-session compare, else the old table (counted).
export function readLastErrorStopFromParts(personId: string, sessionId: string, actor: PartsActor, ctx?: ListReadContext): { code: string; at: string } | null {
  return viaCopy(personId, sessionId, actor, inCtx(ctx, sessionId, () => lastErrorStopCode(personId, sessionId), errorStopOf), errorStopOf, ctx);
}
export function readLastUserTextFromParts(personId: string, sessionId: string, actor: PartsActor): string | null {
  return viaCopy(personId, sessionId, actor, () => lastUserText(personId, sessionId), userTextOf);
}
