// MEM-DIGEST T5 ("the assistant knows your recent chats"): a new chat says
// nothing about what the person talked about yesterday, so the assistant
// had nothing to bring up when asked. This is injected context, never a
// tool (RULES.md rule 1), and it rides in the volatile block as an
// `episode` item (rule 4), the same slot the recalled turns use. Titles
// only: no turns, no summaries, nothing but the person's own chat titles,
// so the block stays small and holds no other person's words.
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { conversations } from "@/db/schema";
import { sanitizeForPrompt } from "@/lib/promptSanitize";
import { detectCredential } from "@/lib/memoryContentPolicy";

/** At most this many titles in one block. */
const RECENT_CHATS_MAX_LINES = 6;
/** A title longer than this is cut; the block stays a list, not a paragraph. */
const RECENT_CHAT_TITLE_MAX_CHARS = 60;

/** The person's own recent chat titles, newest first, as one labelled
 * block, or null when there is nothing to show. Reads only this person's
 * open, non-temporary, device-less chats with this companion or with none that have a
 * title, never the chat being answered (its own turns are the window's
 * job). Each title passes `sanitizeForPrompt` (a person-set title is an
 * injection vector, the same rule as a displayName) and is skipped when
 * `detectCredential` finds a credential in it, so a pasted key never
 * reaches the prompt. `now` pins the prompt clock (promptNow()) and
 * bounds the list: a row stamped after it has no date worth printing. */
export function recentChatsBlock(person: { id: string; displayName: string }, opts: { now: Date; excludeConversationId: string; companionId: string | null }): string | null {
  const rows = db
    .select({ title: conversations.title, updatedAt: sql<string>`coalesce((SELECT MAX(t.created_at) FROM conversation_turns AS t WHERE t.conversation_id = conversations.id), conversations.updated_at)` })
    .from(conversations)
    .where(and(
      eq(conversations.personId, person.id),
      // memory-r2 D3: a real chat is closed when the next one starts and carries the person's persona id.
      ne(conversations.status, "deleted"),
      eq(conversations.archived, false),
      eq(conversations.untrusted, false),
      eq(conversations.private, false),
      ne(conversations.mode, "temporary"),
      // PERCEPT-62: a title is that chat's own words, so it stays with the companion the chat was with; a chat with no companion is shared.
      opts.companionId === null ? isNull(conversations.companionId) : or(isNull(conversations.companionId), eq(conversations.companionId, opts.companionId)),
      isNull(conversations.deviceId),
      isNotNull(conversations.title),
      // memory-r4 C1: a title nobody decided yet is only the first question cut short.
      isNotNull(conversations.titleSource),
      ne(conversations.titleSource, "skipped"),
      ne(conversations.titleSource, "provisional"),
      ne(conversations.id, opts.excludeConversationId),
    ))
    .orderBy(desc(conversations.updatedAt))
    .limit(RECENT_CHATS_MAX_LINES)
    .all();
  const lines: string[] = [];
  for (const row of rows) {
    if (!row.title || Date.parse(row.updatedAt) > opts.now.getTime()) continue;
    const title = sanitizeForPrompt(row.title).slice(0, RECENT_CHAT_TITLE_MAX_CHARS).trim();
    if (!title || detectCredential(title).detected) continue;
    lines.push(`(${row.updatedAt.slice(0, 10)}) ${title}`);
  }
  if (lines.length === 0) return null;
  const name = sanitizeForPrompt(person.displayName);
  return [`Recent chats with ${name} (titles only; bring one up only if asked):`, ...lines].join("\n");
}
