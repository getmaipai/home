// CHAT-20: export a whole chat as a file the person saves or sends themself (nothing is published or linked).
// Built from the same reader view the chat screen gets (listConversationTurns), so age filtering, redaction and the
// visible-text rules are the ones the person already sees. Only the chosen branch of finished turns is written; no
// reasoning, tool outcomes, memory or retrieval internals, and no film turns.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations } from "@/db/schema";
import type { PersonRow } from "@/types";
import { getConversation, isTemporaryConversation, listConversationTurnsPage, TURN_PAGE_MAX, type ConversationTurnWithMemoryIds } from "@/lib/conversationHistory";

export type ExportFormat = "md" | "txt";
export const EXPORT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_SLUG = 60;

export type ConversationExport =
  | { ok: true; value: { filename: string; contentType: string; body: string } }
  | { ok: false; status: 404 | 413; error: string };

export function parseExportFormat(raw: string | undefined): ExportFormat | null {
  return raw === undefined || raw === "txt" ? "txt" : raw === "md" ? "md" : null;
}

/** Slugified title plus the chat's start date; ASCII letters, digits and dashes only, so no header or path can be forged. */
export function exportFilename(title: string | null | undefined, createdAt: string, format: ExportFormat): string {
  const slug = (title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_SLUG).replace(/-+$/g, "") || "chat";
  const date = /^\d{4}-\d{2}-\d{2}/.exec(createdAt)?.[0] ?? "undated";
  return `${slug}-${date}.${format}`;
}

type Turn = ConversationTurnWithMemoryIds;

/** The chosen branch from the first turn on: at each step the chosen sibling, else the newest. Finished turns only. */
function chosenPath(turns: Turn[]): Turn[] {
  const done = turns.filter((t) => t.status === "done" && t.pluginId !== "film");
  const byParent = new Map<string | null, Turn[]>();
  for (const turn of done) {
    const key = turn.parentTurnId ?? null;
    byParent.set(key, [...(byParent.get(key) ?? []), turn]);
  }
  const newest = (rows: Turn[]) => [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).at(-1);
  const path: Turn[] = [];
  const seen = new Set<string>();
  let parent: string | null = null;
  for (;;) {
    const siblings: Turn[] = byParent.get(parent) ?? [];
    const next = newest(siblings.filter((s) => s.branchChosen)) ?? newest(siblings);
    if (!next || seen.has(next.id)) return path;
    seen.add(next.id);
    path.push(next);
    parent = next.id;
  }
}

function attachmentNames(turn: Turn): string[] {
  return [...(turn.images ?? []), ...(turn.audio ?? [])].map((part) => part.name).filter(Boolean);
}

export function renderConversationExport(opts: { title: string; startedAt: string; personName: string; format: ExportFormat; turns: Turn[] }): string {
  const { title, startedAt, personName, format } = opts;
  const md = format === "md";
  const lines: string[] = [md ? `# ${title}` : title, "", `Started ${startedAt}`, ""];
  for (const turn of chosenPath(opts.turns)) {
    const stamp = turn.createdAt;
    const speaker = turn.answered_by?.name || "MaiPai";
    if (turn.userText.trim()) {
      lines.push(md ? `**${personName}:** ${turn.userText}` : `[${stamp}] ${personName}: ${turn.userText}`);
      if (md) lines.push("", `*${stamp}*`);
      for (const name of attachmentNames(turn)) lines.push(md ? `- Attachment: ${name}` : `  Attachment: ${name}`);
      lines.push("");
    }
    if (turn.replyText.trim()) {
      lines.push(md ? `**${speaker}:** ${turn.replyText}` : `[${stamp}] ${speaker}: ${turn.replyText}`);
      if (md) lines.push("", `*${stamp}*`);
      for (const source of turn.sources ?? []) lines.push(md ? `- Source: ${source.title} (${source.url})` : `  Source: ${source.title} (${source.url})`);
      lines.push("");
    }
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

export function exportConversation(actor: PersonRow, id: string, format: ExportFormat): ConversationExport {
  const notFound = { ok: false as const, status: 404 as const, error: "Chat not found." };
  if (isTemporaryConversation(id)) return notFound;
  const found = getConversation(actor, id);
  const row = db.select().from(conversations).where(eq(conversations.id, id)).get();
  // Own chats only: access that an adult has to another person's chat does not extend to exporting it.
  if (!found.ok || !row || row.personId !== actor.id || row.status === "deleted") return notFound;
  // Every page, newest first, so a chat past the reader's 500-turn default is exported whole; the 5 MB cap below is the only limit.
  const all: Turn[] = [];
  let before: string | null = null;
  for (;;) {
    const page = listConversationTurnsPage(actor, id, { limit: TURN_PAGE_MAX, before });
    if (!page.ok) return notFound;
    all.unshift(...page.value.turns);
    if (!page.value.nextCursor) break;
    before = page.value.nextCursor;
  }
  const title = found.value.title?.trim() || "Chat";
  const body = renderConversationExport({ title, startedAt: row.createdAt, personName: actor.displayName, format, turns: all });
  if (Buffer.byteLength(body, "utf8") > EXPORT_MAX_BYTES) {
    return { ok: false, status: 413, error: "This chat is too large to export (over 5 MB). Export a shorter chat, or delete older messages first." };
  }
  return { ok: true, value: { filename: exportFilename(title === "Chat" ? null : title, row.createdAt, format), contentType: md(format), body } };
}

const md = (format: ExportFormat) => (format === "md" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8");
