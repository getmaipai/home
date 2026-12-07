/** ACCT-TAINT-02: the two taint bits live on the conversation record, not on a
 * run. They are set the first time a read puts untrusted or private content in
 * front of the person and are never cleared, so they survive a summary fold and
 * a restart. Read fresh off the row every call (no module state to lose), which
 * is what makes a restart change nothing. */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations } from "@/db/schema";
import type { RunTaint } from "./taint";

/** The chat's own bits. An unknown id reads clean: a new chat starts clean, and
 * a read-only lookup never creates a row. */
export function getConversationTaint(conversationId: string): RunTaint {
  if (!conversationId) return { untrusted: false, private: false };
  const row = db
    .select({ untrusted: conversations.untrusted, private: conversations.private })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .get();
  return { untrusted: row?.untrusted === true, private: row?.private === true };
}

/** OR the given bits into the chat's own. Writes only a bit that is true and
 * not yet set, never writes false, and touches no other column: a stamp leaves
 * the summary, the title and the rest of the row exactly as they were. */
export function markConversationTaint(conversationId: string, bits: Partial<RunTaint>): void {
  if (!conversationId) return;
  const current = getConversationTaint(conversationId);
  const set: { untrusted?: true; private?: true } = {};
  if (bits.untrusted === true && !current.untrusted) set.untrusted = true;
  if (bits.private === true && !current.private) set.private = true;
  if (set.untrusted === undefined && set.private === undefined) return;
  db.update(conversations).set(set).where(eq(conversations.id, conversationId)).run();
}

/** An episode recalled into a chat brings its own chat's taint with it: the
 * words that arrive were said somewhere the person may have since flagged.
 * Null sources (an episode with no chat of its own) and the receiving chat
 * itself are skipped; whatever the sources hold is ORed in by one mark. */
export function flagFromRecalled(receivingConversationId: string, sourceConversationIds: readonly (string | null)[]): void {
  if (!receivingConversationId) return;
  const combined: RunTaint = { untrusted: false, private: false };
  for (const sourceId of sourceConversationIds) {
    if (!sourceId || sourceId === receivingConversationId) continue;
    const bits = getConversationTaint(sourceId);
    if (bits.untrusted) combined.untrusted = true;
    if (bits.private) combined.private = true;
  }
  markConversationTaint(receivingConversationId, combined);
}
