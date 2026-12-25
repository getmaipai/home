// HOME-08: a note, a journal entry or a log line by one sentence. Reuse check, nothing parallel: this is not a new store. Each kind is one
// row (a Date and an Entry) in a personal tracker of its own (lib/trackerStore.ts, HOME-11) named Notes, Journal or Log, made the first
// time it is needed. The Trackers page already shows it, exports it as CSV and lets the person undo a row; the chat action note_add
// (lib/assistant/tool.ts) writes through here, so the rules live here once.
//
// Who: adults only (a teen, child or guest gets 403); the tracker is the person's own, so not even an admin reads it. All or nothing: the
// tracker and its row are written together or not at all.
import { db } from "@/db";
import { dayIn } from "@/lib/goalStore";
import { isAdultRole } from "@/lib/audience";
import { addRow, checkNewRow, checkTrackerDraft, createTracker, listTrackers, TRACKER_CELL_MAX, type TrackerColumn } from "@/lib/trackerStore";
import type { Result } from "@/lib/result";

export const NOTE_KINDS = ["note", "journal", "log"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
const TITLES: Record<NoteKind, string> = { note: "Notes", journal: "Journal", log: "Log" };
const COLUMNS = [{ name: "Date", kind: "date" as const }, { name: "Entry", kind: "text" as const }];
const NOT_FOR_YOU = "Notes, journal and logs by sentence are for adults. You can still read what is shared with you.";

type Actor = { id: string; role: string };
export type NoteResult<T> = Result<T, 400 | 403>;
export interface NoteInput { kind?: unknown; text?: unknown; now?: Date }

const fail = (status: 400 | 403, error: string): { ok: false; status: 400 | 403; error: string } => ({ ok: false, status, error });

function checked(actor: Actor, input: NoteInput): NoteResult<{ kind: NoteKind; text: string }> {
  if (!isAdultRole(actor.role)) return fail(403, NOT_FOR_YOU);
  const kind = NOTE_KINDS.find((k) => k === input.kind);
  if (!kind) return fail(400, "Say whether it is a note, a journal entry or a log line.");
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) return fail(400, "There is nothing to write. Say what the note, entry or log line should hold.");
  if (text.length > TRACKER_CELL_MAX) return fail(400, `That is too long. Keep it to ${TRACKER_CELL_MAX} characters, or split it into two.`);
  return { ok: true, value: { kind, text } };
}

/** The person's own tracker for this kind, when it exists already. */
function ownTracker(actor: Actor, kind: NoteKind) {
  return listTrackers(actor).find((t) => t.scope === "person" && t.owner_person_id === actor.id && t.title === TITLES[kind]);
}
/** The columns a note goes into: the ones named Date and Entry, or the first date and first text column when the person renamed them. */
function noteColumns(columns: TrackerColumn[]): { date?: string; entry?: string } {
  return {
    date: (columns.find((c) => c.name === "Date" && c.kind === "date") ?? columns.find((c) => c.kind === "date"))?.id,
    entry: (columns.find((c) => c.name === "Entry" && c.kind === "text") ?? columns.find((c) => c.kind === "text"))?.id,
  };
}
const NO_TEXT_COLUMN = (title: string): string => `Your ${title} list has no text column, so I could not add this. Add one or ask me to start a new list.`;

/** Why this could not be written, in plain words, or null when it can. Checked without writing; the chat card uses it. */
export function checkNoteDraft(actor: Actor, input: NoteInput): string | null {
  const ok = checked(actor, input);
  if (!ok.ok) return ok.error;
  const found = ownTracker(actor, ok.value.kind);
  if (!found) return checkTrackerDraft(actor, { title: TITLES[ok.value.kind], columns: COLUMNS, scope: "person" });
  if (!noteColumns(found.columns).entry) return NO_TEXT_COLUMN(found.title);
  const row = checkNewRow(actor, found.id, {});
  return row.ok ? null : row.error;
}

export function noteCard(kind: NoteKind, text: string): string {
  const where = kind === "note" ? "your Notes" : kind === "journal" ? "your Journal" : "your Log";
  return `Add this ${kind === "log" ? "log line" : kind === "journal" ? "journal entry" : "note"} to ${where}: "${text.trim()}"?`;
}

export function addNote(actor: Actor, input: NoteInput): NoteResult<{ tracker: string; kind: NoteKind; date: string }> {
  const ok = checked(actor, input);
  if (!ok.ok) return ok;
  const problem = checkNoteDraft(actor, input);
  if (problem) return fail(400, problem);
  const date = dayIn(actor.id, input.now ?? new Date());
  // One transaction: a tracker made for this note is undone when its row cannot be written.
  try {
    return db.transaction(() => {
      const found = ownTracker(actor, ok.value.kind);
      const made = found ? null : createTracker(actor, { title: TITLES[ok.value.kind], columns: COLUMNS, scope: "person", source: "chat" });
      if (made && !made.ok) throw new Error(made.error);
      const tracker = found ?? made!.value;
      const cols = noteColumns(tracker.columns);
      if (!cols.entry) throw new Error(NO_TEXT_COLUMN(tracker.title));
      const row = addRow(actor, tracker.id, { ...(cols.date ? { [cols.date]: date } : {}), [cols.entry]: ok.value.text });
      if (!row.ok) throw new Error(row.error);
      return { ok: true as const, value: { tracker: tracker.title, kind: ok.value.kind, date } };
    });
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : "That could not be saved. Nothing was written.");
  }
}
