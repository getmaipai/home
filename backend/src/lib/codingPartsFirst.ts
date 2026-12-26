// CODE-08 step C: the parts-first write, behind its own household key `coding.write_parts_first` (default OFF; the old order is untouched while it is off).
// ON: a coding message is stored in ONE SQLite transaction that writes the chat copy (conversation_turn_parts) first and the original (coding_messages) second,
// from one serialization of the parts. Both rows or neither. The copy wins: its row is the one that must succeed, and the original is derived from the same text
// in the same transaction. A failure in either insert rolls both back, the message is not recorded, a counts-only line is logged and the ORIGINAL error is rethrown,
// so the turn fails the same way it does today when the coding_messages insert fails.
// Placement: the message needs its owner's chat and a turn row (created in the same transaction by the import's own mapper). This module NEVER creates a chat: a chat
// appears only through the lazy triggers that exist today (the chat list, the transcript job, the deep link, the import). A message that cannot be placed (no chat yet,
// a deleted or temporary chat, a person who is no longer an adult, a turn that belongs to another chat) is NOT written here: the caller falls back to the old order and the
// miss is counted (`fallbackNotPlaced`). Nothing is ever dropped.
// Size: nothing is cut. A message whose parts JSON is over the 4 MiB copy limit is stored WHOLE in coding_messages by the old order (the copy skips it and counts
// tooLarge, as today) and this module counts `fallbackTooLarge`. In that one case coding_messages is the only table that can win, there is no atomic pair, and the
// compare and the sweep report the message as skippedTooLarge, never as a divergence. Never logs message text, ids or titles; counts only.
import { and, eq, ne } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversations, people } from "@/db/schema";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { mayRetain } from "@/lib/gate/retention";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { MAX_COPY_PARTS_CHARS, mapMessagesToTurnParts, turnPartId, type CodingMessageRow } from "@/lib/codingTurnParts";
import { turnDraftOf, turnMessages, upsertTurnRow } from "@/lib/codingTurnRows";
import type { CodingMessageWire, CodingPart } from "@/lib/codingTranscript";
import { getHouseholdSettingValue } from "@/lib/settings";
import { appendLogLine } from "@/lib/log";
import { nextHlc } from "@/lib/hlc";
import { CODING_PARTS_FIRST_KEY } from "@/settings/codingTranscriptKeys";
import type { PersonRow } from "@/types";

export interface PartsFirstCounts { both: number; updatedBoth: number; fallbackNotPlaced: number; fallbackTooLarge: number; turnsCreated: number; failed: number }
const counts: PartsFirstCounts = { both: 0, updatedBoth: 0, fallbackNotPlaced: 0, fallbackTooLarge: 0, turnsCreated: 0, failed: 0 };
export function codingPartsFirstCounts(): Readonly<PartsFirstCounts> { return { ...counts }; }
export function __resetPartsFirstCountsForTests(): void { for (const k of Object.keys(counts) as (keyof PartsFirstCounts)[]) counts[k] = 0; }

/** The key fails closed: a settings read that throws counts as OFF (the old order runs). The value is the settings cache's: no statement once warm. */
export function partsFirstOn(): boolean {
  try { return getHouseholdSettingValue(CODING_PARTS_FIRST_KEY) === true; } catch { return false; }
}

/** The one place a coding session's next seq is allocated (the old order and this one both call it). */
export function nextCodingSeq(sessionId: string): number {
  return ((sqlite.query("SELECT MAX(seq) AS top FROM coding_messages WHERE session_id = ?").get(sessionId) as { top: number | null }).top ?? 0) + 1;
}

/** The chat that will hold the message, or null (not placeable). Runs before the transaction. */
function placeChat(sessionId: string, personId: string): { id: string; mode: string } | null {
  const actor = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!actor) return null;
  const find = () => db.select({ id: conversations.id, mode: conversations.mode }).from(conversations)
    .where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, personId), ne(conversations.status, "deleted"))).get();
  const chat = find(); // never created here: only the existing lazy triggers make a chat
  if (!chat) return null;
  // The same guard the transcript import applies: adult band, and a temporary chat keeps nothing.
  const band = audienceBand(actor);
  return isAdultBand(band) && mayRetain("transcript", { temporary: chat.mode === "temporary", band }) ? chat : null;
}

/**
 * Inside the transaction: the turn the message hangs from. The words and the grouping of the turn row come from the import's own mapper (codingTurnRows.ts), and the part's
 * place from the part mapper the write-through uses, so there is no third definition. Null when the turn belongs to another chat or the message has no turn at all.
 */
function placeInTurn(chatId: string, personId: string, sessionId: string, wire: CodingMessageWire): string | null {
  const msgs = turnMessages(sessionId, wire.seq, wire.role, wire);
  const draft = turnDraftOf(sessionId, msgs);
  const turnIds = new Set<string>();
  if (draft) {
    const have = sqlite.query("SELECT conversation_id AS c FROM conversation_turns WHERE id = ?").get(draft.key) as { c: string } | null;
    if (have && have.c !== chatId) return null;
    if (upsertTurnRow(chatId, personId, draft) === "inserted") counts.turnsCreated++;
    turnIds.add(draft.key);
  }
  const rowOf = (m: { id: string; seq: number; role: "user" | "agent" | "system" }): CodingMessageRow => ({ id: m.id, sessionId, personId, seq: m.seq, role: m.role, parts: [], createdAt: "", hlc: "" });
  let placed = mapMessagesToTurnParts(sessionId, msgs.map(rowOf), turnIds, () => "").parts.find((p) => p.messageId === wire.id);
  if (!placed) {
    // The message's own turn has no words (a lone usage message at the start): the mapper takes the nearest turn that has a row, looking across the whole session.
    const all = sqlite.query("SELECT id, seq, role FROM coding_messages WHERE session_id = ? AND id != ?").all(sessionId, wire.id) as Array<{ id: string; seq: number; role: "user" | "agent" | "system" }>;
    const ids = new Set((sqlite.query("SELECT id FROM conversation_turns WHERE conversation_id = ? AND id LIKE ?").all(chatId, `coding:${sessionId}:%`) as { id: string }[]).map((r) => r.id));
    placed = mapMessagesToTurnParts(sessionId, [...all, wire].map(rowOf), ids, () => "").parts.find((p) => p.messageId === wire.id);
  }
  return placed?.turnId ?? null;
}

function inTransaction<T>(fn: () => T): T {
  const run = sqlite.transaction(fn);
  return sqlite.inTransaction ? run() : run.immediate();
}

function failed(e: unknown): never {
  counts.failed++;
  try { appendLogLine(`coding parts_first_write_failed failed=${counts.failed} both=${counts.both} updatedBoth=${counts.updatedBoth} fallbackNotPlaced=${counts.fallbackNotPlaced} kind=${e instanceof Error ? e.name : "error"}`); } catch { /* the log is never the reason a write fails differently */ }
  throw e;
}
function notPlaced(): null {
  counts.fallbackNotPlaced++;
  if (counts.fallbackNotPlaced === 1 || counts.fallbackNotPlaced % 100 === 0) { try { appendLogLine(`coding parts_first_fallback_not_placed fallbackNotPlaced=${counts.fallbackNotPlaced} both=${counts.both}`); } catch { /* counts only */ } }
  return null;
}
/** The parts JSON both tables store, or null when it is over the copy limit (the old order then stores it whole in coding_messages and the copy skips it). */
function serialize(parts: unknown[]): string | null {
  const text = JSON.stringify(parts);
  if (text.length <= MAX_COPY_PARTS_CHARS) return text;
  counts.fallbackTooLarge++;
  if (counts.fallbackTooLarge === 1 || counts.fallbackTooLarge % 100 === 0) { try { appendLogLine(`coding parts_first_fallback_too_large fallbackTooLarge=${counts.fallbackTooLarge} limit=${MAX_COPY_PARTS_CHARS}`); } catch { /* counts only */ } }
  return null;
}

/** One new message, parts first, both tables in one transaction. Null (nothing written) when the message cannot be placed: the caller then runs the old order. A failed write throws the original error after rolling both back. */
export function appendPartsFirst(input: { sessionId: string; personId: string; role: "user" | "agent" | "system"; parts: unknown[]; id: string }): { id: string; seq: number } | null {
  const text = serialize(input.parts);
  if (text === null) return null;
  const chat = placeChat(input.sessionId, input.personId);
  if (!chat) return notPlaced();
  const createdAt = new Date().toISOString();
  bumpTranscriptGeneration();
  try {
    return inTransaction(() => {
      const seq = nextCodingSeq(input.sessionId);
      const hlc = nextHlc();
      const turnId = placeInTurn(chat.id, input.personId, input.sessionId, { id: input.id, session_id: input.sessionId, seq, role: input.role, parts: JSON.parse(text) as CodingPart[], created_at: createdAt });
      if (!turnId) throw new PartsFirstNotPlaced();
      sqlite.query("INSERT INTO conversation_turn_parts (id, turn_id, message_id, seq, role, parts, message_created_at, source_hlc, hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(turnPartId(input.id), turnId, input.id, seq, input.role, text, createdAt, hlc, nextHlc());
      sqlite.query("INSERT INTO coding_messages (id, session_id, person_id, seq, role, parts, created_at, hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(input.id, input.sessionId, input.personId, seq, input.role, text, createdAt, hlc);
      counts.both++;
      return { id: input.id, seq };
    });
  } catch (e) {
    if (e instanceof PartsFirstNotPlaced) return notPlaced();
    return failed(e);
  }
}

class PartsFirstNotPlaced extends Error {}

/** One replaced message (a streaming edit, a resolved approval): the copy row and the original change in one transaction, copy first. False (nothing written) when the message has no copy row and cannot be placed. */
export function replacePartsFirst(personId: string, messageId: string, sessionId: string, parts: unknown[]): boolean {
  const have = sqlite.query("SELECT p.id AS id, p.turn_id AS turn_id, t.conversation_id AS chat FROM conversation_turn_parts p JOIN conversation_turns t ON t.id = p.turn_id WHERE p.message_id = ?").get(messageId) as { id: string; turn_id: string; chat: string } | null;
  const text = serialize(parts);
  if (text === null) return false; // the old order stores it whole and removes a stale copy row
  let chat: { id: string; mode: string } | null = null;
  if (!have) { chat = placeChat(sessionId, personId); if (!chat) { notPlaced(); return false; } }
  bumpTranscriptGeneration();
  try {
    return inTransaction(() => {
      const m = sqlite.query("SELECT seq, role, created_at FROM coding_messages WHERE id = ? AND person_id = ?").get(messageId, personId) as { seq: number; role: "user" | "agent" | "system"; created_at: string } | null;
      if (!m) throw new PartsFirstNotPlaced();
      const hlc = nextHlc();
      const wire: CodingMessageWire = { id: messageId, session_id: sessionId, seq: m.seq, role: m.role, parts: JSON.parse(text) as CodingPart[], created_at: m.created_at };
      if (have) {
        sqlite.query("UPDATE conversation_turn_parts SET parts = ?, source_hlc = ?, hlc = ? WHERE id = ?").run(text, hlc, nextHlc(), have.id);
        const draft = turnDraftOf(sessionId, turnMessages(sessionId, m.seq, m.role, wire));
        if (draft && draft.key === have.turn_id) upsertTurnRow(have.chat, personId, draft);
      } else {
        const turnId = placeInTurn(chat!.id, personId, sessionId, wire);
        if (!turnId) throw new PartsFirstNotPlaced();
        sqlite.query("INSERT INTO conversation_turn_parts (id, turn_id, message_id, seq, role, parts, message_created_at, source_hlc, hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(turnPartId(messageId), turnId, messageId, m.seq, m.role, text, m.created_at, hlc, nextHlc());
      }
      sqlite.query("UPDATE coding_messages SET parts = ?, hlc = ? WHERE id = ? AND person_id = ?").run(text, hlc, messageId, personId);
      counts.updatedBoth++;
      return true;
    });
  } catch (e) {
    if (e instanceof PartsFirstNotPlaced) { notPlaced(); return false; }
    return failed(e);
  }
}
