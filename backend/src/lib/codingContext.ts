// CODE-POLISH: how full a session's context is, for the ring in the composer's status bar. Used tokens are the engine's own numbers from the latest turn
// (its prompt plus its reply is the whole context the next turn starts from); with no engine numbers yet it is the transcript's text size divided by four.
// The window is the Stack's record of the running coding role; null when the Stack does not report one (the ring then shows the count and no fill).
import { codingSessionRefusal, CodingSessionError, getSessionRow } from "@/lib/codingSessions";
import { listCodingMessages, liveCodingMessages } from "@/lib/codingTranscript";
import { getStackClient } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";
import { localContextUsed } from "@/lib/codingLocalContext";
import { localDisplayName } from "@/lib/codingLocalNames";

/** `model_name` is the words the Stack sends for the coding role's running model (rules E1: Home prints the Stack's words, holds none); null when the Stack names none. */
export interface SessionContext { used_tokens: number; window_tokens: number | null; source: "engine" | "estimate"; model_name: string | null }

let windowCache: { at: number; value: number | null; name: string | null } | null = null;
export function __resetCodingWindowCacheForTests(): void { windowCache = null; }
async function codingRole(): Promise<{ value: number | null; name: string | null }> {
  if (windowCache && Date.now() - windowCache.at < 60_000) return windowCache;
  let value: number | null = null; let name: string | null = null;
  try {
    const roles = await getStackClient().roles();
    const row = roles.roles.find((r) => r.id === "coding") as { label?: string; context_per_slot?: number | null; context_length?: number | null; model?: { id: string } | null; choice?: { model?: string | null } | null; models?: { id: string; name: string }[] } | undefined;
    const figure = row?.context_per_slot ?? row?.context_length ?? null;
    value = typeof figure === "number" && figure > 0 ? figure : null;
    // CODE-UI-04: the running model's name as the Stack words it, for the line under the composer.
    // The Stack lists names only for some roles; its id is then its own word for the model.
    // Coding loads on demand: with no loaded record the Stack still names the chosen model.
    const id = row?.model?.id ?? row?.choice?.model ?? null;
    const named = id ? row?.models?.find((m) => m.id === id)?.name ?? localDisplayName(row, id) : undefined;
    name = typeof named === "string" && named.trim() !== "" ? named.trim() : null;
  } catch { value = null; name = null; }
  windowCache = { at: Date.now(), value, name };
  return windowCache;
}
export async function codingWindow(): Promise<number | null> { return (await codingRole()).value; }
/** CODE-UI-04: the Stack's name for the running coding model, for screens that have no session yet; null when it names none. */
export async function codingModelName(): Promise<string | null> { return (await codingRole()).name; }

export async function sessionContext(person: PersonRow, sessionId: string): Promise<SessionContext> {
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  const row = getSessionRow(person.id, sessionId);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const messages = liveCodingMessages(listCodingMessages(person.id, sessionId)); // turns a rewind hides do not count; Undo brings them back
  let used: SessionContext | null = null; let bytes = 0; let compacted: { text: string; keep_from_seq: number } | null = null;
  for (const m of messages) for (const part of m.parts) if (part.type === "compaction") compacted = { text: part.text, keep_from_seq: part.keep_from_seq };
  for (const m of messages) for (const part of m.parts) {
    if (part.type === "usage") { if (part.input + part.output > 0) used = { used_tokens: part.input + part.output, window_tokens: null, source: "engine", model_name: null }; }
    else if (part.type === "text") { if (!compacted || m.seq >= compacted.keep_from_seq) bytes += Buffer.byteLength(part.text); }
    else if (part.type === "compaction") bytes += Buffer.byteLength(part.text);
    else if (part.type === "tool" && (!compacted || m.seq >= compacted.keep_from_seq)) bytes += Buffer.byteLength(part.summary) + Buffer.byteLength(part.output ?? "");
  }
  // I6: the local coding role's window and name say nothing about a session Claude or Codex runs: no figure beats a made-up one.
  const outside = row.worker === "claude-code" || row.worker === "codex" || row.worker === "claude-api";
  const role = outside ? { value: null, name: null } : await codingRole();
  const meter = localContextUsed(sessionId);
  return { ...(used ?? { used_tokens: Math.ceil(bytes / 4), source: "estimate" as const, model_name: null }), ...(meter !== null ? { used_tokens: meter, source: "engine" as const } : {}), window_tokens: role.value, model_name: role.name };
}
