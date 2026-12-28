// CHAT-19: search inside chats. One person's own chats by title and their messages by body,
// reusing the conversation_turns_fts index and the AND-joined query SHELL-SEARCH-03 built for
// the thread list (matchQueryFor), so there is one tokenizer and one index.
import { and, eq, not } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversations } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import { matchQueryFor } from "@/lib/conversationHistory";
import { workspaceSessionsInTrash } from "@/lib/codeDeletionFollows";
import type { PersonRow } from "@/types";

export const CHAT_SEARCH_MAX_RESULTS = 30;
export const CHAT_SEARCH_MIN_CHARS = 2;
const MARK_OPEN = "\u0001";
const MARK_CLOSE = "\u0002";

export type { SnippetPart, ChatSearchChat, ChatSearchMessage, ChatSearchResult } from "@/lib/conversationSearchTypes";
import type { ChatSearchChat, ChatSearchMessage, ChatSearchResult, SnippetPart } from "@/lib/conversationSearchTypes";
import { fuzzyWordMatch, fuzzyWords } from "@/lib/fuzzyMatch";

/** Lower case with accents removed, so "Café" and "cafe" compare equal. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

function partsOf(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let rest = snippet;
  while (rest.length) {
    const open = rest.indexOf(MARK_OPEN);
    if (open === -1) { parts.push({ text: rest, match: false }); break; }
    if (open > 0) parts.push({ text: rest.slice(0, open), match: false });
    const close = rest.indexOf(MARK_CLOSE, open);
    const end = close === -1 ? rest.length : close;
    parts.push({ text: rest.slice(open + 1, end), match: true });
    rest = close === -1 ? "" : rest.slice(close + 1);
  }
  return parts.filter((part) => part.text.length > 0);
}

interface Row {
  turnId: string;
  conversationId: string;
  createdAt: string;
  title: string | null;
  archived: number;
  codingSessionId: string | null;
  userSnippet: string;
  replySnippet: string;
}

export function searchChats(actor: PersonRow, query: string, options: { limit?: number; offset?: number; conversationId?: string } = {}): ChatSearchResult {
  const limit = Math.min(Math.max(1, Math.floor(options.limit ?? CHAT_SEARCH_MAX_RESULTS)), CHAT_SEARCH_MAX_RESULTS);
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const text = query.trim();

  // Titles: only on the first page, every typed word must be in the title.
  let chats: ChatSearchChat[] = [];
  const only = options.conversationId; // CODE-09: find in session, one of the caller's own chats; no title rows
  if (offset === 0 && !only) {
    const words = fold(text).split(/\s+/).filter(Boolean);
    const exactOwn = db.select().from(conversations)
      .where(and(eq(conversations.personId, actor.id), not(eq(conversations.status, "deleted")), not(eq(conversations.mode, "temporary"))))
      .all()
      .filter((row) => !row.codingSessionId || audienceBand(actor) === "adult"); // CODE-08 C7: a demoted owner finds no workspace chat
    const exactIds = new Set(exactOwn.filter((row) => row.title && words.every((word) => fold(row.title!).includes(word))).map((row) => row.id));
    const own = exactOwn.filter((row) => row.title && (exactIds.has(row.id) || words.every((word) => fuzzyWords(row.title!).some((candidate) => fuzzyWordMatch(word, candidate)))));
    const trashed = workspaceSessionsInTrash(own.map((row) => row.codingSessionId));
    chats = own
      .filter((row) => !row.codingSessionId || !trashed.has(row.codingSessionId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, CHAT_SEARCH_MAX_RESULTS)
      .map((row) => {
        const fuzzyTerms = exactIds.has(row.id) ? [] : words.flatMap((word) => {
          const candidate = fuzzyWords(row.title!).find((value) => fuzzyWordMatch(word, value));
          return candidate && !fold(row.title!).includes(word) ? [`${word} → ${candidate}`] : [];
        });
        return { id: row.id, title: row.title ? `${row.title}${fuzzyTerms.length ? ` [read ${fuzzyTerms.join(", ")}]` : ""}` : null, archived: row.archived, updated_at: row.updatedAt };
      });
  }

  // Bodies: the AND-joined FTS query. Terms the tokenizer drops (one letter, filler words) leave nothing to match.
  const fts = matchQueryFor(text);
  if (!fts) return { chats, messages: [], next_offset: null };
  // A child or teen never sees a turn the safety pass flagged, refused or marked as a crisis, the same
  // rule the thread list's preview follows for their own view.
  const minor = audienceBand(actor) !== "adult";
  const rows = sqlite.query(
    `SELECT ct.id AS turnId, ct.conversation_id AS conversationId, ct.created_at AS createdAt, c.title AS title, c.archived AS archived, c.coding_session_id AS codingSessionId,
            snippet(conversation_turns_fts, 0, char(1), char(2), '…', 14) AS userSnippet,
            snippet(conversation_turns_fts, 1, char(1), char(2), '…', 14) AS replySnippet
       FROM conversation_turns_fts
       JOIN conversation_turns ct ON ct.rowid = conversation_turns_fts.rowid
       JOIN conversations c ON c.id = ct.conversation_id
      WHERE conversation_turns_fts MATCH ?
        AND c.person_id = ? AND ct.person_id = ?
        ${only ? "AND ct.conversation_id = ?" : ""}
        AND c.status <> 'deleted' AND c.mode <> 'temporary'
        AND ct.status = 'done' AND ct.plugin_id IS NOT 'film'
        AND NOT EXISTS (SELECT 1 FROM conversation_turns s WHERE s.conversation_id = ct.conversation_id AND s.supersedes = ct.id)
        ${minor ? "AND ct.safety_flagged = 0 AND ct.safety_action <> 'refuse' AND ct.crisis_signal = 0 AND c.coding_session_id IS NULL" : ""}
      ORDER BY ct.created_at DESC, ct.rowid DESC
      LIMIT ? OFFSET ?`,
  ).all(...[fts, actor.id, actor.id, ...(only ? [only] : []), limit + 1, offset] as [string, ...Array<string | number>]) as Row[];

  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const trashed = workspaceSessionsInTrash(page.map((row) => row.codingSessionId));
  const messages = page
    .filter((row) => !row.codingSessionId || !trashed.has(row.codingSessionId))
    .map((row): ChatSearchMessage => {
      const inUser = row.userSnippet.includes(MARK_OPEN);
      return {
        conversation_id: row.conversationId,
        conversation_title: row.title,
        archived: Boolean(row.archived),
        turn_id: row.turnId,
        message_id: `${row.turnId}-${inUser ? "user" : "reply"}`,
        speaker: inUser ? "user" : "assistant",
        created_at: row.createdAt,
        snippet: partsOf(inUser ? row.userSnippet : row.replySnippet),
      };
    });
  return { chats, messages, next_offset: more ? offset + limit : null };
}
