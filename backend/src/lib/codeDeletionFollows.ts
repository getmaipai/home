// Rule 12 step 10: a chat and the coding workspace it holds are deleted, hidden, restored and purged together (household setting `coding.deletion_follows_conversation`, on by default).
// No schema change: the conversation's `coding_session_id` stays `on delete set null` as the last-resort safety, and these app-level steps make sure it never has to fire.
//   chat deleted        -> the session goes to the 30 day trash through the one existing delete (stop the turn, destroy the sandbox, keep the record), see conversationHistory.tombstoneConversation
//   session in trash    -> its chat is hidden (derived, nothing written), so restoring the session brings the chat back
//   session purged      -> the chat's rows go too (trash provider), sandbox first, then messages, then the record
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { trashCodingSessionNow } from "@/lib/codingTurns";
import { CODING_DELETION_FOLLOWS_KEY } from "@/settings/codingTranscriptKeys";
import type { PersonRow } from "@/types";

export function deletionFollowsConversation(): boolean { return getHouseholdSettingValue(CODING_DELETION_FOLLOWS_KEY) !== false; }

/** Of these workspace ids, the ones whose session is in the trash. Empty while the setting is off. */
export function workspaceSessionsInTrash(ids: Array<string | null | undefined>): Set<string> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (!wanted.length || !deletionFollowsConversation()) return new Set();
  return new Set(db.select({ id: codingSessions.id }).from(codingSessions).where(and(inArray(codingSessions.id, wanted), isNotNull(codingSessions.deletedAt))).all().map((r) => r.id));
}

/** Trash one live session (the owner's) the way DELETE /api/coding/sessions/{id} does. False when it is not the owner's, or already in the trash (so a double delete is a no-op). */
export function trashWorkspaceSessionNow(owner: Pick<PersonRow, "id">, sessionId: string): boolean {
  const row = db.select({ deletedAt: codingSessions.deletedAt }).from(codingSessions).where(and(eq(codingSessions.id, sessionId), eq(codingSessions.personId, owner.id))).get();
  if (!row || row.deletedAt) return row !== undefined; // already in the trash: the chat still lets go of it
  return trashCodingSessionNow(owner, sessionId);
}
