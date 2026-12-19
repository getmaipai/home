// FEEL-5: the companion's own recent greetings to one person, handed to the model as data so it need not open the same way again.
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { conversations, conversationTurns } from "@/db/schema";
import { sanitizeForPrompt } from "@/lib/promptSanitize";

const RECENT = 8;
const MAX_CHARS = 80;

/** The line for this greeting turn, or null when this companion has not greeted this person yet. */
export function recentGreetingsNote(personId: string, companionId: string | null, turnId: string): string | null {
  const rows = db
    .select({ reply: conversationTurns.replyText })
    .from(conversationTurns)
    .innerJoin(conversations, eq(conversations.id, conversationTurns.conversationId))
    .where(and(
      eq(conversationTurns.personId, personId),
      ne(conversationTurns.id, turnId),
      ne(conversationTurns.replyText, ""),
      companionId === null ? sql`${conversations.companionId} is null` : eq(conversations.companionId, companionId),
      sql`json_extract(${conversationTurns.signal}, '$.primary_act') = 'greeting'`,
    ))
    .orderBy(desc(conversationTurns.createdAt))
    .limit(RECENT)
    .all();
  if (rows.length === 0) return null;
  // Each distinct greeting once: a list that repeats "Hey!" is copied, not avoided.
  const said = [...new Set(rows.map((r) => sanitizeForPrompt(r.reply).slice(0, MAX_CHARS)))];
  return `Greetings you gave this person recently, newest first: ${said.map((line) => `"${line}"`).join("; ")}.`;
}
