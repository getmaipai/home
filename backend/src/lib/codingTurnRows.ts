// CODE-08: the ONE place a coding transcript's turn rows are written (conversation_turns, ids coding:<session>:<seq>). The grouping and the words come only from
// mapTranscriptToTurns (codingTranscriptTurns.ts); the import job and the parts-first write both call upsertTurnRow, so the two can never disagree on a turn.
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversationTurns } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { mapTranscriptToTurns, type TranscriptTurnDraft } from "@/lib/codingTranscriptTurns";
import type { CodingMessageWire, CodingPart } from "@/lib/codingTranscript";

/** Writes one turn: inserted when new, updated when its words changed, left alone when equal. A turn id that is not a coding turn is never touched. */
export function upsertTurnRow(chatId: string, personId: string, draft: TranscriptTurnDraft): "inserted" | "updated" | "same" | "skipped" {
  const id = draft.key;
  const exists = db.select().from(conversationTurns).where(eq(conversationTurns.id, id)).get();
  if (exists) {
    if (!id.startsWith("coding:")) return "skipped";
    if (exists.userText === draft.userText && exists.replyText === draft.replyText) return "same";
    db.update(conversationTurns).set({ userText: draft.userText, replyText: draft.replyText, hlc: nextHlc() }).where(eq(conversationTurns.id, id)).run();
    return "updated";
  }
  db.insert(conversationTurns).values({
    id, personId, surface: "chat", conversationId: chatId,
    userText: draft.userText, replyText: draft.replyText, answeredBy: null,
    source: "model", safetyFlagged: false, safetyAction: "allow", bare: false,
    minorSpeaker: false, createdAt: draft.createdAt, judgeStatus: "done", status: "done", hlc: nextHlc(),
  }).run();
  return "inserted";
}

/** The messages of the turn a message belongs to (the opener and everything up to the next user message), as the wire shape, with `extra` standing in for (or added to) the stored row of the same id. */
export function turnMessages(sessionId: string, seq: number, role: string, extra: CodingMessageWire): CodingMessageWire[] {
  let opener: number;
  if (role === "user") opener = seq;
  else {
    const user = sqlite.query("SELECT MAX(seq) AS s FROM coding_messages WHERE session_id = ? AND role = 'user' AND seq < ?").get(sessionId, seq) as { s: number | null };
    if (user.s !== null) opener = user.s;
    else { const first = sqlite.query("SELECT MIN(seq) AS s FROM coding_messages WHERE session_id = ?").get(sessionId) as { s: number | null }; opener = Math.min(first.s ?? seq, seq); }
  }
  const rows = sqlite.query(`SELECT id, session_id, seq, role, parts, created_at FROM coding_messages WHERE session_id = ? AND seq >= ? AND id != ?
    AND seq < COALESCE((SELECT MIN(seq) FROM coding_messages WHERE session_id = ? AND role = 'user' AND seq > ?), 9007199254740991)`).all(sessionId, opener, extra.id, sessionId, opener) as Array<{ id: string; session_id: string; seq: number; role: "user" | "agent" | "system"; parts: string; created_at: string }>;
  return [...rows.map((r) => ({ id: r.id, session_id: r.session_id, seq: r.seq, role: r.role, parts: JSON.parse(r.parts) as CodingPart[], created_at: r.created_at })), extra].sort((a, b) => a.seq - b.seq);
}

/** The draft of the turn a message is in (null when the turn has no words), built by the import's own mapper from that turn's messages. */
export function turnDraftOf(sessionId: string, messages: CodingMessageWire[]): TranscriptTurnDraft | null {
  return mapTranscriptToTurns(sessionId, messages)[0] ?? null;
}
