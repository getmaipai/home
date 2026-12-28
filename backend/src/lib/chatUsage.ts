// Row 28: what one chat, and the project folder it sits in, used on the engine. The durable record is the turn itself: every turn
// already stores its engine's own counts per model call (conversation_turns.stats), so nothing is counted twice or stored again.
// Own chats only. Not counted: temporary chats (never written), deleted chats, and background calls such as chat titles.
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { chatFolders, conversations, conversationTurns } from "@/db/schema";
import { listCodingMessages } from "@/lib/codingTranscript";

export interface UsageTotals {
  turns: number; calls: number; input_tokens: number; cache_read_tokens: number; output_tokens: number; total_tokens: number;
  /** Model calls whose engine reported no counts; they are in `calls` and in no token figure. */
  unmeasured_calls: number;
}
export interface ChatUsage { chat: UsageTotals; project: (UsageTotals & { name: string; chats: number }) | null }

const zero = (): UsageTotals => ({ turns: 0, calls: 0, input_tokens: 0, cache_read_tokens: 0, output_tokens: 0, total_tokens: 0, unmeasured_calls: 0 });
const figure = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);

/** One model call. `prompt_n` is the whole prompt, cache reads included, so the input not read from the cache is the difference. */
function addCall(sum: UsageTotals, prompt: number | null, cache: number | null, output: number | null): void {
  sum.calls += 1;
  if (prompt === null && output === null) { sum.unmeasured_calls += 1; return; }
  const read = Math.min(cache ?? 0, prompt ?? 0);
  sum.input_tokens += (prompt ?? 0) - read;
  sum.cache_read_tokens += read;
  sum.output_tokens += output ?? 0;
  sum.total_tokens += (prompt ?? 0) + (output ?? 0);
}

function addTurn(sum: UsageTotals, raw: string | null): void {
  if (!raw) return;
  let stats: { generations?: { prompt_n?: unknown; cache_n?: unknown; predicted_n?: unknown }[] };
  try { stats = JSON.parse(raw); } catch { return; }
  const calls = Array.isArray(stats?.generations) ? stats.generations : [];
  if (calls.length === 0) return;
  sum.turns += 1;
  for (const call of calls) addCall(sum, figure(call.prompt_n), figure(call.cache_n), figure(call.predicted_n));
}

function totalsOf(personId: string, chats: readonly { id: string; codingSessionId: string | null }[]): UsageTotals {
  const sum = zero();
  const ids = chats.map((chat) => chat.id);
  if (ids.length === 0) return sum;
  for (const turn of db.select({ stats: conversationTurns.stats }).from(conversationTurns).where(and(eq(conversationTurns.personId, personId), inArray(conversationTurns.conversationId, ids))).all()) addTurn(sum, turn.stats);
  // A coding session keeps the engine's counts for each of its turns in its own transcript (no cache figure there).
  for (const sessionId of new Set(chats.flatMap((chat) => chat.codingSessionId ?? []))) {
    for (const message of listCodingMessages(personId, sessionId)) for (const part of message.parts) if (part.type === "usage") { sum.turns += 1; addCall(sum, figure(part.input), null, figure(part.output)); }
  }
  return sum;
}

/** Null when the chat is not this person's own (or is gone): nobody reads another person's figures. */
export function chatUsage(personId: string, conversationId: string): ChatUsage | null {
  const mine = and(eq(conversations.personId, personId), ne(conversations.status, "deleted"));
  const columns = { id: conversations.id, codingSessionId: conversations.codingSessionId, folderId: conversations.folderId };
  const chat = db.select(columns).from(conversations).where(and(eq(conversations.id, conversationId), mine)).get();
  if (!chat) return null;
  let project: ChatUsage["project"] = null;
  if (chat.folderId) {
    const folder = db.select({ name: chatFolders.name }).from(chatFolders).where(eq(chatFolders.id, chat.folderId)).get();
    const inFolder = db.select(columns).from(conversations).where(and(eq(conversations.folderId, chat.folderId), mine)).all();
    if (folder) project = { name: folder.name, chats: inFolder.length, ...totalsOf(personId, inFolder) };
  }
  return { chat: totalsOf(personId, [chat]), project };
}

const count = (n: number): string => n.toLocaleString("en-US");
function line(label: string, sum: UsageTotals): string {
  if (sum.calls === 0) return `${label}: no engine counts recorded yet.`;
  const missing = sum.unmeasured_calls ? ` ${count(sum.unmeasured_calls)} of the calls reported no counts.` : "";
  return `${label}: ${count(sum.total_tokens)} tokens in ${count(sum.calls)} model calls (${count(sum.input_tokens)} new input, ${count(sum.cache_read_tokens)} read from cache, ${count(sum.output_tokens)} output).${missing}`;
}

/** The words the assistant tool hands the model: real counts only. No price or electricity figure, because Home holds none. */
export function chatUsageText(usage: ChatUsage): string {
  return [
    line("This chat", usage.chat),
    ...(usage.project ? [line(`Project ${usage.project.name} (your ${count(usage.project.chats)} chats in it)`, usage.project)] : []),
    "Counts come from the engine. These are your own chats only; the answer being written now is not in them yet.",
  ].join("\n");
}
