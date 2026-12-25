// CODE-08 erasure of the part copy. Every delete here is keyed by the part row's OWN keys (its turn id, the session id inside that turn id, the
// turn's owner) and by message ids captured BEFORE coding_messages is deleted. None of it depends on a coding_messages row still existing, so a
// purge, an erasure or a sweep removes a copy whose source is already gone. Counts only: no ids or content reach a log line.
import { sqlite } from "@/db";
import { appendLogLine } from "@/lib/log";

const CHUNK = 500;
const chunks = <T,>(xs: T[]): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK)); return out; };
const marks = (n: number): string => Array.from({ length: n }, () => "?").join(",");
const turnPrefix = (sessionId: string): string => `coding:${sessionId}:`;
// The session id inside a `coding:<session>:<seq>` turn id.
const SESSION_OF_TURN = "substr(turn_id, 8, instr(substr(turn_id, 8), ':') - 1)";

/** Message ids of a session, read before the messages are deleted (the one place the part copy is keyed through coding_messages, as a captured list). */
export function messageIdsOfSessions(sessionIds: string[]): string[] {
  const ids: string[] = [];
  for (const group of chunks(sessionIds)) ids.push(...(sqlite.query(`SELECT id FROM coding_messages WHERE session_id IN (${marks(group.length)})`).all(...group) as { id: string }[]).map((r) => r.id));
  return ids;
}

/** Deletes the part rows of these sessions: by turn id prefix, by the session's chats' turns, and by a captured message id list. Returns the rows removed. */
export function erasePartsForSessions(sessionIds: string[], capturedMessageIds: string[] = []): number {
  let removed = 0;
  for (const sessionId of sessionIds) {
    const prefix = turnPrefix(sessionId);
    removed += sqlite.query("DELETE FROM conversation_turn_parts WHERE substr(turn_id, 1, ?) = ?").run(prefix.length, prefix).changes;
    removed += sqlite.query("DELETE FROM conversation_turn_parts WHERE turn_id IN (SELECT t.id FROM conversation_turns t JOIN conversations c ON c.id = t.conversation_id WHERE c.coding_session_id = ?)").run(sessionId).changes;
  }
  for (const group of chunks(capturedMessageIds)) removed += sqlite.query(`DELETE FROM conversation_turn_parts WHERE message_id IN (${marks(group.length)})`).run(...group).changes;
  return removed;
}

/** Deletes the part rows hanging from these turns (the foreign key cascades too; this does not rely on it). */
export function erasePartsForTurns(turnIds: string[]): number {
  let removed = 0;
  for (const group of chunks(turnIds)) removed += sqlite.query(`DELETE FROM conversation_turn_parts WHERE turn_id IN (${marks(group.length)})`).run(...group).changes;
  return removed;
}

/** Deletes every part row of one person: their turns, their chats' turns, their sessions' turn ids, and the captured message ids. Call before their turns are deleted. */
export function erasePartsForPerson(personId: string, sessionIds: string[], capturedMessageIds: string[] = []): number {
  let removed = 0;
  removed += sqlite.query("DELETE FROM conversation_turn_parts WHERE turn_id IN (SELECT id FROM conversation_turns WHERE person_id = ?)").run(personId).changes;
  removed += sqlite.query("DELETE FROM conversation_turn_parts WHERE turn_id IN (SELECT t.id FROM conversation_turns t JOIN conversations c ON c.id = t.conversation_id WHERE c.person_id = ?)").run(personId).changes;
  return removed + erasePartsForSessions(sessionIds, capturedMessageIds);
}

/** The ids of the person's sessions, read before they are deleted. */
export function sessionIdsOfPerson(personId: string): string[] {
  return (sqlite.query("SELECT id FROM coding_sessions WHERE person_id = ?").all(personId) as { id: string }[]).map((r) => r.id);
}

export interface PartsLeft { bySession: number; byPerson: number; byMessage: number }
/** The permanent invariant: after a delete path, zero part rows reference the erased ids. Looks at the part rows through their own keys only. */
export function partsLeftFor(ref: { sessionIds?: string[]; personId?: string; messageIds?: string[] }): PartsLeft {
  let bySession = 0, byMessage = 0, byPerson = 0;
  for (const sessionId of ref.sessionIds ?? []) {
    const prefix = turnPrefix(sessionId);
    bySession += (sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts WHERE substr(turn_id, 1, ?) = ?").get(prefix.length, prefix) as { n: number }).n;
    bySession += (sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts WHERE turn_id IN (SELECT t.id FROM conversation_turns t JOIN conversations c ON c.id = t.conversation_id WHERE c.coding_session_id = ?)").get(sessionId) as { n: number }).n;
  }
  for (const group of chunks(ref.messageIds ?? [])) byMessage += (sqlite.query(`SELECT COUNT(*) AS n FROM conversation_turn_parts WHERE message_id IN (${marks(group.length)})`).get(...group) as { n: number }).n;
  if (ref.personId) {
    byPerson += (sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts WHERE turn_id IN (SELECT id FROM conversation_turns WHERE person_id = ?) OR turn_id IN (SELECT t.id FROM conversation_turns t JOIN conversations c ON c.id = t.conversation_id WHERE c.person_id = ?)").get(ref.personId, ref.personId) as { n: number }).n;
  }
  return { bySession, byPerson, byMessage };
}

export interface OrphanReport { orphans: number; noTurn: number; sessionGone: number; personErased: number; removed: number; remaining: number }
// Each reason is a predicate on the part row's own keys. A part whose message is gone while its session still lives is NOT an orphan (a restored
// session keeps its copy); only a gone session, a gone turn or an erased owner make a part row unreachable.
const ORPHAN_SQL = {
  noTurn: "turn_id NOT IN (SELECT id FROM conversation_turns)",
  sessionGone: `substr(turn_id, 1, 7) = 'coding:' AND ${SESSION_OF_TURN} NOT IN (SELECT id FROM coding_sessions)`,
  personErased: "turn_id IN (SELECT t.id FROM conversation_turns t JOIN people p ON p.id = t.person_id WHERE p.deleted_at IS NOT NULL)",
};
export const SWEEP_CHUNK = 500;
/** Finds (and with apply removes, at most `limit` rows per call) part rows whose turn, session or owner no longer exists. `remaining` is what the next call continues with. Idempotent. */
export function sweepOrphanParts(opts: { apply: boolean; limit?: number }): OrphanReport {
  const limit = Math.max(1, opts.limit ?? SWEEP_CHUNK);
  const count = (where: string): number => (sqlite.query(`SELECT COUNT(*) AS n FROM conversation_turn_parts WHERE ${where}`).get() as { n: number }).n;
  const any = `(${ORPHAN_SQL.noTurn}) OR (${ORPHAN_SQL.sessionGone}) OR (${ORPHAN_SQL.personErased})`;
  const noTurn = count(ORPHAN_SQL.noTurn), sessionGone = count(ORPHAN_SQL.sessionGone), personErased = count(ORPHAN_SQL.personErased);
  const orphans = count(any);
  let removed = 0;
  if (opts.apply && orphans > 0) removed = sqlite.query(`DELETE FROM conversation_turn_parts WHERE id IN (SELECT id FROM conversation_turn_parts WHERE ${any} LIMIT ?)`).run(limit).changes;
  return { orphans, noTurn, sessionGone, personErased, removed, remaining: orphans - removed };
}

/** The scheduled form: never throws, logs counts only when something was removed. Runs after the nightly conversation retention. */
export function sweepOrphanPartsLogged(): OrphanReport | null {
  try {
    const r = sweepOrphanParts({ apply: true });
    if (r.removed > 0) appendLogLine(`coding turn_parts_orphans_removed removed=${r.removed} remaining=${r.remaining} noTurn=${r.noTurn} sessionGone=${r.sessionGone} personErased=${r.personErased}`);
    return r;
  } catch (e) { console.log(`[codingTurnParts] orphan sweep failed: ${e instanceof Error ? e.name : "error"}`); return null; }
}

/** The scheduled task body: retention first, then the sweep in its own guard. A retention failure still runs the sweep and is then rethrown; a sweep failure never fails retention. */
export function retentionWithSweep(retention: () => void, sweep: () => unknown = sweepOrphanPartsLogged): void {
  let failure: unknown = null, failed = false;
  try { retention(); } catch (e) { failure = e; failed = true; }
  try { sweep(); } catch (e) { console.log(`[codingTurnParts] orphan sweep failed: ${e instanceof Error ? e.name : "error"}`); }
  if (failed) throw failure;
}
