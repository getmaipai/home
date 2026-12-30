// CODE-UX-01: a deleted Code session lives in the household Trash like every other deleted record (docs/design/code-app-refresh-2026-11-21.md section 3).
// Delete itself is lib/codingTurns.ts `deleteCodingSession` (it stops the turn and the sandbox, then `markSessionDeleted` keeps the record for TRASH_DAYS).
// This provider lists, restores and purges. Only the owner sees a session here; an admin sees no one else's.
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { rmSync } from "node:fs";
import path from "node:path";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { codingCommands, codingEvents, codingMessages, codingQueuedMessages, codingSessions, conversations } from "@/db/schema";
import { erasePartsForSessions, messageIdsOfSessions } from "@/lib/codingTurnPartsErase";
import { destroySandboxForPurge } from "@/lib/codingTurns";
import { forgetSessionAttachments } from "@/lib/codingAttachmentStore";
import { forgetSessionOutput } from "@/lib/codingOutputStore";
import { tombstoneConversation } from "@/lib/conversationHistory";
import { deletionFollowsConversation } from "@/lib/codeDeletionFollows";
import { codingWorkspace } from "@/lib/codingShare";
import { nextHlc } from "@/lib/hlc";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";
import { registerTrashProvider, type TrashRow } from "./registry";

type Row = typeof codingSessions.$inferSelect;
const rowsOf = (person: Pick<PersonRow, "id">): Row[] => db.select().from(codingSessions).where(and(eq(codingSessions.personId, person.id), isNotNull(codingSessions.deletedAt))).all();
const envelope = (row: Row): TrashRow => ({ kind: "coding_session", id: row.id, title: row.title, deleted_at: row.deletedAt!, trash_until: row.trashUntil,
  can_restore: row.trashUntil !== null && row.trashUntil > new Date().toISOString(), can_purge: true });

/** Bring a deleted session back as an idle session; its sandbox and keys were ended at delete, and the next message starts a new sandbox from the saved workspace. */
export function restoreCodingSession(person: Pick<PersonRow, "id">, id: string): boolean {
  const row = rowsOf(person).find((r) => r.id === id);
  if (!row || !envelope(row).can_restore) return false;
  const at = new Date().toISOString();
  bumpTranscriptGeneration(); // the sweep skipped this session while it was in the trash; its idle guard must not read "unchanged" now it is back
  db.update(codingSessions).set({ deletedAt: null, trashUntil: null, state: "idle", updatedAt: at, hlc: nextHlc() }).where(eq(codingSessions.id, id)).run();
  appendLogLine(`coding session_restored session=${id} person=${person.id}`);
  return true;
}

/** Removes `<root>/<person>/<session>` (the workspace and what sits beside it). Ids that could point outside the root are never followed. */
function removeWorkspaceFolder(personId: string | undefined, sessionId: string): void {
  const safe = (part: string) => part.length > 0 && !/[\\/]/.test(part) && part !== "." && part !== "..";
  if (!personId || !safe(personId) || !safe(sessionId)) return;
  try { rmSync(path.dirname(codingWorkspace(personId, sessionId)), { recursive: true, force: true }); } catch (error) { appendLogLine(`coding session_purge_folder_failed session=${sessionId} error=${error instanceof Error ? error.message : "unknown"}`); }
}

/** Rule 12 step 10 purge order: the sandbox, then the chat that held the workspace, then messages, then the record. */
function purge(id: string): void {
  const owner = db.select({ personId: codingSessions.personId }).from(codingSessions).where(eq(codingSessions.id, id)).get()?.personId;
  forgetSessionOutput(id); // kept command output goes with the session
  forgetSessionAttachments(id); // what the person attached (waiting, held by Pause, kept for Retry) goes with the session
  void destroySandboxForPurge(id); // a sandbox that will not end is logged there
  if (deletionFollowsConversation()) {
    for (const chat of db.select({ id: conversations.id, status: conversations.status }).from(conversations).where(eq(conversations.codingSessionId, id)).all()) {
      if (chat.status !== "deleted") tombstoneConversation(chat.id);
    }
  }
  bumpTranscriptGeneration();
  db.transaction(() => {
    // CODE-08 C43: the copy goes by its own keys (the session's turn ids, its chats' turns, the message ids read just now), in this transaction and
    // not through a subquery on coding_messages, so a copy whose source row is already gone is removed too.
    erasePartsForSessions([id], messageIdsOfSessions([id]));
    db.delete(codingMessages).where(eq(codingMessages.sessionId, id)).run();
    db.delete(codingQueuedMessages).where(eq(codingQueuedMessages.sessionId, id)).run();
    db.delete(codingEvents).where(eq(codingEvents.sessionId, id)).run();
    db.delete(codingSessions).where(eq(codingSessions.id, id)).run();
    // A stored command answer may repeat this session's content; rows are not tied to a session, so the owner's all go (they only stop a resend).
    if (owner) db.delete(codingCommands).where(eq(codingCommands.personId, owner)).run();
  });
  removeWorkspaceFolder(owner, id); // CODE-09: the files go with the record, so the person's storage cap is free again
  appendLogLine(`coding session_purged session=${id}`);
}

registerTrashProvider({
  kind: "coding_session", label: "Coding sessions",
  list: (person) => rowsOf(person).map(envelope),
  restore: (person, id) => restoreCodingSession(person, id),
  purge(person, id) {
    if (!rowsOf(person).some((r) => r.id === id)) return false;
    purge(id);
    return true;
  },
  purgeExpired(now) {
    for (const row of db.select({ id: codingSessions.id }).from(codingSessions).where(and(isNotNull(codingSessions.deletedAt), lte(codingSessions.trashUntil, now.toISOString()))).all()) purge(row.id);
  },
});
