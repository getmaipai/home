// CODE-08 step 4: the dual write. Every coding message write also copies the message into conversation_turn_parts, best effort.
// coding_messages stays the reader and the source of truth: nothing reads the copy. The copy is an idempotent upsert keyed by message id (the unique
// index), so a retry or a second run writes nothing new, and a replace (streaming edit, resolved approval) updates the same row in place.
// A failure is counted and logged with counts only, never content or ids, and never reaches the caller: the turn is never failed or delayed by it.
import { and, asc, eq, like } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, conversationTurns, conversations } from "@/db/schema";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { appendLogLine } from "@/lib/log";
import { nextHlc } from "@/lib/hlc";
import { MAX_COPY_PARTS_CHARS, mapMessagesToTurnParts, type CodingMessageRow } from "@/lib/codingTurnParts";

export interface TurnPartsWriteCounts { written: number; updated: number; moved: number; unchanged: number; unplaced: number; tooLarge: number; failed: number }
const counts: TurnPartsWriteCounts = { written: 0, updated: 0, moved: 0, unchanged: 0, unplaced: 0, tooLarge: 0, failed: 0 };
/** `unplaced` and `tooLarge` count distinct messages (once each, not on every later edit of the same message); the set is bounded and forgets when full. */
const noted = { unplaced: new Set<string>(), tooLarge: new Set<string>() };
const SEEN_CAP = 10_000;
function countOnce(kind: "unplaced" | "tooLarge", id: string): boolean {
  if (noted[kind].has(id)) return false;
  if (noted[kind].size >= SEEN_CAP) noted[kind].clear();
  noted[kind].add(id); counts[kind]++;
  return true;
}
export function codingTurnPartsWriteCounts(): Readonly<TurnPartsWriteCounts> { return { ...counts }; }

let fault: (() => void) | null = null;
/** Test hook: runs inside the copy, so a thrown error stands for any write failure. */
export function __setTurnPartsFaultForTests(fn: (() => void) | null): void { fault = fn; }
export function __resetTurnPartsWriteCountsForTests(): void { for (const k of Object.keys(counts) as (keyof TurnPartsWriteCounts)[]) counts[k] = 0; noted.unplaced.clear(); noted.tooLarge.clear(); fault = null; }

interface SrcRow { id: string; session_id: string; person_id: string; seq: number; role: "user" | "agent" | "system"; parts: string; created_at: string; hlc: string }
interface PartRow { id: string; turn_id: string; parts: string; source_hlc: string }

/** The turn key the message belongs to by the grouping rule (a user message opens a turn; a lead non-user message opens the first). */
function ownTurnKey(sessionId: string, seq: number): string {
  const user = sqlite.query("SELECT MAX(seq) AS s FROM coding_messages WHERE session_id = ? AND role = 'user' AND seq <= ?").get(sessionId, seq) as { s: number | null };
  if (user.s !== null) return `coding:${sessionId}:${user.s}`;
  const first = sqlite.query("SELECT MIN(seq) AS s FROM coding_messages WHERE session_id = ?").get(sessionId) as { s: number | null };
  return `coding:${sessionId}:${first.s ?? seq}`;
}

// The parts JSON is read and compared as the stored text, once: no parse and no second serialization on the hot path.
function copyOne(messageId: string): void {
  fault?.();
  const m = sqlite.query("SELECT id, session_id, person_id, seq, role, parts, created_at, hlc FROM coding_messages WHERE id = ?").get(messageId) as SrcRow | null;
  if (!m) { countOnce("unplaced", messageId); return; }
  const existing = sqlite.query("SELECT id, turn_id, parts, source_hlc FROM conversation_turn_parts WHERE message_id = ?").get(messageId) as PartRow | null;
  if (m.parts.length > MAX_COPY_PARTS_CHARS) {
    // A copy that would be stale is removed, so the compare reports the message as skipped rather than as a difference.
    if (existing) sqlite.query("DELETE FROM conversation_turn_parts WHERE id = ?").run(existing.id);
    if (countOnce("tooLarge", messageId)) appendLogLine(`coding turn_parts_skipped_too_large tooLarge=${counts.tooLarge} limit=${MAX_COPY_PARTS_CHARS}`);
    return;
  }
  if (existing) {
    const own = ownTurnKey(m.session_id, m.seq);
    const move = existing.turn_id !== own && sqlite.query("SELECT 1 AS x FROM conversation_turns WHERE id = ?").get(own) !== null;
    const same = existing.parts === m.parts && existing.source_hlc === m.hlc;
    if (!move && same) { counts.unchanged++; return; }
    if (move) sqlite.query("UPDATE conversation_turn_parts SET turn_id = ?, seq = ?, parts = ?, source_hlc = ?, hlc = ? WHERE id = ?").run(own, m.seq, m.parts, m.hlc, nextHlc(), existing.id);
    else sqlite.query("UPDATE conversation_turn_parts SET parts = ?, source_hlc = ?, hlc = ? WHERE id = ?").run(m.parts, m.hlc, nextHlc(), existing.id);
    if (move) counts.moved++; else counts.updated++;
    return;
  }
  const chat = db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.codingSessionId, m.session_id), eq(conversations.personId, m.person_id))).get();
  if (!chat) { countOnce("unplaced", messageId); return; }
  const turnIds = new Set(db.select({ id: conversationTurns.id }).from(conversationTurns)
    .where(and(eq(conversationTurns.conversationId, chat.id), like(conversationTurns.id, `coding:${m.session_id}:%`))).all().map((t) => t.id));
  // The mapper's placement rule needs only seq and role of the neighbours, so the other messages go in without their parts.
  const light: CodingMessageRow[] = db.select({ id: codingMessages.id, seq: codingMessages.seq, role: codingMessages.role }).from(codingMessages)
    .where(eq(codingMessages.sessionId, m.session_id)).orderBy(asc(codingMessages.seq)).all()
    .map((r) => ({ id: r.id, sessionId: m.session_id, personId: m.person_id, seq: r.seq, role: r.role, parts: [], createdAt: "", hlc: "" }));
  const placed = mapMessagesToTurnParts(m.session_id, light, turnIds, () => "").parts.find((p) => p.messageId === m.id);
  if (!placed) { countOnce("unplaced", messageId); return; }
  const r = sqlite.query("INSERT INTO conversation_turn_parts (id, turn_id, message_id, seq, role, parts, message_created_at, source_hlc, hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .run(placed.id, placed.turnId, m.id, m.seq, m.role, m.parts, m.created_at, m.hlc, nextHlc());
  if (r.changes > 0) counts.written++;
}

/** Copies one coding message into conversation_turn_parts. Never throws: a failure is counted and logged (counts only). */
export function writeThroughCodingMessage(messageId: string): void {
  bumpTranscriptGeneration();
  try { copyOne(messageId); } catch (e) {
    counts.failed++;
    try { appendLogLine(`coding turn_parts_write_failed failed=${counts.failed} written=${counts.written} updated=${counts.updated} unplaced=${counts.unplaced} tooLarge=${counts.tooLarge} kind=${e instanceof Error ? e.name : "error"}`); } catch { /* logging must not break the turn either */ }
  }
}
