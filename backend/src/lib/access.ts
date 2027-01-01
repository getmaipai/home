import { libraryProvenance, libraryProvenanceSql } from "@/lib/libraryProvenance";
// Shared role/person-access predicates. Extracted from lib/memory.ts
// (2026-09-04) the moment a second consumer (lib/settings.ts) needed the
// identical "can this actor touch this person's own scoped data" rule,
// per CLAUDE.md principle 4 ("one definition, one place... a second copy
// of anything is wrong even when it is faster") and the lesson from a
// code review that same day (memory.ts's own isOwnerOrAdmin() duplicated
// an equivalent inline check elsewhere).
import { isWebFileProvenance } from "@/lib/libraryProvenance";
import { speakerAgeBand } from "./ageBand";
import { eq, isNull } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { isOwnerOrAdminRole, canHaveTemporaryChatRole } from "@/wire";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";

// The role-string check itself now lives in @/wire (alias-free) so a
// frontend client can share it too (a code review, 2026-09-04, found a
// third hand-copy of this exact expression); this wrapper is what every
// existing PersonRow-based call site here keeps using.
export function isOwnerOrAdmin(actor: Pick<PersonRow, "role">): boolean {
  return isOwnerOrAdminRole(actor.role);
}

/** AUDIT-DUP-ROUTES-01: a child cannot make a companion (an owner or admin account always may, whatever its age band). */
export const COMPANION_BAND_LINE = NOT_AVAILABLE_HERE;
export function canMakeCompanion(actor: PersonRow): boolean {
  return !(speakerAgeBand(actor, new Date()) === "child" && !isOwnerOrAdmin(actor));
}

// TEMP-CHAT-01: the PersonRow-taking wrapper isOwnerOrAdmin() already is
// for isOwnerOrAdminRole() - conversationHistory.ts's createConversation()
// and resolveOrCreateConversation() both gate on this, one definition
// shared between the old create-first entry point and the new
// zero-footprint one instead of two copies of "owner, admin, or adult".
export function canHaveTemporaryChat(actor: PersonRow): boolean {
  return canHaveTemporaryChatRole(actor.role);
}

// AUDIO-PARITY-01 V4 (owner-approved 2026-11-05): every member, adult, teen and child, may make, list and use a voice made from a clip.
// A guest may not (no clip voice is made or used in a guest session); the content floors on what the voice says apply in every band.
export function mayUseClipVoices(actor: PersonRow): boolean {
  return actor.role !== "guest";
}

/** Guests cannot ask Home to locate things. */
export function mayAskWhereThings(actor: PersonRow): boolean {
  return actor.role !== "guest";
}

// Batch form, for a caller filtering many records against many different
// target people in one pass (memory.ts's list()/recall(), one query
// instead of one per record).
export function rolesById(): Map<string, string> {
  const rows = db.select({ id: people.id, role: people.role }).from(people).all();
  return new Map(rows.map((r) => [r.id, r.role]));
}

// Single-target form, for a caller that only ever needs one person's
// role (settings' person-scope authorization). A review (2026-09-04)
// found the extraction into this module had settings call rolesById()
// (a full table scan) to resolve exactly one row; this is the targeted
// query that case actually needs.
export function getPersonRole(personId: string): string | undefined {
  return db.select({ role: people.role }).from(people).where(eq(people.id, personId)).get()?.role;
}

// Whether `actor` may access (read, write, export, or forget) `personId`'s
// own person-scoped data: themself, or owner/admin ONLY when the target
// is a child (parity with 4.14's conversation-visibility rule: a parent
// sees a child's, nothing of an adult's; teen support needs a summary
// mechanism that doesn't exist yet, so teens are treated like adults
// here, a deliberately conservative judgment call recorded in
// docs/dev.md). Used identically by memory (list/recall/forget/export)
// and settings (person-scope values) so the two can't drift apart the
// way memory's read and forget/export rules once did.
//
// `roleOf`, when supplied, is a pre-built batch map (memory's per-record
// filtering loop); omitted, this looks the one role up directly
// (settings' single-target case) rather than forcing every caller to pay
// for a full table scan.
export function canAccessPerson(actor: PersonRow, personId: string, roleOf?: Map<string, string>): boolean {
  if (actor.id === personId) return true;
  if (!isOwnerOrAdmin(actor)) return false;
  const role = roleOf ? roleOf.get(personId) : getPersonRole(personId);
  return role === "child";
}

/** Who may write or change a person-scoped memory: the person themself, or an
 * owner or admin for anyone except a teen (a teen's memories are private to
 * them, as on the read side). Owner and admin writes for other adults stay
 * allowed: the legacy import and the household tools rely on them. */
export function canWritePersonMemory(actor: PersonRow, personId: string, roleOf?: Map<string, string>): boolean {
  if (actor.id === personId) return true;
  if (!isOwnerOrAdmin(actor)) return false;
  const targetRole = roleOf?.get(personId) ?? getPersonRole(personId);
  return targetRole !== "teen";
}

// Every active (non-deleted) person in the household - the retired turn engine's
// household block (session-a-intelligence.md step 1, platform plan 4.5's
// "who lives here" volatile-zone content) needs the whole roster, not one
// row. Sorted by createdAt then id so the prompt's household list is
// deterministic turn to turn, never dependent on SQLite's own row order.
export function listActivePeople(): PersonRow[] {
  return db.select().from(people).where(isNull(people.deletedAt)).orderBy(people.createdAt, people.id).all();
}

// STORE-SHARE-01: the file-visibility predicate, mirroring canRead()'s
// own role in memory.ts (RULES-AND-LEARNED-COMPONENTS.md: household
// privacy and disclosure stay in one place, never reimplemented per
// caller) but living here instead, because a file's readers span more
// than one module (lib/attachments.ts's own read boundary, lib/
// shares.ts's CRUD, the files routes) the way lib/settings.ts and
// memory.ts both needed canAccessPerson() above. A file is visible to
// its owner always, and to anyone a live share.schema.json pointer
// names - by person id, or by the literal "household" (every active
// person in it, since a household has no membership list of its own
// beyond "every active person" today). Fetched media is the exception: only
// its owner or an admin reads through Files, even if old shares still exist.
// Other listeners go through the media item's band and source gate.
export function canAccessFile(actor: PersonRow, ownerPersonId: string, fileId: string): boolean {
  const shared = `EXISTS(SELECT 1 FROM shares s WHERE s.file_id = a.id AND (s."to" = ? OR s."to" = 'household'))`;
  const row = sqlite.query<{ owner_person_id: string; provenance: string }, string[]>(
    `SELECT a.owner_person_id, a.provenance FROM attachments a
     WHERE a.id = ? AND a.owner_person_id = ? AND ${fileAccessSql(actor, "a", shared)}`,
  ).get(fileId, ownerPersonId, actor.id, actor.id);
  return Boolean(row && canReadFileAudience(actor, { id: fileId, ownerPersonId: row.owner_person_id, provenance: row.provenance }));
}

// STORE-SHARE-01 (household-storage-2026-09-23.md, "Sharing, and its
// bounds"): "the disclosure filter in the turn pipeline treats a shared
// file as context with the owner's disclosure" - keyed on whoever owns
// the file, never on whichever person's turn is currently reading it
// (the same file, shared with both a child and an adult, must read the
// same way for both). Files carry no disclosure field of their own
// (unlike a memory record, which gets one from childDisclosure.ts's own
// vocabulary-cue heuristic over its text) and a file's bytes aren't
// text to run that heuristic over, so this is a coarser, conservative
// stand-in: a minor's own file defaults open (their own photo is
// ordinary content for another child to see), anyone else's defaults
// closed, matching childDisclosure.ts's own "adult_only unless clearly
// fine" default. Not yet called from turnMachine/nodes/context.ts -
// that node has no file/document context source at all today (checked
// directly: only utterance/window/memory/profile/clock/roster), so
// wiring this in has no real caller yet; it is exported and tested now
// so the day a file enters context, this is the one function to call,
// not a second disclosure rule invented at that call site.
export function fileDisclosure(ownerPersonId: string): "child_ok" | "adult_only" {
  const role = getPersonRole(ownerPersonId);
  return role === "child" || role === "teen" ? "child_ok" : "adult_only";
}

/** Recorded class only: missing, malformed and unknown values remain unclassified.
 * The spec has no audience field yet, so generators put it in their provenance JSON. */
export function fileAudience(provenance: string): "all-ages" | "adult-only" | null {
  const meta = libraryProvenance(provenance);
  if (!["picture-gen", "video-gen", "video-edit", "video-poster", "image-edit"].includes(meta.writer ?? "")) return null;
  return meta.audience === "all-ages" || meta.audience === "adult-only" ? meta.audience : null;
}

/** YT-GATE-01: the video feature's own judgement of a saved copy, registered by lib/media/webVideos.ts so the auth core imports no
 * feature code (tests/coreBoundary.test.ts). With nothing registered, a saved web video's file is refused. */
type WebFileGate = (actor: PersonRow, fileId: string | null) => boolean;
let webFileGate: WebFileGate = () => false;
export function registerWebFileGate(gate: WebFileGate): void {
  webFileGate = gate;
}

/** Audience ceiling shared by Library, content, shares and derived conversation reads.
 * Ownership always wins; every other minor reader needs an explicit all-ages class. */
export function canReadFileAudience(actor: PersonRow, file: { id?: string; ownerPersonId: string; provenance: string }): boolean {
  // YT-GATE-01: a saved web video's file answers only when the video gate would, its owner included.
  if (isWebFileProvenance(file.provenance) && !webFileGate(actor, file.id ?? null)) return false;
  return actor.id === file.ownerPersonId || speakerAgeBand(actor, new Date()) === "adult" || fileAudience(file.provenance) === "all-ages";
}

/** Batch SQL form of the same read boundary. Aliases are internal constants;
 * actor ids remain bound parameters. Used before Library LIMIT and aggregation. */
function fileAccessSql(actor: PersonRow, file: string, shared: string): string {
  const meta = libraryProvenanceSql(`${file}.provenance`);
  const audience = `(json_extract(${meta},'$.writer') IN ('picture-gen','video-gen','video-edit','video-poster','image-edit') AND (SELECT value FROM json_each(${meta}) WHERE key = 'audience' ORDER BY id DESC LIMIT 1) = 'all-ages')`;
  const gate = speakerAgeBand(actor, new Date()) === "adult" ? "1=1" : audience;
  const granted = `CASE WHEN ${file}.origin = 'fetched' THEN ${isOwnerOrAdmin(actor) ? "1" : "0"} ELSE (${shared}) END`;
  // LIBRARY-REVAMP-10: a file in Trash (or kept only as a chat copy) is out of the Library for everyone, its owner included;
  // shares stay on the record but give no access until Restore, as unshare takes effect at once.
  return `(${file}.deleted_at IS NULL AND (${file}.owner_person_id = ? OR ((${granted}) = 1 AND (${gate}))))`;
}

export function fileVisibilitySql(actor: PersonRow, file: string, shared: string): string {
  return `${fileAccessSql(actor, file, shared)} AND (${file}.owner_person_id = ? OR ${shared} = 1)`;
}
