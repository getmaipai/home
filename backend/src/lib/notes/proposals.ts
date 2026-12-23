// HOME-08: the notes review queue. An assistant never rewrites a person's text: notes_propose_edit stores the new text here against the
// hash of the file it read, and only a person's Accept applies it, through the same hash-checked save the editor uses (one commit,
// one undo receipt, one audit row; never a second write path). docs/design/notes-2026-12-22.md, "proposals".
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { noteProposals, people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { actingRole, canReadNotes, type NotesActor } from "./access";
import { listNotes, readNote } from "./store";
import { isVaultReadOnly, READ_ONLY_MESSAGE, type VaultRef } from "./vault";
import { noteBodyOf, saveNoteFromEditor } from "./tools";
import { recordToolAudit } from "@/lib/toolAudit";
import { recordUndo } from "@/lib/toolUndo";

export const PROPOSAL_BODY_MAX = 64 * 1024;
export const PROPOSAL_SUMMARY_MAX = 200;
/** Most pending suggestions one author may have waiting at once, so a runaway turn cannot bury the queue. */
export const PENDING_PER_AUTHOR_MAX = 20;
const LIST_MAX = 50;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const isAdmin = (actor: NotesActor): boolean => ["admin", "owner"].includes(actingRole(actor));
const actorOf = (person: PersonRow): NotesActor => ({ id: person.id, role: person.role });

export const STALE_TEXT = "This note changed after the suggestion was made, so nothing was applied. Open the note to read the new text, then ask for the change again or make it yourself.";
const HOUSEHOLD_ACCEPT_DENIED = "Only an admin can apply a suggestion to a household note. Ask an admin to review it.";
const DECIDED_TEXT = "That suggestion was already decided, so nothing changed. Reload the list to see what is waiting.";

export type ProposalView = {
  id: string; note_id: string | null; note_title: string; scope: "person" | "household"; summary: string; author_name: string;
  status: "pending" | "stale"; created_at: string; current_body: string; proposed_body: string; changed: boolean; can_accept: boolean;
};
export type ProposalResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409 | 500; error: string };

type Row = typeof noteProposals.$inferSelect;
/** Whether this person may see the proposal at all: the owner of a person vault, an admin for the household, and the author of their own. */
function visibleTo(actor: NotesActor, row: Row): boolean {
  if (!canReadNotes(actor)) return false;
  if (row.authorPersonId === actor.id) return true;
  return row.vaultScope === "person" ? row.ownerPersonId === actor.id : isAdmin(actor);
}
function mayDecide(actor: NotesActor, row: Row): boolean { return row.vaultScope === "person" ? row.ownerPersonId === actor.id : isAdmin(actor); }

/** Finds the note a proposal is about by id, key, path or exact title (case ignored). Several notes with one title is not a guess: it refuses. */
function resolveNote(actor: NotesActor, ref: string): { note: NonNullable<ReturnType<typeof readNote>> } | { error: string } {
  const direct = readNote(actor, ref);
  if (direct) return { note: direct };
  const wanted = ref.trim().toLowerCase();
  const matches = wanted ? listNotes(actor).filter((n) => n.title.trim().toLowerCase() === wanted) : [];
  if (matches.length > 1) return { error: `More than one note is titled "${ref.trim()}". Name the one you mean by its id: ${matches.slice(0, 5).map((n) => n.id).join(", ")}.` };
  const found = matches[0] ? readNote(actor, matches[0].id) : null;
  return found ? { note: found } : { error: "Note not found. Check the title with notes_list, then try again." };
}

/** The tool side: stores one pending proposal against the file's current hash. Never writes the note. Returns the text for the model. */
export function proposeNoteEdit(input: { actor: PersonRow; companionOf?: string | null; args: Record<string, unknown>; turnId?: string }): string {
  const who: NotesActor = { ...actorOf(input.actor), ...(input.companionOf ? { companionOf: input.companionOf } : {}) };
  if (!canReadNotes(who)) return "Notes are not available for this person.";
  const newBody = typeof input.args.new_body === "string" ? input.args.new_body : "";
  if (!newBody.trim()) return "Nothing proposed: new_body was empty. Pass the full new text of the note.";
  if (Buffer.byteLength(newBody, "utf8") > PROPOSAL_BODY_MAX) return `Nothing proposed: the new text is longer than ${PROPOSAL_BODY_MAX / 1024} KB. Propose a shorter text or split the change into smaller notes.`;
  const summary = String(input.args.summary ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, PROPOSAL_SUMMARY_MAX);
  if (!summary) return "Nothing proposed: add a one-line summary of what changes and why.";
  const found = resolveNote(who, String(input.args.ref ?? input.args.note ?? ""));
  if ("error" in found) return found.error;
  const note = found.note;
  const owner = who.companionOf || who.id;
  const vault: VaultRef = note.scope === "household" ? { scope: "household" } : { scope: "person", ownerPersonId: owner };
  if (isVaultReadOnly(undefined, vault)) return READ_ONLY_MESSAGE;
  if (noteBodyOf(note.content) === newBody.trim()) return "Nothing proposed: the new text matches the note as it is.";
  if (db.select({ id: noteProposals.id }).from(noteProposals).where(and(eq(noteProposals.authorPersonId, input.actor.id), eq(noteProposals.status, "pending"))).all().length >= PENDING_PER_AUTHOR_MAX) return `Nothing proposed: ${PENDING_PER_AUTHOR_MAX} suggestions are already waiting for review. Accept or reject some in Notes, under Suggestions, then ask again.`;
  const id = randomUUID();
  db.insert(noteProposals).values({
    id, noteId: note.id, vaultScope: note.scope, ownerPersonId: note.scope === "person" ? owner : null, authorPersonId: input.actor.id, actedFor: owner,
    patch: newBody, baseHash: sha256(note.content), status: "pending", createdAt: new Date().toISOString(), proposerTurnId: input.turnId ?? null, summary,
  }).run();
  recordUndo({ personId: input.actor.id, turnId: input.turnId, tool: "notes", action: "propose", inverse: { kind: "note_proposal", proposalId: id } });
  recordToolAudit({ personId: input.actor.id, tool: "notes", action: "propose", decision: "do", band: actingRole(who) });
  return note.scope === "household" && !isAdmin(who)
    ? `Suggested a change to ${note.title} (${id}). Nothing was changed: an admin reviews household suggestions in Notes, under Suggestions.`
    : `Suggested a change to ${note.title} (${id}). Nothing was changed: the note stays as it is until you accept the suggestion in Notes, under Suggestions.`;
}

/** The pending (and stale) suggestions this person may see, newest first, each with the note's current text beside the proposed text. */
export function listProposals(person: PersonRow): ProposalResult<ProposalView[]> {
  const actor = actorOf(person);
  if (!canReadNotes(actor)) return { ok: false, status: 403, error: "Notes are not available for this person." };
  const rows = db.select().from(noteProposals).where(inArray(noteProposals.status, ["pending", "stale"])).orderBy(desc(noteProposals.createdAt)).all().filter((row) => visibleTo(actor, row)).slice(0, LIST_MAX);
  const names = new Map(db.select({ id: people.id, name: people.displayName }).from(people).all().map((p) => [p.id, p.name] as const));
  const views = rows.map((row): ProposalView => {
    const note = row.noteId ? readNote(actor, row.noteId) : null;
    const changed = row.status === "stale" || !note || sha256(note.content) !== row.baseHash;
    return {
      id: row.id, note_id: note ? note.id : null, note_title: note ? note.title : "A note that is gone", scope: row.vaultScope as "person" | "household", summary: row.summary,
      author_name: names.get(row.authorPersonId) ?? "", status: row.status as "pending" | "stale", created_at: row.createdAt,
      current_body: note ? noteBodyOf(note.content) : "", proposed_body: row.patch, changed, can_accept: mayDecide(actor, row) && !changed,
    };
  });
  return { ok: true, value: views };
}

function findVisible(actor: NotesActor, id: string): Row | null {
  const row = db.select().from(noteProposals).where(eq(noteProposals.id, id)).get();
  // Another person's suggestion reads as "not there", never as a permission leak.
  return row && visibleTo(actor, row) ? row : null;
}
const NOT_FOUND = "That suggestion is not there. Reload the list to see what is waiting.";

/** Applies a suggestion through the editor's hash-checked save. A changed note marks it stale and answers 409; nothing is overwritten. */
export function acceptProposal(person: PersonRow, id: string): ProposalResult<{ id: string; hash: string }> {
  const actor = actorOf(person);
  const row = findVisible(actor, id);
  if (!row) return { ok: false, status: 404, error: NOT_FOUND };
  if (!mayDecide(actor, row)) return { ok: false, status: 403, error: HOUSEHOLD_ACCEPT_DENIED };
  if (row.status !== "pending") return { ok: false, status: 409, error: row.status === "stale" ? STALE_TEXT : DECIDED_TEXT };
  const note = row.noteId ? readNote(actor, row.noteId) : null;
  if (!note || sha256(note.content) !== row.baseHash) {
    db.update(noteProposals).set({ status: "stale", decidedAt: new Date().toISOString() }).where(and(eq(noteProposals.id, id), eq(noteProposals.status, "pending"))).run();
    return { ok: false, status: 409, error: STALE_TEXT };
  }
  // Claim it first so two Accept taps apply it once; a failed save puts it back.
  const claimed = db.update(noteProposals).set({ status: "accepted", decidedAt: new Date().toISOString() }).where(and(eq(noteProposals.id, id), eq(noteProposals.status, "pending"))).returning({ id: noteProposals.id }).all();
  if (claimed.length !== 1) return { ok: false, status: 409, error: DECIDED_TEXT };
  const saved = saveNoteFromEditor(person, { ref: note.id, title: note.title, body: row.patch, expectedHash: row.baseHash ?? "" });
  if (!saved.ok) {
    db.update(noteProposals).set(saved.status === 409 || saved.status === 404 ? { status: "stale", decidedAt: new Date().toISOString() } : { status: "pending", decidedAt: null }).where(eq(noteProposals.id, id)).run();
    return { ok: false, status: saved.status, error: saved.status === 409 ? STALE_TEXT : saved.error };
  }
  recordToolAudit({ personId: person.id, tool: "notes", action: "accept_proposal", decision: "do", band: actingRole(actor) });
  return { ok: true, value: { id: saved.id, hash: saved.hash } };
}

/** Drops a suggestion without touching the note. The owner, an admin for household ones, and the author may do it. */
export function rejectProposal(person: PersonRow, id: string): ProposalResult<{ id: string }> {
  const actor = actorOf(person);
  const row = findVisible(actor, id);
  if (!row) return { ok: false, status: 404, error: NOT_FOUND };
  if (!mayDecide(actor, row) && row.authorPersonId !== actor.id) return { ok: false, status: 403, error: HOUSEHOLD_ACCEPT_DENIED };
  const done = db.update(noteProposals).set({ status: "rejected", decidedAt: new Date().toISOString() }).where(and(eq(noteProposals.id, id), inArray(noteProposals.status, ["pending", "stale"]))).returning({ id: noteProposals.id }).all();
  if (done.length !== 1) return { ok: false, status: 409, error: DECIDED_TEXT };
  recordToolAudit({ personId: person.id, tool: "notes", action: "reject_proposal", decision: "do", band: actingRole(actor) });
  return { ok: true, value: { id } };
}
