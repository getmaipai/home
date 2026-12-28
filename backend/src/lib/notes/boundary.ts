// HOME-08: where a memory ends and a note begins. A note is what a person chose to keep: it never fades and only its owner
// deletes it. A memory is what the assistant learned: short facts that can fade, merge or be purged. Memory purge, forget and
// retention code never imports the notes store, so a purge cannot reach a note, its tables or its vault file.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { isAdultBand } from "@/lib/audience";
import { nextHlc } from "@/lib/hlc";
import { originalSourceOf, promotedNoteExists, promotedNoteIdOf, promotedSource } from "@/lib/memoryVoice";
import { invalidateSentUserMessages } from "@/lib/sentUserMessages";
import type { QueryVector } from "@/lib/memory";
import type { ContextItem } from "@/lib/turnMachine/contract";
import type { Result } from "@/lib/result";
import type { PersonRow } from "@/types";
import { canReadNotes } from "./access";
import { readNote, type NoteResult } from "./store";
import { parseNote } from "./index";
import { searchNotes } from "./search";

/** Most notes one turn recalls, and the longest line each may add (title, a colon, a short excerpt). */
export const MAX_RECALLED_NOTES = 3;
const EXCERPT_CHARS = 160;

export { promotedNoteIdOf, promotedNoteExists };

/** Turns one of the actor's own memories into a pointer to a note they can read: no text is copied into the note, the memory's
 * `source` (its provenance field, no migration) becomes `note:<note id>`. A pointer is exempt from fade, merge and end-date
 * passes, and recall shows the note in its place. Promoting twice to the same note is a no-op success. */
export function promoteMemoryToNote(actor: PersonRow, memoryId: string, noteId: string): Result<{ memoryId: string; noteId: string }> {
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, memoryId)).get();
  // A missing memory and another person's memory answer the same, so the reply never says which ids exist.
  if (!row || row.status !== "active" || row.recordKind !== "memory" || row.scope !== "person" || row.person !== actor.id) {
    return { ok: false, status: 404, error: "That memory was not found. Pick one of your own from the Memory page and try again." };
  }
  if (!canReadNotes(actor) || !safeReadNote(actor, noteId)) return { ok: false, status: 404, error: "That note was not found, or you cannot open it. Pick one of your own notes and try again." };
  // The pointer keeps the original source inside it, so the turn it came from (and with it its companion) still resolves.
  const original = originalSourceOf(row.source);
  const pointer = promotedSource(noteId, original);
  if (row.source !== pointer) {
    invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry the memory this replaces
    db.update(memoryRecords).set({ source: pointer, hlc: nextHlc() }).where(and(eq(memoryRecords.id, memoryId), eq(memoryRecords.status, "active"))).run();
  }
  return { ok: true, value: { memoryId, noteId } };
}

function safeReadNote(actor: PersonRow | { id: string; role: string; companionOf?: string | null }, id: string): NoteResult | null {
  try { return readNote(actor, id); } catch { return null; }
}

/** The first EXCERPT_CHARS of a note's body: front matter is stripped, a heading-only start is skipped, whitespace collapsed. */
function excerptOf(note: NoteResult): string {
  const raw = /^---\r?\n/.test(note.content) ? parseNote(note.content).body : note.content;
  return raw.replace(/\s+/g, " ").trim().slice(0, EXCERPT_CHARS);
}

function noteItem(note: NoteResult): ContextItem {
  // No `about`: the line is labelled "note", not "about the household".
  return { id: `note-${note.id}`, text: `${note.title}: ${excerptOf(note)}`, source: "memory", subjects: [], disclosure: "adult_only", recalledAs: "note" };
}

export interface NoteRecallOptions {
  ageBand: string;
  anonymous: boolean;
  memoryOff: boolean;
  /** The same gates that withhold memories: any of them withholds notes too. */
  withholdSensitive?: boolean;
  surface?: string;
  sceneGate?: boolean;
  voiceMatchDisagreed?: boolean;
  queryVector?: QueryVector;
  /** Notes to show first whatever the query: the targets of promoted memories that recall just matched. */
  include?: string[];
}

/** True when this turn withholds notes: exactly when it withholds memories (an unidentified speaker, a memory-off robot, the
 * withhold-sensitive gate, a robot surface, a failed scene gate, a voice that does not match) and on any band but adult. */
export function notesWithheld(opts: NoteRecallOptions): boolean {
  return opts.anonymous || opts.memoryOff || !isAdultBand(opts.ageBand) || opts.withholdSensitive === true || opts.surface === "robot" || opts.sceneGate === false || opts.voiceMatchDisagreed === true;
}

/** The turn's one recall seam asks for these beside the recalled memories: the top matching notes the person may read, each a
 * `memory` context item labelled `note`. Adults only, withheld whenever memories are, reuses searchNotes (access-checked, one
 * hybrid search) and adds at most MAX_RECALLED_NOTES short lines. A note that cannot be read or searched (deleted file, index
 * error) never fails the turn: it is simply left out. */
export function recallNoteItems(actor: PersonRow | { id: string; role: string; companionOf?: string | null }, query: string, opts: NoteRecallOptions): ContextItem[] {
  if (notesWithheld(opts)) return [];
  try {
    if (!canReadNotes(actor)) return [];
    const found = new Map<string, NoteResult>();
    for (const id of opts.include ?? []) {
      const note = safeReadNote(actor, id);
      if (note) found.set(note.id, note);
    }
    if (query.trim() !== "") {
      const hits = searchNotes(actor, query, { limit: MAX_RECALLED_NOTES, ...(opts.queryVector ? { queryVector: { vector: opts.queryVector.vector, model: opts.queryVector.space } } : {}) });
      for (const hit of hits) if (!found.has(hit.id)) found.set(hit.id, hit);
    }
    return [...found.values()].slice(0, MAX_RECALLED_NOTES).map(noteItem);
  } catch (error) {
    console.warn(`[notes] recall skipped (${error instanceof Error ? error.message : "unknown error"})`);
    return [];
  }
}

/** A pointer memory stands in for its note only when that note was actually shown this turn. Otherwise (a child, teen,
 * withheld or anonymous turn, or a note that is gone) the memory is recalled as itself, by the ordinary memory rules. */
export function dropShownPointers<M extends { record: { source: string } }>(matches: M[], shown: ContextItem[]): M[] {
  const shownIds = new Set(shown.map((item) => item.id));
  return matches.filter((m) => { const target = promotedNoteIdOf(m.record.source); return target === null || !shownIds.has(`note-${target}`); });
}
