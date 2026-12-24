// CODE-08 step 2, the pure half: one coding message becomes one conversation_turn_parts row, and the row gives the message back whole.
// No db and no I/O here, so a dry run and a later write-through run the same code and get the same rows.
import { createHash } from "node:crypto";

/** A coding_messages row as stored (not the wire shape: the wire drops the person and the stamp). */
export interface CodingMessageRow { id: string; sessionId: string; personId: string; seq: number; role: "user" | "agent" | "system"; parts: unknown[]; createdAt: string; hlc: string }

/** A conversation_turn_parts row as stored. `sourceHlc` is the message's own stamp; `hlc` is the stamp of the copy. */
export interface TurnPartRow { id: string; turnId: string; messageId: string; seq: number; role: "user" | "agent" | "system"; parts: unknown[]; messageCreatedAt: string; sourceHlc: string; hlc: string }

/** The copy skips a message whose parts JSON is longer than this many characters (4 MiB), so one huge tool output cannot slow the hot write path. */
export const MAX_COPY_PARTS_CHARS = 4 * 1024 * 1024;

export const TURN_PART_ID_PREFIX = "ctp:";
export const turnPartId = (messageId: string): string => `${TURN_PART_ID_PREFIX}${messageId}`;

/** The turn a message belongs to, by the same grouping the text import uses: a user message opens a turn (key coding:<session>:<seq>), every later message joins it, and a lead message that is not a user message opens one. */
export function assignTurnKeys(sessionId: string, messages: CodingMessageRow[]): Map<string, string> {
  const keys = new Map<string, string>();
  let current: string | null = null;
  for (const m of [...messages].sort((a, b) => a.seq - b.seq)) {
    if (m.role === "user" || current === null) current = `coding:${sessionId}:${m.seq}`;
    keys.set(m.id, current);
  }
  return keys;
}

/**
 * One part row per message. A turn row exists only for a turn with words in it, so a message whose own turn has no row (a lone usage message at the start, say)
 * takes the nearest earlier turn that has one, else the nearest later one. A message with no turn row anywhere is returned in `unplaced`, never dropped quietly.
 */
export function mapMessagesToTurnParts(sessionId: string, messages: CodingMessageRow[], existingTurnIds: Set<string>, stamp: () => string): { parts: TurnPartRow[]; unplaced: string[] } {
  const ordered = [...messages].sort((a, b) => a.seq - b.seq);
  const keys = assignTurnKeys(sessionId, ordered);
  const own = ordered.map((m) => { const k = keys.get(m.id)!; return existingTurnIds.has(k) ? k : null; });
  const resolved = own.map((k, i) => {
    if (k) return k;
    for (let j = i - 1; j >= 0; j--) if (own[j]) return own[j]!;
    for (let j = i + 1; j < own.length; j++) if (own[j]) return own[j]!;
    return null;
  });
  const parts: TurnPartRow[] = [];
  const unplaced: string[] = [];
  ordered.forEach((m, i) => {
    const turnId = resolved[i];
    if (!turnId) { unplaced.push(m.id); return; }
    parts.push({ id: turnPartId(m.id), turnId, messageId: m.id, seq: m.seq, role: m.role, parts: structuredClone(m.parts), messageCreatedAt: m.createdAt, sourceHlc: m.hlc, hlc: stamp() });
  });
  return { parts, unplaced };
}

/** The coding message back from its part row; the session and person come from the turn's conversation. */
export function restoreMessage(row: TurnPartRow, owner: { sessionId: string; personId: string }): CodingMessageRow {
  return { id: row.messageId, sessionId: owner.sessionId, personId: owner.personId, seq: row.seq, role: row.role, parts: structuredClone(row.parts), createdAt: row.messageCreatedAt, hlc: row.sourceHlc };
}

/** How many parts of each kind (the `type` field) a list holds. */
export function partKindsOf(parts: unknown[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of parts) {
    const kind = p && typeof p === "object" && typeof (p as { type?: unknown }).type === "string" ? (p as { type: string }).type : "unknown";
    out[kind] = (out[kind] ?? 0) + 1;
  }
  return out;
}

/** JSON with sorted keys, so a value that took a trip through SQLite hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
export const partsDigest = (parts: unknown[]): string => sha256(canonicalJson(parts));
