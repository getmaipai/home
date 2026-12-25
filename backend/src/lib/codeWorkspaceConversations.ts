import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversations } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import { workspaceReadableBy } from "@/lib/conversationHistory";
import { codeAdmission } from "@/lib/apiKeys";
import { newConversationId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import type { PersonRow } from "@/types";

function admittedAdult(actor: PersonRow): boolean {
  return audienceBand(actor) === "adult" && codeAdmission(actor) === "ok";
}

// CODE-08 C6 (ACCT-TAINT-02): a workspace conversation is created untrusted, so it is only ever answered on the Stack.
/** Ensure one owner's live Code session has its ordinary chat identity. Existing attachments are never changed. */
export function ensureWorkspaceConversation(actor: PersonRow, sessionId: string): boolean {
  if (!admittedAdult(actor)) return false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return db.transaction((tx) => {
      const session = tx.select().from(codingSessions).where(and(
        eq(codingSessions.id, sessionId), eq(codingSessions.personId, actor.id), isNull(codingSessions.deletedAt),
      )).get();
      if (!session) return false;
      if (tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.codingSessionId, session.id)).get()) return false;
      tx.insert(conversations).values({
        id: newConversationId(), personId: actor.id, surface: "chat", placement: "chat", mode: "chat",
        codingSessionId: session.id, untrusted: true, title: session.title, pinned: session.pinnedAt !== null,
        archived: session.archivedAt !== null, status: "open", source: "hub", hlc: nextHlc(),
        createdAt: session.createdAt, updatedAt: session.updatedAt,
      }).run();
      bumpTranscriptGeneration(); // a new chat now carries this session: no earlier compare verdict applies (CODE-08 step 6c)
      return true;
      }, { behavior: "immediate" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/SQLITE_BUSY|database is locked/i.test(message) && attempt < 2) {
        // The immediate transaction plus SQLite's busy timeout normally waits;
        // retry briefly for a competing process that still reports BUSY.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
        continue;
      }
    // Session titles and repository details never enter logs. Count and ids are enough to locate a failed row.
    console.error(`[codeWorkspaceConversations] failed session=${sessionId} actor=${actor.id} created=0`);
    return false;
    }
  }
  return false;
}

/**
 * Rule 12 step 11: the conversation that holds an old coding session, for a deep link (`/apps/code/<id>` redirects through this). Owner only: the
 * session must be this person's own and live (a trashed one is gone, as in the list), and the answer is the same null for an unknown id, someone
 * else's session or a person who may not use Code, so ids cannot be probed. A live session of an admitted adult that has no chat yet gets its
 * workspace chat first, so an old link never lands on nothing.
 */
export function workspaceConversationForSession(actor: PersonRow, sessionId: string): string | null {
  // CODE-08 C20: one statement for every refusal. The session is read by id alone and the owner and the adult band are judged by the one helper
  // (workspaceReadableBy), so an unknown id, someone else's session, an admin on a child's session and a demoted owner all do the same work and answer null.
  const own = db.select({ id: codingSessions.id, personId: codingSessions.personId }).from(codingSessions)
    .where(and(eq(codingSessions.id, sessionId), isNull(codingSessions.deletedAt))).get();
  if (!own || !workspaceReadableBy(actor, own.personId)) return null;
  const find = () => db.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, actor.id), ne(conversations.status, "deleted"), ne(conversations.mode, "temporary"))).get()?.id ?? null;
  const found = find();
  if (found) return found;
  if (!ensureWorkspaceConversation(actor, sessionId)) return null;
  return find();
}

/** Rule 12 step 11: a pin, an archive or a rename made on the old Code screen carries over to the session's chat, so the Code filter of the chat list shows the same order and hides what was archived. */
export function mirrorSessionToConversation(sessionId: string, patch: { pinned?: boolean; archived?: boolean; title?: string }): void {
  const set: Partial<typeof conversations.$inferInsert> = {};
  if (patch.pinned !== undefined) set.pinned = patch.pinned;
  if (patch.archived !== undefined) set.archived = patch.archived;
  if (patch.title !== undefined) set.title = patch.title;
  if (Object.keys(set).length === 0) return;
  db.update(conversations).set({ ...set, hlc: nextHlc() }).where(and(eq(conversations.codingSessionId, sessionId), ne(conversations.status, "deleted"))).run();
}

/** CODE-09 slice 4: the other direction. A rename, pin or archive made on the chat list's row reaches the session behind a workspace chat, so the Code screen kept during the bridge shows the same order, name and archive state. A chat with no session is untouched; a title the Code screen would refuse (empty, over 120 characters) leaves the session's name alone. */
export function mirrorConversationToSession(conversationId: string, patch: { pinned?: boolean; archived?: boolean; title?: string | null }): void {
  const chat = db.select({ sessionId: conversations.codingSessionId }).from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!chat?.sessionId) return;
  const row = db.select().from(codingSessions).where(and(eq(codingSessions.id, chat.sessionId), isNull(codingSessions.deletedAt))).get();
  if (!row) return;
  const set: Partial<typeof codingSessions.$inferInsert> = {};
  const at = new Date().toISOString();
  if (patch.pinned !== undefined && patch.pinned !== (row.pinnedAt !== null)) set.pinnedAt = patch.pinned ? at : null;
  if (patch.archived !== undefined && patch.archived !== (row.archivedAt !== null)) set.archivedAt = patch.archived ? at : null;
  const title = typeof patch.title === "string" ? patch.title.trim() : "";
  if (title.length >= 1 && title.length <= 120 && title !== row.title) set.title = title;
  if (Object.keys(set).length === 0) return;
  db.update(codingSessions).set({ ...set, updatedAt: at, hlc: nextHlc() }).where(eq(codingSessions.id, row.id)).run();
}

/** Ensure every eligible live session for this admitted owner, isolating each row's transaction and failure. */
export function ensureWorkspaceConversationsFor(actor: PersonRow): number {
  if (!admittedAdult(actor)) return 0;
  // Most adults have no historical Code sessions. Use the indexed session
  // owner/deletion lookup and avoid entering the per-session transaction path.
  const candidate = db.select({ id: codingSessions.id }).from(codingSessions).where(and(
    eq(codingSessions.personId, actor.id), isNull(codingSessions.deletedAt),
  )).get();
  if (!candidate) return 0;
  const ids = db.select({ id: codingSessions.id }).from(codingSessions).where(and(
    eq(codingSessions.personId, actor.id), isNull(codingSessions.deletedAt),
  )).all().map((row) => row.id);
  afterWorkspaceSessionSelection?.(ids);
  let created = 0;
  for (const id of ids) if (ensureWorkspaceConversation(actor, id)) created++;
  return created;
}

// Test seam for the select/transaction race; production callers leave it unset.
let afterWorkspaceSessionSelection: ((ids: string[]) => void) | undefined;
export function setAfterWorkspaceSessionSelectionForTest(hook?: (ids: string[]) => void): void {
  afterWorkspaceSessionSelection = hook;
}
