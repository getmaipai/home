// The "still true?" queue for the curiosity loop: rows of the existing `open_questions` table (kind clarify_fact), so there is no second
// queue and no schema change. cl-curiosity reads the pending rows whose source is `learning:still_true` and applies its own gates
// (alone, once a day, never a sensitive kind). Consolidation only writes and closes them.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { openQuestions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";

export const STILL_TRUE_SOURCE = "learning:still_true";

/** The question, asked verbatim, in the household's words. The claim text is what the fact already says. */
export const stillTrueText = (claim: string): string => `Is this still true? ${claim.trim()}`;

/** Queue one question for a fact unless one is already waiting. Returns true when a row was written. */
export function queueStillTrue(personId: string, factId: string, claim: string, now: string): boolean {
  const open = db.select().from(openQuestions).where(and(eq(openQuestions.subjectId, factId), eq(openQuestions.source, STILL_TRUE_SOURCE), inArray(openQuestions.status, ["pending", "asked"]))).get();
  if (open) return false;
  db.insert(openQuestions).values({ id: `oq-${randomSuffix(12)}`, person: personId, conversationId: null, kind: "clarify_fact", text: stillTrueText(claim), subjectId: factId, status: "pending", source: STILL_TRUE_SOURCE, createdAt: now, hlc: nextHlc() }).run();
  return true;
}

/** The fact expired or was forgotten: its open question goes with it. */
export function closeStillTrue(factId: string, now: string): number {
  const rows = db.select().from(openQuestions).where(and(eq(openQuestions.subjectId, factId), eq(openQuestions.source, STILL_TRUE_SOURCE), inArray(openQuestions.status, ["pending", "asked"]))).all();
  for (const r of rows) db.update(openQuestions).set({ status: "expired", resolvedAt: now, hlc: nextHlc() }).where(eq(openQuestions.id, r.id)).run();
  return rows.length;
}
