// CODE-08: reads of the durable change journal (table coding_change_journal, written by triggers in the message's own transaction).
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/db";
import { codingChangeJournal } from "@/db/schema";

/** The newest journal cursor. Read it BEFORE reading messages, so a change landing between the two is sent again rather than missed. */
export function codingJournalRev(): number {
  return db.select({ rev: sql<number>`COALESCE(MAX(${codingChangeJournal.rev}), 0)` }).from(codingChangeJournal).get()?.rev ?? 0;
}

/** The ids of this session's messages changed after `rev`. */
export function codingMessageIdsChangedSince(sessionId: string, rev: number): string[] {
  return db.select({ id: codingChangeJournal.messageId }).from(codingChangeJournal).where(and(eq(codingChangeJournal.sessionId, sessionId), gt(codingChangeJournal.rev, rev))).all().map((r) => r.id);
}
