// CODE-08 step D, reader 8: the turn engine's one read of a coding session's transcript (the text that becomes the model's context, resume, compact and the
// changes dedupe). INTERNAL: no route imports it (a test lists its importers), it takes the session's person id and never an actor from a request.
// Key OFF (the default, and any read of the keys that fails): the old reader, listCodingMessages, and nothing else (statement for statement the same).
// Key ON needs coding.read_from_parts AND coding.write_parts_first ON too (any other combination counts as OFF). Then the copy is used only through the one reader that
// already guards it (readCodingMessagesFromParts: the session's chat is its owner's, the owner is an adult, the whole-session compare is EQUAL right now with nothing
// too large or unplaced, remembered only while the transcript generation and data_version are unchanged). Any doubt or fault reads coding_messages for the whole
// read, so the model is told the same bytes. Never throws because of the copy. Counts only, never ids or content.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { codingReadFromPartsCounts, readCodingMessagesFromParts } from "@/lib/codingReadFromParts";
import { listCodingMessages, type CodingMessageWire } from "@/lib/codingTranscript";
import { partsFirstOn } from "@/lib/codingPartsFirst";
import { getHouseholdSettingValue } from "@/lib/settings";
import { appendLogLine } from "@/lib/log";
import { CODING_READ_FROM_PARTS_KEY, CODING_READ_PARTS_INTERNAL_KEY } from "@/settings/codingTranscriptKeys";
import type { PersonRow } from "@/types";

/** The ONLY fields of a part the turn engine reads from a transcript (the prompt context, hasPrior, resume, compact, the changes dedupe, the measure-first reply). The copy
 *  holds the same content but may hold object keys in another order, so its JSON text can differ from the old table's: nothing here may read a part's other fields, hash
 *  or re-serialize a part. A test scans the engine files against this list. */
export const TURN_READS_PART_FIELDS = ["type", "text", "tool", "summary", "keep_from_seq", "files"] as const;

export interface TurnTranscriptCounts { served: number; keyOff: number; fallback: number; fallbackDuplicateSeq: number; failed: number }
const counts: TurnTranscriptCounts = { served: 0, keyOff: 0, fallback: 0, fallbackDuplicateSeq: 0, failed: 0 };
export function codingTurnTranscriptCounts(): Readonly<TurnTranscriptCounts> { return { ...counts }; }
export function __resetTurnTranscriptCountsForTests(): void { for (const k of Object.keys(counts) as (keyof TurnTranscriptCounts)[]) counts[k] = 0; }

/** All three keys must be on; a settings read that throws counts as off. The values are the settings cache's: no statement once warm. */
export function turnTranscriptFromPartsOn(): boolean {
  try {
    return getHouseholdSettingValue(CODING_READ_PARTS_INTERNAL_KEY) === true
      && getHouseholdSettingValue(CODING_READ_FROM_PARTS_KEY) === true
      && partsFirstOn();
  } catch { return false; }
}

/** The session's messages for the turn engine, oldest first: from the copy when every guard holds, else exactly listCodingMessages. */
export function readCodingTranscriptForTurn(personId: string, sessionId: string): CodingMessageWire[] {
  if (!turnTranscriptFromPartsOn()) { counts.keyOff++; return listCodingMessages(personId, sessionId); }
  try {
    const actor = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
    if (!actor) { counts.fallback++; return listCodingMessages(personId, sessionId); }
    const servedBefore = codingReadFromPartsCounts().served;
    const out = readCodingMessagesFromParts(sessionId, actor); // refuses and falls back by itself, counted there
    if (codingReadFromPartsCounts().served <= servedBefore) { counts.fallback++; return out; } // the old table already answered
    // Two messages with the same seq: the copy and the old table may break the tie differently, so the prompt order could differ. The old table answers the whole read.
    if (new Set(out.map((m) => m.seq)).size !== out.length) { counts.fallback++; counts.fallbackDuplicateSeq++; return listCodingMessages(personId, sessionId); }
    counts.served++;
    return out;
  } catch (e) {
    counts.failed++;
    try { appendLogLine(`coding read_parts_internal_failed failed=${counts.failed} kind=${e instanceof Error ? e.name : "error"}`); } catch { /* the log is never the reason a turn fails */ }
    return listCodingMessages(personId, sessionId);
  }
}

/** What a turn tells the model ahead of the person's message once the thread was compacted: the marker text and the kept messages ("" with no marker). The one definition the turn runner uses. */
export function compactionContextOf(transcript: CodingMessageWire[]): string {
  const compaction = transcript.findLast((m) => m.parts.some((p) => p.type === "compaction"));
  const marker = compaction?.parts.find((p) => p.type === "compaction");
  return marker?.type === "compaction" ? `${marker.text}\n\n${transcript.filter((m) => m.seq >= marker.keep_from_seq && m.seq < compaction!.seq).map((m) => `${m.role}: ${m.parts.map((p) => p.type === "text" ? p.text : p.type === "tool" ? `[${p.tool}: ${p.summary}]` : "").filter(Boolean).join(" ")}`).join("\n\n")}\n\n` : "";
}
