// Editing and deleting a person, and the erasure that a delete performs.
//
// Two things here are judgment calls rather than something the platform
// plan spells out, both recorded in docs/dev.md:
//
// 1. **Who may manage whom.** routes/people.ts already decided creation
//    ("only the owner can create another owner or an admin, so an admin
//    account can never unilaterally create a peer"). Editing and
//    deleting follow the same ladder for the same reason: an admin who
//    could delete or demote another admin, or the owner, could take the
//    household over in one request. MANAGEABLE_BY below is that rule.
//
// 2. **A deleted person leaves a tombstone; their content is really
//    gone.** The person row is soft-deleted (the spec's own `deleted_at`
//    field, which GET /api/people already filters on) while everything
//    that person said, remembered, configured or recorded is hard-
//    deleted, following lib/memory.ts's forget() precedent for erasure.
//    Keeping the tombstone is what org standard 3 ("no data debt: every
//    record carries id, provenance and clock stamp from the first boot;
//    pairing later is a transfer, never a translation") needs: a row
//    that simply vanishes is indistinguishable, to a robot syncing later,
//    from a row it has not been told about yet, so the delete would
//    silently undo itself on the next sync. A tombstone transfers.
import { forgetDeviceRuntime } from "@/lib/devices";
import { erasePartsForPerson, messageIdsOfSessions, sessionIdsOfPerson } from "@/lib/codingTurnPartsErase";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { destroySandboxForPurge } from "@/lib/codingTurns";
import { forgetSessionAttachments } from "@/lib/codingAttachmentStore";
import { forgetSessionOutput } from "@/lib/codingOutputStore";
import { codingPersonFolder } from "@/lib/codingShare";
import { resendRobotSettings } from "@/lib/deviceCommands";
import { clearMediaPresence } from "@/lib/handoff";
import { emitScheduleRecheck } from "@/lib/house/connectHooks";
import { revokeAllApiKeys } from "@/lib/apiKeys";
import { eraseComputerAudit } from "@/lib/computerAudit";
import { revokeAllGitConnections } from "@/lib/gitConnections";
import { forgetYouTubeAccount } from "@/lib/youtubeAccount";
import { and, eq, isNull, ne, lt } from "drizzle-orm";
import { existsSync, unlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { dataDir } from "@/lib/paths";
import { deletePersonMailIndexes } from "@/lib/accounts/mailIndex";
import { deleteLocalRulesForPerson } from "@/lib/accounts/mailRulesStore";
import { MAIL_VIPS_KEY } from "@/settings/mailSendKeys";
import {
  people,
  personCredentials,
  conversationTurns,
  settingsValues,
  clonedVoices,
  scheduledJobs,
  deviceTokens,
  devices,
  passkeyCredentials,
  totpSecrets,
  entities,
  relationships,
  grants,
  approvals,
  projects,
} from "@/db/schema";
import { clonedVoicesDir, projectsDir } from "@/lib/paths";
import { nextHlc } from "@/lib/hlc";
import { tombstoneMemoryRecords } from "@/lib/memory";
import { deleteEpisodesForPerson } from "@/lib/episodes";
import { deleteArtifactsForTurns } from "@/lib/artifacts";
import { invalidateScopeCache } from "@/lib/settings";
import { deleteReceivedBackupsForDevice } from "@/lib/receivedBackups";
import { releaseFilesOfDeletedPerson } from "@/lib/storage/personFiles";
import { removeFileBlobs } from "@/lib/attachments";
import { ROLE_LADDER, invalidateSessionCacheForPerson, type Role } from "@/middleware/auth";
import { trigger } from "@/lib/notifications";
import { forgetNewsOfPerson } from "@/lib/news/records";
import { roleRequiresCredential } from "@/lib/personAuthMethods";
import { eraseChatFolderReferences } from "@/lib/chatFolders";
import type { PersonRow } from "@/types";
import type { personToDbValues } from "@/lib/personShape";
import type { Result } from "@/lib/result";
import { invalidatePass } from "@/lib/filter/passCache";

export type PersonOpResult<T> = Result<T, 400 | 403 | 404>;

/** Whose profiles each role may edit or delete. Mirrors routes/people.ts's
 * CREATABLE_BY exactly: if you cannot create that role, you cannot manage
 * someone who holds it. */
export const MANAGEABLE_BY: Record<Role, Role[]> = {
  owner: [...ROLE_LADDER],
  admin: ["adult", "teen", "child", "guest"],
  adult: [],
  teen: [],
  child: [],
  guest: [],
};

function livingPerson(personId: string) {
  return db
    .select()
    .from(people)
    .where(and(eq(people.id, personId), isNull(people.deletedAt)))
    .get();
}

/** How many owners the household still has, not counting `excludingId`.
 * A household with no owner has nobody who can promote anyone, which is
 * unrecoverable through the UI. */
function otherOwnerCount(excludingId: string): number {
  return db
    .select()
    .from(people)
    .where(and(eq(people.role, "owner"), isNull(people.deletedAt), ne(people.id, excludingId)))
    .all().length;
}

// A review (2026-09-06) found this exact check - and the exact same
// error it returns - hand-written three times (checkRoleChange,
// commitPersonUpdate, deletePerson), each with its own copy of the
// wording. One place now: `wouldLeaveOwnerRole` is each caller's own
// "is this operation taking personId OUT of being an owner" condition
// (a role change away from owner, or a delete of an owner), already
// true by the time any of them reach this - the last-owner count is the
// one part actually worth sharing. otherOwnerCount() no longer needs to
// be exported: this is the only caller now, closing the "dead export
// inviting a future caller to roll its own unguarded check" gap the same
// review found.
function lastOwnerGuardError(personId: string, wouldLeaveOwnerRole: boolean): PersonOpResult<never> | null {
  if (!wouldLeaveOwnerRole) return null;
  if (otherOwnerCount(personId) > 0) return null;
  return { ok: false, status: 400, error: "this is the household's only owner. Make someone else an owner first." };
}

/** Everyone may edit their own name, nickname and avatar. Managing
 * somebody else needs the ladder above.
 *
 * localOnly is safety-adjacent, so a self-edit still needs
 * owner/admin, checked separately in
 * routes/people.ts's PATCH handler, not here, since this function has no
 * way to see WHICH fields a given request is touching. */
export function canManage(actor: PersonRow, target: { id: string; role: string }): boolean {
  if (actor.id === target.id) return true;
  return (MANAGEABLE_BY[actor.role as Role] ?? []).includes(target.role as Role);
}

export interface PersonEdit {
  displayName?: string;
  nickname?: string | null;
  // PEOPLE-PROFILE-01: the profile page's own Edit dialog - bio/accent are
  // gated by the same canManage() ladder as the rest of this interface
  // (self, always; someone else, only owner/admin/etc per MANAGEABLE_BY),
  // no extra check of their own.
  bio?: string | null;
  accent?: string | null;
  birthdate?: string | null;
  avatarSeed?: string;
  role?: string;
  localOnly?: boolean;
  enabled?: boolean;
  guestExpiresAt?: string | null;
  controls?: "child" | "teen" | "adult" | null;
}

/** The rules a role change has to satisfy, kept separate from the route
 * so each one can be read (and tested) as its own sentence. */
export function checkRoleChange(
  actor: PersonRow,
  target: { id: string; role: string },
  nextRole: string,
  targetHasSecret: boolean,
): PersonOpResult<Role> {
  if (!ROLE_LADDER.includes(nextRole as Role)) {
    return { ok: false, status: 400, error: `role must be one of ${ROLE_LADDER.join(", ")}` };
  }
  // Nobody changes their own role. An admin promoting themselves to
  // owner is the obvious hole; an owner demoting themselves is the less
  // obvious one, and it can leave a household with no owner at all.
  if (actor.id === target.id) {
    return { ok: false, status: 403, error: "you cannot change your own role" };
  }
  // Only the owner hands out roles, the same rule creation already
  // follows: an admin who could make someone else an admin has created a
  // peer, which is the thing CREATABLE_BY exists to prevent.
  if (actor.role !== "owner") {
    return { ok: false, status: 403, error: `${actor.role} cannot change a person's role` };
  }
  const lastOwnerError = lastOwnerGuardError(target.id, target.role === "owner");
  if (lastOwnerError) return lastOwnerError;
  // routes/people.ts: "a PIN-free owner, admin or adult profile is a
  // one-request takeover / bare-tap adult-tier access for anyone who can
  // reach the API" (issues #35/#47 added adult to that rule, 2026-09-06).
  // Promotion has to honour that too, or the rule is only enforced on the
  // path that happens to create the account. Step 6: "the owner with a
  // passkey or password" - a passkey is an equally strong credential here,
  // so the caller passes requiresCredential(id) (lib/personAuthMethods.ts:
  // PIN/password OR any registered passkey), not the narrower hasSecret()
  // below.
  if (roleRequiresCredential(nextRole) && !targetHasSecret) {
    return {
      ok: false,
      status: 400,
      error: `a ${nextRole} needs a PIN, password, or passkey before they can be given that role`,
    };
  }
  return { ok: true, value: nextRole as Role };
}

// A review of the COR-5 fix above (2026-09-06) found checkRoleChange()'s
// own last-owner guard has the identical race deletePerson() just got
// fixed for, one function away: it runs before routes/people.ts's own
// write, so two concurrent demotions of two different sole-owner-adjacent
// people (or a demote racing a delete) could each see "another owner
// still exists" before either write lands. routes/people.ts's PATCH
// handler does real work between checkRoleChange()'s own early check (a
// nice, immediate 400 for the ordinary non-racing case) and the actual
// write - re-validating a whole Person candidate, none of it needing
// re-verification here - so this re-checks and writes atomically at the
// one point that actually matters, rather than moving the whole handler
// into one transaction. Never throws; a race that loses returns the
// identical error checkRoleChange()'s own early check would have.
export const commitPersonUpdate = sqlite.transaction(
  (
    personId: string,
    dbValues: ReturnType<typeof personToDbValues>,
    // A single pre-computed condition, matching checkRoleChange()'s and
    // deletePerson()'s own call shape - a code review of this fix
    // (2026-09-06) found the two-flag form here let a caller AND them
    // together itself, which invites passing a `wasOwner`/`leavingOwnerRole`
    // pair that don't reflect the same real before/after transition (a
    // stale `wasOwner` read separately from the `nextRole` behind
    // `leavingOwnerRole`, say) and silently defeat the guard.
    wouldLeaveOwnerRole: boolean,
  ): PersonOpResult<true> => {
    const lastOwnerError = lastOwnerGuardError(personId, wouldLeaveOwnerRole);
    if (lastOwnerError) return lastOwnerError;
    db.update(people).set(dbValues).where(eq(people.id, personId)).run();
    invalidatePass(personId); // OVERRIDES-01: a role or controls change rebuilds the person's pass
    resendRobotSettings(personId); // RULES D1: a minor's or guest's robot loses the on-by-default camera and microphone abilities
    emitScheduleRecheck(); // SCHED-02: a role change or deactivation can end a person's right to a device schedule
    return { ok: true, value: true };
  },
);

// A code review (2026-09-06) found this returning true for a row that
// merely EXISTS, not one with a real secretHash - step 6 made secretHash
// nullable (a passkey-only person's row holds only their shared lockout
// counter, lib/credentialLockout.ts), so a passkey-only person read as
// "has a PIN/password" here, which routes/people.ts's role-promotion
// guard trusted as proof of a strong credential.
export function hasSecret(personId: string): boolean {
  const row = db.select({ secretHash: personCredentials.secretHash }).from(personCredentials).where(eq(personCredentials.personId, personId)).get();
  return row?.secretHash != null;
}

export interface ErasureCounts {
  memories: number;
  conversations: number;
  /** MEM-03: the verbatim episode rows (two per turn) deleted with the turns. */
  episodes: number;
  /** FEED-01: labels authored by this person or attached to their turns. */
  feedback: number;
  /** Session A step 3: conversation THREADS (the `conversations` table),
   * distinct from `conversations` above (conversation_turns, the
   * existing field name here since before threads existed - kept as-is
   * rather than renamed, so nothing that reads erased.conversations
   * today silently starts meaning something else). */
  conversationThreads: number;
  /** PROJECTS-01a: the person's projects (chat folders). */
  chatFolders: number;
  settings: number;
  clonedVoices: number;
  scheduledJobs: number;
  sessions: number;
  /** Step 7: this person's own person-scoped entities and relationship
   * statements, and every grant/approval that was for or by them - a
   * code review (2026-09-06) found these four tables entirely untouched
   * by erasure despite this function's own claim to remove "everything
   * the household holds about one person". */
  entities: number;
  relationships: number;
  grants: number;
  approvals: number;
  /** STORE-DELETE-01: files nobody else could see, purged (record and
   * blob). */
  attachments: number;
  /** STORE-DELETE-01: files with a live share, kept and now the
   * household's (lib/storage/personFiles.ts). */
  filesKeptForHousehold: number;
  /** FACE-01: prints tombstoned (embedding scrubbed), not hard-deleted -
   * see erasePersonData()'s own comment on why. */
  biometricPrints: number;
  projects: number;
}

/** Everything the household holds about one person, deleted for real.
 *
 * Every table that references a person is listed here on purpose, and a
 * test walks the schema to prove none is missed: a table added later
 * that keeps person data, and is not handled here, is exactly how a
 * delete quietly stops being a delete. */
export function erasePersonData(personId: string, blobsAfterCommit: string[], projectDirsAfterCommit: string[] = [], sandboxSessionsAfterCommit: string[] = []): ErasureCounts {
  // STORE-DELETE-01, the one files step: files nobody else can see are
  // purged, record and blob; a file with a live share stays and passes
  // to the household (lib/storage/personFiles.ts has the rule). It runs
  // before the turns and conversations below are erased, since a kept
  // file still names the turn it arrived in until this step clears it.
  const files = releaseFilesOfDeletedPerson(personId);
  blobsAfterCommit.push(...files.blobsToRemove);
  // Files first for cloned voices, while the rows still say which files
  // they are; the rows go immediately after. A file that will not delete
  // (locked, permissions) leaves a harmless orphan in a directory that
  // is not backed up, exactly the trade lib/clonedVoices.ts already made
  // and for the same reason: never a person who cannot be removed.
  const voices = db.select().from(clonedVoices).where(eq(clonedVoices.creatorId, personId)).all();
  for (const voice of voices) {
    try {
      const path = join(clonedVoicesDir, voice.fileName);
      if (existsSync(path)) unlinkSync(path);
    } catch {
      // Orphaned file, never a stuck delete. See above.
    }
  }

  // MEDIA-PROGRESS-01: a person's watching and listening history and their media collections are theirs and go with
  // them. A source they owned stays for the household (owner cleared); one only they could see is put in the trash.
  const mediaNow = new Date().toISOString();
  sqlite.query("DELETE FROM price_watches WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM money_budgets WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM money_expenses WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM errands WHERE person_id = ?").run(personId);
  // HOME-08: a person's own trackers (Notes, Journal, Log and any they made) go with them; their rows are deleted first. Household trackers stay.
  // Goals first (and their reviews), so no goal.practice_tracker_id points at a tracker deleted just below. A goal is its person's alone.
  sqlite.query("DELETE FROM goal_reviews WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM goals WHERE person_id = ?").run(personId);
  // A future table that points at a tracker (a tick log) needs ON DELETE cascade on that foreign key, or a delete line here before this one.
  sqlite.query("DELETE FROM tracker_rows WHERE tracker_id IN (SELECT id FROM trackers WHERE owner_person_id = ? AND scope = 'person')").run(personId);
  sqlite.query("DELETE FROM trackers WHERE owner_person_id = ? AND scope = 'person'").run(personId);
  sqlite.query("DELETE FROM inbound_bindings WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM media_progress WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM media_watch_sessions WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM media_watch_days WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM media_collections WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM podcast_show_rates WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM creation_cast WHERE creation_id IN (SELECT id FROM creations WHERE person_id = ?)").run(personId);
  sqlite.query("DELETE FROM creations WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM creation_cast WHERE subject_id IN (SELECT id FROM media_subjects WHERE owner_person_id = ?)").run(personId);
  sqlite.query("DELETE FROM media_subjects WHERE owner_person_id = ?").run(personId);
  // TEMPLATE-02: the templates a person saved go with them, with their stamps.
  sqlite.query("DELETE FROM content_ratings WHERE subject_kind = 'template' AND subject_id IN (SELECT id FROM saved_templates WHERE owner_person_id = ?)").run(personId);
  sqlite.query("DELETE FROM saved_templates WHERE owner_person_id = ?").run(personId);
  const subjectShares = sqlite.query("SELECT id, shared_with FROM media_subjects WHERE EXISTS (SELECT 1 FROM json_each(media_subjects.shared_with) WHERE value = ?)").all(personId) as Array<{ id: string; shared_with: string }>;
  for (const subject of subjectShares) {
    const remaining = (JSON.parse(subject.shared_with) as string[]).filter((id) => id !== personId);
    sqlite.query("UPDATE media_subjects SET shared_with = ?, updated_at = ?, hlc = ? WHERE id = ?").run(JSON.stringify(remaining), mediaNow, nextHlc(), subject.id);
  }
  sqlite.query("UPDATE media_sources SET deleted_at = ?2 WHERE owner_person_id = ?1 AND scope = 'person' AND deleted_at IS NULL").run(personId, mediaNow);
  sqlite.query("UPDATE media_sources SET owner_person_id = NULL WHERE owner_person_id = ?").run(personId);

  // Raw sqlite for the counts: Drizzle's bun-sqlite typing declares
  // .run() as void though it returns {changes} at runtime, the same
  // escape hatch memory.ts's forget() documents.
  //
  // Step 5: memory_embeddings/pending_embeddings carry a real FK to
  // memory_records.id, so their rows for this person's records are
  // cleared first - the same cascade memory.ts's forget() needs for the
  // identical reason. The vector store itself isn't spec-synced content
  // (memory-record.schema.json's own comment), so it's really gone here
  // too, not tombstoned.
  sqlite
    .query(
      "DELETE FROM memory_embeddings WHERE memory_id IN (SELECT id FROM memory_records WHERE scope = 'person' AND person = ?)",
    )
    .run(personId);
  sqlite
    .query(
      "DELETE FROM pending_embeddings WHERE memory_id IN (SELECT id FROM memory_records WHERE scope = 'person' AND person = ?)",
    )
    .run(personId);
  // Step 10 (session-a-intelligence.md): "the person-delete cascade stop
  // hard-deleting memory rows" - tombstoned the same way memory.ts's own
  // forget() now does, one UPDATE per row so each gets a genuinely
  // unique hlc, not memory.ts's forget() reused directly: that function
  // is a household member's OWN request about their OWN memories
  // (assertCanForgetOrExport's access check), while this runs as part of
  // deleting the PERSON, a different authorization path entirely.
  const memoryIds = sqlite
    .query("SELECT id FROM memory_records WHERE scope = 'person' AND person = ?")
    .all(personId) as { id: string }[];
  sqlite.query("DELETE FROM pending_memory_work WHERE memory_id IN (SELECT id FROM memory_records WHERE scope = 'person' AND person = ?)").run(personId);
  const tombstonedAt = new Date().toISOString();
  tombstoneMemoryRecords(memoryIds.map((row) => row.id), tombstonedAt);
  sqlite.query("DELETE FROM memory_forgotten_facts WHERE person_id = ?").run(personId); // MEM-07: the stay-forgotten blocks go with the person
  sqlite.query("DELETE FROM memory_review_items WHERE person_id = ?").run(personId); // MEM-03: held facts go with the person
  const memories = memoryIds.length;
  // FACE-01: biometric prints are tombstoned the same way, for the same
  // reason (docs/dev.md's own design record): the print's metadata (which
  // modality, when consented, by whom) is evidence a real consent
  // happened and stays; the embedding itself is the sensitive payload and
  // is scrubbed. Only consentedByPersonId gets left alone here on
  // purpose, matching relationships.confirmed_by_person_id above - it
  // records who consented, not data belonging to the deleted person, and
  // `people` rows are never hard-deleted so the reference stays valid.
  const printIds = sqlite
    .query("SELECT id FROM biometric_prints WHERE person_id = ? AND deleted_at IS NULL")
    .all(personId) as { id: string }[];
  for (const row of printIds) {
    sqlite
      .query("UPDATE biometric_prints SET embedding_encrypted = NULL, deleted_at = ?, updated_at = ?, hlc = ? WHERE id = ?")
      .run(tombstonedAt, tombstonedAt, nextHlc(), row.id);
  }
  const biometricPrintRows = printIds.length;
  // PM-L2 (rule I22): every guess about what this person likes goes with them, for real.
  sqlite.query("DELETE FROM inferred_likes WHERE person_id = ?").run(personId);
  // Who ticked a household tracker check names the person, so their ticks go with them (ticks on their personal trackers go with the tracker).
  sqlite.query("DELETE FROM tracker_ticks WHERE person_id = ?").run(personId);
  // CARE-CARD-01: the person's emergency card goes with them, for real.
  sqlite.query("DELETE FROM care_cards WHERE entity_id IN (SELECT id FROM entities WHERE account_person_id = ?)").run(personId);
  // Projects and worktrees name a person's own folders and branches; the folders under their coding folder go with the person (projectDirsAfterCommit).
  const hadCodingProjects = sqlite.query("SELECT 1 FROM coding_projects WHERE person_id = ? LIMIT 1").get(personId) !== null;
  sqlite.query("DELETE FROM coding_pull_requests WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM coding_worktrees WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM coding_projects WHERE person_id = ?").run(personId);
  // MEM-03: a person's verbatim episodes carry a real FK to their turns
  // (and their embeddings to the episodes), so they go first, through the
  // same helper forget() uses. Really gone, not tombstoned: the turns
  // they quote are deleted outright right below.
  const episodeCount = (sqlite.query("SELECT count(*) AS n FROM episodes WHERE person_id = ?").get(personId) as { n: number }).n;
  deleteEpisodesForPerson(personId);
  // FEED-01: feedback authored by this person and feedback about their
  // turns both have to go before the turns themselves. The latter matters
  // when another visible household member rated one of this person's turns.
  const feedback = sqlite
    .query("DELETE FROM reply_feedback WHERE person_id = ? OR turn_id IN (SELECT id FROM conversation_turns WHERE person_id = ?)")
    .run(personId, personId).changes;
  // getmaipai/home#214: artifacts made in their chats and jobs tied to
  // their conversations hold foreign keys to the turns and conversations
  // deleted below; left in place, those deletes fail and the whole removal
  // rolls back. Every version of an artifact goes (each names its turn),
  // and a job about a conversation that no longer exists has nothing to
  // report into. The test that walks every foreign key to a turn or a
  // conversation (people.test.ts) keeps this list whole.
  deleteArtifactsForTurns((sqlite.query("SELECT id FROM conversation_turns WHERE person_id = ?").all(personId) as { id: string }[]).map((t) => t.id));
  sqlite.query("DELETE FROM artifacts WHERE conversation_id IN (SELECT id FROM conversations WHERE person_id = ?)").run(personId);
  sqlite.query("DELETE FROM jobs WHERE conversation_id IN (SELECT id FROM conversations WHERE person_id = ?)").run(personId);
  // CODE-08 C43: the part copy of their coding transcript goes by its own keys (turn owner, chat owner, the session id inside the turn id, message ids read
  // now), before the turns, the messages and the sessions are deleted below, so it does not depend on any of them surviving.
  const codingSessionIds = sessionIdsOfPerson(personId);
  erasePartsForPerson(personId, codingSessionIds, messageIdsOfSessions(codingSessionIds));
  // CODE-09: their workspace folders and sandboxes go once the erasure has committed (a rollback must not leave a record whose files are gone).
  if (codingSessionIds.length || hadCodingProjects) { projectDirsAfterCommit.push(codingPersonFolder(personId)); sandboxSessionsAfterCommit.push(...codingSessionIds); }
  const conversationTurnIds = sqlite.query("SELECT id FROM conversation_turns WHERE person_id = ?").all(personId) as { id: string }[];
  const conversations = conversationTurnIds.length;
  bumpTranscriptGeneration();
  sqlite.query("DELETE FROM conversation_turns WHERE person_id = ?").run(personId);
  bumpTranscriptGeneration();
  // The thread record itself (step 3's `conversations` table), not just
  // its turns: left alone, this table's own person_id column would keep
  // holding rows about a deleted person forever (caught by the schema-
  // walking test below).
  bumpTranscriptGeneration();
  const conversationThreads = sqlite.query("DELETE FROM conversations WHERE person_id = ?").run(personId).changes;
  // PROJECTS-01a: their projects (chat folders) go with their chats. After
  // the conversations above, which reference them.
  eraseChatFolderReferences(personId);
  const chatFolderRows = sqlite.query("DELETE FROM chat_folders WHERE person_id = ?").run(personId).changes;
  // Issue 209: each project's folder goes too, but only after the transaction commits (like the file blobs), so a rollback keeps it.
  const ownedProjects = db.select({ id: projects.id }).from(projects).where(eq(projects.person, personId)).all();
  projectDirsAfterCommit.push(...ownedProjects.map((project) => join(projectsDir, project.id)));
  const projectRows = sqlite.query("DELETE FROM projects WHERE person = ?").run(personId).changes;
  // PRODUCTION-01: productions are private creator data and are erased with their owner.
  sqlite.query("DELETE FROM media_productions WHERE owner_person_id = ?").run(personId);
  // LONGFORM-01: the documents of a long-form production are erased with their owner.
  sqlite.query("DELETE FROM production_documents WHERE owner_person_id = ?").run(personId);
  // The film runs (the story idea, the plan, the scene runs of a long-form production) are the same private creator data.
  sqlite.query("DELETE FROM film_runs WHERE person_id = ?").run(personId);
  // Lists belong to an individual only when explicitly person-scoped.
  // Household lists can carry an incidental person value and remain.
  sqlite.query("DELETE FROM lists WHERE scope = 'person' AND person = ?").run(personId);
  sqlite.query("DELETE FROM commands WHERE creator_id = ?").run(personId);
  sqlite.query("DELETE FROM notification_deliveries WHERE recipient_id = ? OR subject_person_id = ?").run(personId, personId);
  sqlite.query("DELETE FROM notification_holds WHERE recipient_id = ?").run(personId);
  sqlite.query("DELETE FROM reply_constraints WHERE person = ?").run(personId);
  sqlite.query("DELETE FROM music_jobs WHERE person_id = ?").run(personId);
  // MUSIC-STUDIO-S2, MUSIC-LISTEN-C5: their saved song styles and the bands they made. Starter styles have no owner and stay.
  sqlite.query("DELETE FROM song_styles WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM made_artists WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM made_albums WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM made_revisions WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM coding_token_usage WHERE person_id = ?").run(personId);
  // CODE-AGENT-01: a Code session's events and messages point at the session, so they go first (foreign keys are on), then the sessions.
  // Rule 12 step 10: nothing of their coding data stays: the queued messages and every key tied to one of their sessions go with the sessions
  // (their workspace chats and those chats' turns were removed with their conversations above).
  sqlite.query("DELETE FROM coding_queued_messages WHERE session_id IN (SELECT id FROM coding_sessions WHERE person_id = ?)").run(personId);
  sqlite.query("DELETE FROM api_keys WHERE session_id IN (SELECT id FROM coding_sessions WHERE person_id = ?)").run(personId);
  sqlite.query("DELETE FROM coding_events WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM coding_commands WHERE person_id = ?").run(personId); // stored command answers hold what the person typed and saw
  bumpTranscriptGeneration();
  sqlite.query("DELETE FROM coding_messages WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM coding_sessions WHERE person_id = ?").run(personId);
  sqlite.query("DELETE FROM computer_access WHERE person_id = ?").run(personId);
  eraseComputerAudit(personId);
  // Person-scope settings hold the spec's full scope string
  // ("person:<id>"), so they are matched by that, not by a person_id
  // column this table does not have.
  const settings = sqlite.query("DELETE FROM settings_values WHERE scope = ?").run(`person:${personId}`).changes;
  // A raw DELETE, not writeValue()/resetValue() - settings.ts's own
  // resolveStoredValue() cache (a latency review, 2026-09-06) is only
  // ever invalidated by those, so it needs telling directly here or a
  // just-erased person's settings could keep serving their last cached
  // value for the rest of this process's life.
  invalidateScopeCache(`person:${personId}`);
  const clonedVoiceRows = sqlite.query("DELETE FROM cloned_voices WHERE creator_id = ?").run(personId).changes;
  // Deleted outright rather than marked cancelled: a job belonging to
  // somebody who no longer exists has nobody to run for, and a cancelled
  // row would keep their id around in a table this function exists to
  // clear out.
  const jobs = sqlite.query("DELETE FROM scheduled_jobs WHERE person_id = ?").run(personId).changes;
  // Device commands are owned through the device that sent them. Clear
  // them before revokeAllCredentialsAndSessions() removes those devices.
  sqlite.query("DELETE FROM device_commands WHERE device_id IN (SELECT id FROM devices WHERE person_id = ?)").run(personId);
  // Issue #37: this used to hand-roll only the sessions/person_credentials
  // half of what a deleted person's access needs erasing, leaving
  // passkeys, paired devices, device tokens and the TOTP secret behind -
  // memorializePerson() already had the real, complete revoke below.
  // Reused here instead of a second copy so a future new credential type
  // only needs adding once.
  const { sessions: sessionRows } = revokeAllCredentialsAndSessions(personId);

  // Step 7: a code review (2026-09-06) found entities/relationships/
  // grants/approvals entirely untouched here despite this function's own
  // claim to erase everything the household holds about one person -
  // this person's own private entities and relationship statements, and
  // every grant and approval that was for them, all survived a delete
  // fully readable by owner/admin.
  //
  // FK-ordering matters: relationships.from_id/to_id reference
  // entities.id with no cascade, so any relationship touching one of
  // this person's own entities has to go BEFORE those entities do, or
  // the entity delete throws a foreign-key violation. Deliberately
  // matched by entity id rather than by this person's own `person`
  // column, since the reciprocal row a stated relationship stores
  // (lib/relationships.ts's inverseRelationship()) shares the same two
  // entity ids either way. A grant's granted_by_person_id/
  // acknowledged_by_person_id and a relationship's confirmed_by_person_id/
  // stated_by_person_id are left alone on purpose: `people` rows are
  // never hard-deleted (only tombstoned via deleted_at), so those
  // references stay perfectly valid - they record who did something,
  // not data belonging to the deleted person.
  const ownEntityIds = (sqlite.query("SELECT id FROM entities WHERE person = ?").all(personId) as Array<{ id: string }>).map((r) => r.id);
  let relationshipRows = 0;
  if (ownEntityIds.length > 0) {
    const placeholders = ownEntityIds.map(() => "?").join(",");
    relationshipRows += sqlite
      .query(`DELETE FROM relationships WHERE from_id IN (${placeholders}) OR to_id IN (${placeholders})`)
      .run(...ownEntityIds, ...ownEntityIds).changes;
  }
  relationshipRows += sqlite.query("DELETE FROM relationships WHERE person = ?").run(personId).changes;
  const entityRows = sqlite.query("DELETE FROM entities WHERE person = ?").run(personId).changes;
  // ASK-01: the questions queued for the person go with them.
  sqlite.query("DELETE FROM open_questions WHERE person = ?").run(personId);
  const grantRows = sqlite.query("DELETE FROM grants WHERE person = ?").run(personId).changes;
  const approvalRows = sqlite.query("DELETE FROM approvals WHERE person_id = ?").run(personId).changes;
  // NEWS-02: what they follow, saved and read in News goes with them (the person-forget rule, news note section 7).
  forgetNewsOfPerson(personId);
  // Session-cache invalidation (resolveSession's 10-second in-memory
  // cache, auth.ts) already happened above inside
  // revokeAllCredentialsAndSessions() - a deleted person's session stops
  // working immediately, not just once the row is gone from the table.

  return {
    memories,
    episodes: episodeCount,
    feedback,
    conversations,
    conversationThreads,
    chatFolders: chatFolderRows,
    settings,
    clonedVoices: clonedVoiceRows,
    scheduledJobs: jobs,
    sessions: sessionRows,
    entities: entityRows,
    relationships: relationshipRows,
    grants: grantRows,
    approvals: approvalRows,
    attachments: files.purged,
    filesKeptForHousehold: files.keptForHousehold,
    biometricPrints: biometricPrintRows,
    projects: projectRows,
  };
}

// COR-5 (code review, 2026-09-06): erasePersonData()'s own SQL
// statements plus the tombstone update below used to run outside any
// transaction, and (the more concrete risk) the otherOwnerCount() check
// below ran BEFORE the writes with nothing stopping two owners from
// deleting each other at the same moment: both checks could see "another
// owner still exists" before either delete actually landed, leaving zero
// owners. sqlite.transaction()'s own callback runs synchronously start
// to finish (bun:sqlite, like better-sqlite3, has no async transaction
// API, and neither the check nor erasePersonData() ever awaits anything)
// - on a single JS thread, that alone is what closes the race: a second,
// "concurrent" call's own synchronous transaction cannot begin until
// this one's callback has already returned, by which point either the
// target owner is already gone (livingPerson() below returns null) or
// the count already reflects the first delete. This covers every SQL
// write erasePersonData() makes (all of them go through this same
// connection); it does NOT extend to the plain-file unlinks inside it
// (a cloned voice's audio file) - those were already best-effort,
// tolerant of a leftover orphan, before this fix (that function's own
// header explains why), and stay exactly that tolerant now, just with
// the SQL side genuinely atomic underneath.
const commitDeletePerson = sqlite.transaction((actor: PersonRow, personId: string, blobsAfterCommit: string[], projectDirsAfterCommit: string[], sandboxSessionsAfterCommit: string[]): PersonOpResult<ErasureCounts> => {
  const target = livingPerson(personId);
  if (!target) return { ok: false, status: 404, error: "no such person" };

  // Deleting yourself would sign you out mid-request and, for the only
  // owner, lock the household out of its own management for good. It is
  // also never what someone means to do from a roster screen.
  if (actor.id === personId) {
    return { ok: false, status: 403, error: "you cannot delete your own profile" };
  }
  if (!canManage(actor, target)) {
    return { ok: false, status: 403, error: `${actor.role} cannot delete a ${target.role} profile` };
  }
  const lastOwnerError = lastOwnerGuardError(personId, target.role === "owner");
  if (lastOwnerError) return lastOwnerError;

  deleteLocalRulesForPerson(personId);
  db.delete(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, MAIL_VIPS_KEY))).run();
  const counts = erasePersonData(personId, blobsAfterCommit, projectDirsAfterCommit, sandboxSessionsAfterCommit);
  // The tombstone. Nickname and birthdate go with the rest of their
  // data; the display name stays, because a tombstone that cannot say
  // who it was is not much of a record for a robot reconciling later.
  const now = new Date().toISOString();
  db.update(people)
    .set({ deletedAt: now, updatedAt: now, nickname: null, birthdate: null, hlc: nextHlc() })
    .where(eq(people.id, personId))
    .run();

  return { ok: true, value: counts };
});

/** STORE-DELETE-01: the purged files' bytes are unlinked only once the
 * transaction above has committed, so a rollback never leaves a record
 * whose bytes are already gone (attachments.ts's purgeFileRecord). */
export function deletePerson(actor: PersonRow, personId: string): PersonOpResult<ErasureCounts> {
  const blobsAfterCommit: string[] = [];
  const projectDirsAfterCommit: string[] = [];
  const sandboxSessionsAfterCommit: string[] = [];
  const result = commitDeletePerson(actor, personId, blobsAfterCommit, projectDirsAfterCommit, sandboxSessionsAfterCommit);
  if (result.ok) {
    deletePersonMailIndexes(dataDir, personId);
    emitScheduleRecheck(); // SCHED-02
    removeFileBlobs(blobsAfterCommit);
    for (const sessionId of sandboxSessionsAfterCommit) { forgetSessionAttachments(sessionId); forgetSessionOutput(sessionId); void destroySandboxForPurge(sessionId); } // attached pictures and files go too; a sandbox failure is logged there
    for (const dir of projectDirsAfterCommit) rmSync(dir, { recursive: true, force: true });
  }
  return result;
}


export interface BatchDeleteOutcome {
  id: string;
  deleted: boolean;
  /** Why this one was left alone, in the same words the single-delete
   * route would have used. */
  reason?: string;
}

/** Deleting several people at once (docs/UI.md > Batch actions: every
 * list of things the household can delete offers a multi-select).
 *
 * Partial success on purpose: selecting five people and having the whole
 * request refused because one of them is the household's only owner
 * helps nobody. Each is attempted under exactly the same rules as a
 * single delete, and the caller is told, per person, what happened. */
export function deletePeople(actor: PersonRow, ids: string[]): BatchDeleteOutcome[] {
  const outcomes: BatchDeleteOutcome[] = [];
  for (const id of ids) {
    const result = deletePerson(actor, id);
    outcomes.push(result.ok ? { id, deleted: true } : { id, deleted: false, reason: result.error });
  }
  return outcomes;
}

// --- Step 7: enabled, guest expiry, memorialise, the band change ---

/** Every sign-in credential and live session for one person, gone at
 * once - the shared shape memorializePerson() and deletePerson()'s own
 * erasePersonData() (issue #37: it used to hand-roll only the sessions/
 * person_credentials half of this) both need. Never touches memories,
 * conversations or settings: unlike deletePerson()'s erasure, this is
 * about ending ACCESS, not history. Returns the session count deletePerson
 * reports in its own ErasureCounts - raw sqlite for that one, the same
 * .run().changes escape hatch this file already uses elsewhere, since
 * Drizzle's bun-sqlite .run() types its result void. */
function revokeAllCredentialsAndSessions(personId: string): { sessions: number } {
  db.delete(personCredentials).where(eq(personCredentials.personId, personId)).run();
  db.delete(passkeyCredentials).where(eq(passkeyCredentials.personId, personId)).run();
  const ownDevices = db.select({ id: devices.id }).from(devices).where(eq(devices.personId, personId)).all();
  for (const device of ownDevices) {
    const deviceMemoryIds = sqlite.query("SELECT id FROM memory_records WHERE device_id = ?").all(device.id) as Array<{ id: string }>;
    tombstoneMemoryRecords(deviceMemoryIds.map((row) => row.id));
    db.delete(deviceTokens).where(eq(deviceTokens.deviceId, device.id)).run();
    clearMediaPresence(device.id);
    forgetDeviceRuntime(device.id); // plan F19
    // Step 8: same foreign-key gap a code review (2026-09-06) found in
    // lib/devices.ts's deleteDevice() - received_backups.device_id has
    // no cascade, so the devices delete below would throw for any
    // device that had ever pushed a backup (POST /api/backups/received).
    deleteReceivedBackupsForDevice(device.id);
  }
  db.delete(devices).where(eq(devices.personId, personId)).run();
  const sessionRows = sqlite.query("DELETE FROM sessions WHERE person_id = ?").run(personId).changes;
  db.delete(totpSecrets).where(eq(totpSecrets.personId, personId)).run();
  revokeAllApiKeys(personId);
  revokeAllGitConnections(personId); // CODE-GIT-01: the stored git tokens go with the person
  void forgetYouTubeAccount(personId); // YT-ACCOUNT-01: wiped here; the revoke is tracked background work
  invalidateSessionCacheForPerson(personId);
  return { sessions: sessionRows };
}

// Issue #49 (follow-up from COR-5's review of deletePerson()):
// revokeAllCredentialsAndSessions()'s seven delete statements plus the
// trailing `people` UPDATE used to run outside any transaction. A crash
// or thrown error between the two (deleteReceivedBackupsForDevice()
// throwing partway through the per-device loop, say) left a person with
// every credential and session gone but memorializedAt still null - an
// inconsistent half-memorialized state, the same class of bug COR-5
// closed for deletePerson(). Same sqlite.transaction() pattern as
// commitPersonUpdate() above: only the write portion is wrapped, after
// memorializePerson()'s own read-only checks have already run.
const commitMemorialize = sqlite.transaction((personId: string, alreadyMemorialized: boolean): void => {
  revokeAllCredentialsAndSessions(personId);
  if (!alreadyMemorialized) {
    db.update(people)
      .set({ memorializedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: nextHlc() })
      .where(eq(people.id, personId))
      .run();
  }
});

/** BACKLOG.md: "memorialise (read-only profile, PIN cleared, sessions
 * revoked, export offered)". Distinct from deletePerson(): a
 * memorialized profile keeps every memory, conversation and
 * relationship exactly as it was - the household can still see and talk
 * about that person - it just can never sign in again. Set once, never
 * cleared (person.schema.json's own field description); calling this
 * again on an already-memorialized person is a harmless no-op, not an
 * error, since the end state is identical either way. */
export function memorializePerson(actor: PersonRow, personId: string): PersonOpResult<{ id: string }> {
  const target = livingPerson(personId);
  if (!target) return { ok: false, status: 404, error: "no such person" };
  if (actor.id === personId) {
    return { ok: false, status: 403, error: "you cannot memorialize your own profile" };
  }
  if (!canManage(actor, target)) {
    return { ok: false, status: 403, error: `${actor.role} cannot memorialize a ${target.role} profile` };
  }

  commitMemorialize(personId, target.memorializedAt != null);
  return { ok: true, value: { id: personId } };
}

/** A guest profile past its own guest_expires_at stops signing in on its
 * own (person.schema.json's own field description) - the same effect
 * `enabled: false` has, applied automatically rather than requiring a
 * household member to remember to remove it. Idempotent (only ever sets
 * enabled, never re-flips it back), so a scheduled job can call this
 * every day without re-notifying or re-writing an already-expired guest.
 * Returns the ids actually disabled, for the caller's own log line. */
export function disableExpiredGuests(): string[] {
  const now = new Date().toISOString();
  const expired = db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.role, "guest"), eq(people.enabled, true), isNull(people.deletedAt), lt(people.guestExpiresAt, now)))
    .all();
  for (const row of expired) {
    db.update(people).set({ enabled: false, updatedAt: now, hlc: nextHlc() }).where(eq(people.id, row.id)).run();
    invalidateSessionCacheForPerson(row.id);
  }
  return expired.map((r) => r.id);
}

/** Compatibility entry point for existing scheduled jobs. Roles are assigned
 * explicitly and never change with a date, including a saved birthdate. */
export async function applyAgeBandChanges(_today: Date = new Date()): Promise<string[]> {
  return [];
}
