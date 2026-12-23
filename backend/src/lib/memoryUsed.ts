// MEM-02: which memories a reply used, and the plain answer to "how do you
// know that?". The turn row already stores the ids that reached the prompt
// (stats.memory: the profile card's lines and the recalled records); this
// reads them back for the person who may see them. Nothing is guessed by a
// model: the answer is the same list the chat's "Used memory" mark opens.
//
// Visibility is the memory store's own canRead() with selfOnly: only the
// viewer's own records and the household ones their age band and role may
// read. Another person's record is left out entirely (not even "gone"). A
// record forgotten, archived or replaced since is shown as gone, never its text.
import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns, memoryRecords } from "@/db/schema";
import { rolesById } from "@/lib/access";
import { canRead } from "@/lib/memory";
import type { MemoryUsedItem } from "@/wire";
import type { PersonRow } from "@/types";

export const HOW_DO_YOU_KNOW_COMMAND_ID = "how-do-you-know";

/** The ids a turn's stored stats say reached the prompt, in prompt order, once each. */
export function memoryUsedIdsOf(statsJson: string | null | undefined): string[] {
  if (!statsJson) return [];
  let memory: { profile?: unknown; injected?: unknown } | undefined;
  try { memory = (JSON.parse(statsJson) as { memory?: typeof memory }).memory; } catch { return []; }
  if (!memory) return [];
  const ids: string[] = [];
  if (Array.isArray(memory.profile)) for (const id of memory.profile) if (typeof id === "string") ids.push(id);
  if (Array.isArray(memory.injected)) for (const entry of memory.injected) if (entry && typeof (entry as { id?: unknown }).id === "string") ids.push((entry as { id: string }).id);
  return [...new Set(ids)];
}

/** For each turn row, the memories its reply used that `actor` may see. Turns that used none are absent from the map. */
export function memoryUsedByTurn(rows: ReadonlyArray<{ id: string; stats: string | null }>, actor: PersonRow): Map<string, MemoryUsedItem[]> {
  const idsByTurn = new Map<string, string[]>();
  for (const row of rows) {
    const ids = memoryUsedIdsOf(row.stats);
    if (ids.length > 0) idsByTurn.set(row.id, ids);
  }
  const out = new Map<string, MemoryUsedItem[]>();
  if (idsByTurn.size === 0) return out;
  const all = [...new Set([...idsByTurn.values()].flat())];
  const found = new Map<string, typeof memoryRecords.$inferSelect>();
  for (let i = 0; i < all.length; i += 400) {
    for (const record of db.select().from(memoryRecords).where(inArray(memoryRecords.id, all.slice(i, i + 400))).all()) found.set(record.id, record);
  }
  const roleOf = rolesById();
  for (const [turnId, ids] of idsByTurn) {
    const items: MemoryUsedItem[] = [];
    for (const id of ids) {
      const record = found.get(id);
      if (!record || !canRead(actor, record, roleOf, true)) continue;
      if (record.status !== "active" || record.deletedAt) { items.push({ id, gone: true }); continue; }
      items.push({ id, text: record.text, evidence: record.evidence?.trim() ? record.evidence : null, learned_at: record.createdAt });
    }
    if (items.length > 0) out.set(turnId, items);
  }
  return out;
}

const DATE = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
const dateOf = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : DATE.format(d); };

const HOW_RE = /^\s*(?:(?:ok(?:ay)?|hey|wait|so|but|and|um|hm+)[,\s]+)*(?:(?:how|where|why)\s+(?:do|did|would|could)\s+you\s+(?:know|learn|find out|get)\s+(?:that|this|it)|how\s+come\s+you\s+know\s+(?:that|this|it)|what\s+(?:did|do)\s+you\s+(?:use|remember)\s+(?:from\s+memory|for\s+that|for\s+this|to\s+(?:say|answer)\s+that))\s*[?.!]*\s*$/i;

/** True for the exact "how do you know that?" family; nothing fuzzy. */
export function isHowDoYouKnow(text: string): boolean {
  return HOW_RE.test(text);
}

/** The plain list as reply text: each fact with the person's own words and date, or a plain "nothing used" line. */
export function howDoYouKnowText(items: readonly MemoryUsedItem[]): string {
  if (items.length === 0) return "I didn't use anything from memory in my last reply. What I said came from this conversation and what I already knew in general.";
  const lines = items.map((item) => {
    if ("gone" in item) return "- A fact I used has been forgotten or replaced since, so I can't show it.";
    const how = item.evidence ? `You said: "${item.evidence}" on ${dateOf(item.learned_at)}.` : `Saved on ${dateOf(item.learned_at)}.`;
    return `- ${item.text} ${how}`;
  });
  const live = items.filter((item): item is Extract<MemoryUsedItem, { text: string }> => !("gone" in item)).map((item) => item.id);
  const link = live.length > 0 ? `\n\nSee, edit or forget them: [Open Memory](/memory?ids=${live.map(encodeURIComponent).join(",")})` : "";
  return `Here is what I used from memory in my last reply:\n${lines.join("\n")}${link}`;
}

/** The previous finished reply of this conversation (never the turn being answered) and what it used. */
export function previousReplyMemoryUsed(actor: PersonRow, conversationId: string, currentTurnId: string): MemoryUsedItem[] {
  const previous = db.select({ id: conversationTurns.id, stats: conversationTurns.stats })
    .from(conversationTurns)
    .where(and(eq(conversationTurns.conversationId, conversationId), eq(conversationTurns.personId, actor.id), ne(conversationTurns.id, currentTurnId), eq(conversationTurns.status, "done"), ne(conversationTurns.source, "command"), or(isNull(conversationTurns.pluginId), ne(conversationTurns.pluginId, "film"))))
    .orderBy(desc(conversationTurns.createdAt))
    .limit(1)
    .get();
  if (!previous) return [];
  return memoryUsedByTurn([previous], actor).get(previous.id) ?? [];
}
