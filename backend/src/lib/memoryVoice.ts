// Which memory records a person explicitly asked the hub to keep (T1,
// saved facts never fade). A fact the `remember` package stored, a fact
// saved from a reply on the chat ("Remember this", `saved:<turn id>`) or
// typed straight into the Memory page (`api:<person id>`) is the
// household's own words: it must never fade out of recall the way an
// unused judge-written record does. lib/memory.ts consults this for both
// of its decay paths (demoteNeverRecalledDurables and runMaintenance's
// decay pass) so the rule lives in exactly one place.
//
// Deliberately free of any import from lib/memory.ts or
// lib/conversationHistory.ts beyond the schema: memory.ts imports this,
// and neither direction may grow an import cycle. No memory text is ever
// logged here, only ids, the same privacy rule the memory store keeps.
import { and, eq, inArray } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversationTurns, notes } from "@/db/schema";
import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/** The `remember` package's id: a record whose source is
 * `package:remember` was written by that package's host call outside any
 * turn (lib/packageHost.ts's `remember()`), the same explicit save as one
 * written inside a turn. */
const REMEMBER_PACKAGE_ID = "remember";
const REMEMBER_PACKAGE_SOURCE = `package:${REMEMBER_PACKAGE_ID}`;

/** Prefix of a record saved from a chat reply (conversationHistory.ts's
 * `savedFromTurnSource()`); restated here rather than imported to keep
 * this module free of lib/conversationHistory.ts, which imports
 * lib/memory.ts. */
const SAVED_FROM_TURN_PREFIX = "saved:";

/** The Memory page route's own source for a hand-typed memory
 * (`api:<person id>`, routes/memory.ts). */
const API_SOURCE_PREFIX = "api:";

/** HOME-08: a memory promoted to a note carries `note:<note id>#<its original source>` as its source: a pointer, not a copy, that
 * still names the turn it came from (so companion binding and provenance resolve as before). While the note exists the person chose
 * to keep the thing, so the memory is exempt from every fade, merge and end-date pass the way an explicit save is. */
export const PROMOTED_SOURCE_PREFIX = "note:";

/** The pointer a memory with `original` as its source gets when promoted to `noteId`. */
export function promotedSource(noteId: string, original: string): string {
  return `${PROMOTED_SOURCE_PREFIX}${noteId}#${original}`;
}

/** The note a promoted memory points to, or null for any other source. */
export function promotedNoteIdOf(source: string): string | null {
  if (!source.startsWith(PROMOTED_SOURCE_PREFIX)) return null;
  const rest = source.slice(PROMOTED_SOURCE_PREFIX.length);
  const hash = rest.indexOf("#");
  return (hash < 0 ? rest : rest.slice(0, hash)) || null;
}

/** The source a record had before it was promoted (the source itself when it was never promoted). */
export function originalSourceOf(source: string): string {
  if (!source.startsWith(PROMOTED_SOURCE_PREFIX)) return source;
  const hash = source.indexOf("#");
  return hash < 0 ? "" : source.slice(hash + 1);
}

/** SQL for a memory's source with any promotion pointer unwrapped to the original source (the turn id it came from). */
export function originalSourceSql(column: AnyColumn): SQL {
  return sql`(CASE WHEN ${column} LIKE 'note:%' THEN substr(${column}, instr(${column}, '#') + 1) ELSE ${column} END)`;
}

/** `source IN (turnIds)`, matching a promoted memory through the original source inside its pointer. The one place readers that
 * look a memory up by the turn that wrote it get that rule. */
export function sourceIn(column: AnyColumn, turnIds: readonly string[]): SQL {
  const list = sql.join(turnIds.map((id) => sql`${id}`), sql`, `);
  return sql`(${column} IN (${list}) OR ${originalSourceSql(column)} IN (${list}))`;
}

/** True while the note a pointer names still has an index row (deleted notes leave the index on the next sweep). */
export function promotedNoteExists(noteId: string): boolean {
  return db.select({ id: notes.id }).from(notes).where(eq(notes.id, noteId)).get() !== undefined;
}

/** SQL for "this memory is not a live pointer": a plain source, or a pointer whose note is gone (it then fades like any memory). */
export const NOT_LIVE_POINTER_SQL = `NOT (memory_records.source LIKE 'note:%' AND EXISTS (SELECT 1 FROM notes WHERE notes.id = substr(memory_records.source, 6, instr(memory_records.source, '#') - 6)))`;

/** The ids among `rows` that are explicit saves: something the person
 * asked for, not something the judge inferred. Takes rows carrying at
 * least an id and a source (a whole memory row is fine) so the caller
 * needs no second query. The turn-backed rule - a record whose source is
 * a `conversation_turns` id belonging to the `remember` package - runs
 * as ONE batched `inArray` lookup, never one query per row. */
export function explicitSaveIds(rows: { id: string; source: string }[]): Set<string> {
  const ids = new Set<string>();
  const turnIds: string[] = [];
  const turnOf = new Map<string, string>(); // record id -> the turn id its (original) source names
  for (const row of rows) {
    let source = row.source;
    if (source.startsWith(PROMOTED_SOURCE_PREFIX)) {
      const target = promotedNoteIdOf(source);
      if (target && promotedNoteExists(target)) { ids.add(row.id); continue; }
      source = originalSourceOf(source); // a dangling pointer is judged by where the memory came from
    }
    if (source.startsWith(SAVED_FROM_TURN_PREFIX) || source.startsWith(API_SOURCE_PREFIX) || source === REMEMBER_PACKAGE_SOURCE) {
      ids.add(row.id);
    } else if (source.length > 0) {
      turnIds.push(source);
      turnOf.set(row.id, source);
    }
  }
  if (turnIds.length === 0) return ids;
  const rememberTurns = new Set(
    db
      .select({ id: conversationTurns.id })
      .from(conversationTurns)
      .where(and(inArray(conversationTurns.id, turnIds), eq(conversationTurns.pluginId, REMEMBER_PACKAGE_ID)))
      .all()
      .map((row) => row.id),
  );
  for (const row of rows) {
    if (rememberTurns.has(turnOf.get(row.id) ?? row.source)) ids.add(row.id);
  }
  return ids;
}

/** memory-r2 D2: the `remember` package marks a save only by pointing `source` at its turn row, and a turn row goes away
 * with retention (90 days) or with its chat. Called just before those deletes: every record made from one of these turns
 * keeps its provenance as `saved:<turn id>`, so it stays an explicit save after the turn is gone. Ids only, no text. */
export function sealSavedProvenance(turnIds: string[]): number {
  let sealed = 0;
  for (let i = 0; i < turnIds.length; i += 500) {
    const chunk = turnIds.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(",");
    sealed += sqlite
      .query(`UPDATE memory_records SET source = 'saved:' || source WHERE source IN (SELECT id FROM conversation_turns WHERE plugin_id = ? AND id IN (${marks}))`)
      .run(REMEMBER_PACKAGE_ID, ...chunk).changes;
  }
  return sealed;
}
