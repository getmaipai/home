// P3-FO-16-SEARCH: find words inside the person's own coding sessions. The chat search already reaches every turn copied into conversation_turns
// (conversation_turns_fts); this adds the turns the copy has not reached yet (the copy job runs in batches, and is off while coding.transcript_shadow is off), read
// straight from coding_messages with the same grouping the copy uses (mapTranscriptToTurns), so prose and tool lines such as commands and file names match alike.
// Owner only, adult band and a Code admission (the gate of requireCodingAccess), live sessions only. Bounded: at most CODING_SEARCH_SCAN_ROWS newest message rows are
// read and at most CODING_SEARCH_MAX_RESULTS turns come back. No index table, no write.
import { sqlite } from "@/db";
import { isRewound, rewoundRangesForSession, type RewoundRange } from "@/lib/codingTranscript";
import { codingTranscriptReader, sessionRunsLocally } from "@/lib/codingTranscriptAccess";
import { mapTranscriptToTurns } from "@/lib/codingTranscriptTurns";
import type { CodingMessageWire, CodingPart } from "@/lib/codingTranscript";
import type { ChatSearchMessage, SnippetPart } from "@/lib/conversationSearchTypes";
import type { PersonRow } from "@/types";

export const CODING_SEARCH_SCAN_ROWS = 4000;
export const CODING_SEARCH_MAX_RESULTS = 10;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 90;

const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function snippetOf(text: string, words: string[]): SnippetPart[] {
  const lower = text.toLowerCase();
  const at = words.map((word) => lower.indexOf(word)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(text.length, at + SNIPPET_AFTER);
  const window = `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
  const marks = new RegExp(`(${words.map(escapeRe).join("|")})`, "gi");
  return window.split(marks).filter((part) => part.length > 0).map((part) => ({ text: part, match: words.includes(part.toLowerCase()) }));
}

interface Row { sid: string; seq: number; role: "user" | "agent" | "system"; parts: string; createdAt: string; cid: string; title: string | null; archived: number }

/** The person's own coding turns that the copy does not hold yet and that contain every typed word, newest first. */
export function searchCodingTurns(actor: PersonRow, query: string, options: { conversationId?: string; scanCap?: number; maxResults?: number } = {}): ChatSearchMessage[] {
  const reader = codingTranscriptReader(actor);
  if (reader === null) return [];
  const words = fold(query).split(/\s+/).filter((word) => word.length >= 2);
  if (words.length === 0) return [];
  const cap = Math.max(1, Math.floor(options.scanCap ?? CODING_SEARCH_SCAN_ROWS));
  const limit = Math.min(CODING_SEARCH_MAX_RESULTS, Math.floor(options.maxResults ?? CODING_SEARCH_MAX_RESULTS));
  if (limit <= 0) return [];
  const only = options.conversationId;
  const rows = sqlite.query(
    `SELECT m.session_id AS sid, m.seq AS seq, m.role AS role, m.parts AS parts, m.created_at AS createdAt, c.id AS cid, c.title AS title, c.archived AS archived
       FROM coding_messages m
       JOIN coding_sessions s ON s.id = m.session_id AND s.person_id = ? AND s.deleted_at IS NULL
       JOIN conversations c ON c.coding_session_id = s.id AND c.person_id = ? AND c.status <> 'deleted' AND c.mode <> 'temporary'
      WHERE m.person_id = ? AND m.role <> 'system'
        ${only ? "AND c.id = ?" : ""}
      ORDER BY m.created_at DESC, m.seq DESC
      LIMIT ?`,
  ).all(...[actor.id, actor.id, actor.id, ...(only ? [only] : []), cap] as [string, ...Array<string | number>]) as Row[];
  const truncated = rows.length >= cap;

  const bySession = new Map<string, { chat: { id: string; title: string | null; archived: boolean }; messages: CodingMessageWire[] }>();
  const rewound = new Map<string, RewoundRange[]>(); // CODE-REWIND-04: turns an active rewind hides are not found (the one rule is codingTranscript.ts)
  for (const row of rows) {
    if (reader === "teen" && !sessionRunsLocally(row.sid)) continue; // a teen reads only their own local-coder sessions
    if (!rewound.has(row.sid)) rewound.set(row.sid, rewoundRangesForSession(actor.id, row.sid));
    if (isRewound(rewound.get(row.sid)!, row.seq)) continue;
    const entry = bySession.get(row.sid) ?? { chat: { id: row.cid, title: row.title, archived: Boolean(row.archived) }, messages: [] };
    if (!entry.messages.some((m) => m.seq === row.seq)) {
      entry.messages.push({ id: `${row.sid}:${row.seq}`, session_id: row.sid, seq: row.seq, role: row.role, parts: JSON.parse(row.parts) as CodingPart[], created_at: row.createdAt });
    }
    bySession.set(row.sid, entry);
  }

  const drafts: Array<{ key: string; userText: string; replyText: string; createdAt: string; chat: { id: string; title: string | null; archived: boolean } }> = [];
  for (const [sid, entry] of bySession) {
    const messages = entry.messages.sort((a, b) => a.seq - b.seq);
    // A cut scan can start mid-turn: that first group has no opening user message to name it, so it is left out rather than keyed wrong.
    const turns = mapTranscriptToTurns(sid, messages);
    const skipFirst = truncated && messages[0]?.role !== "user";
    for (const turn of skipFirst ? turns.slice(1) : turns) drafts.push({ ...turn, chat: entry.chat });
  }
  if (drafts.length === 0) return [];

  // Turns the copy already holds are the existing full-text path's to find (on any page); skipping them here means no hit is listed twice.
  const copied = new Set<string>();
  for (let i = 0; i < drafts.length; i += 500) {
    const keys = drafts.slice(i, i + 500).map((d) => d.key);
    const found = sqlite.query(`SELECT id FROM conversation_turns WHERE id IN (${keys.map(() => "?").join(",")})`).all(...keys) as { id: string }[];
    for (const { id } of found) copied.add(id);
  }

  const hits: ChatSearchMessage[] = [];
  for (const draft of drafts.filter((d) => !copied.has(d.key)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const user = fold(draft.userText), reply = fold(draft.replyText);
    const has = (side: string) => words.every((word) => side.includes(word));
    const both = `${user}\n${reply}`;
    if (!has(both)) continue;
    const inUser = has(user) || (!has(reply) && words.some((word) => user.includes(word)));
    const speaker = inUser ? "user" : "assistant";
    hits.push({
      conversation_id: draft.chat.id, conversation_title: draft.chat.title, archived: draft.chat.archived,
      turn_id: draft.key, message_id: `${draft.key}-${inUser ? "user" : "reply"}`, speaker, created_at: draft.createdAt,
      snippet: snippetOf(inUser ? draft.userText : draft.replyText, words),
    });
    if (hits.length >= limit) break;
  }
  return hits;
}
