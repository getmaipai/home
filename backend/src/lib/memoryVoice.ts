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
import { conversationTurns } from "@/db/schema";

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

/** The ids among `rows` that are explicit saves: something the person
 * asked for, not something the judge inferred. Takes rows carrying at
 * least an id and a source (a whole memory row is fine) so the caller
 * needs no second query. The turn-backed rule - a record whose source is
 * a `conversation_turns` id belonging to the `remember` package - runs
 * as ONE batched `inArray` lookup, never one query per row. */
export function explicitSaveIds(rows: { id: string; source: string }[]): Set<string> {
  const ids = new Set<string>();
  const turnIds: string[] = [];
  for (const row of rows) {
    const source = row.source;
    if (source.startsWith(SAVED_FROM_TURN_PREFIX) || source.startsWith(API_SOURCE_PREFIX) || source === REMEMBER_PACKAGE_SOURCE) {
      ids.add(row.id);
    } else if (source.length > 0) {
      turnIds.push(source);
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
    if (rememberTurns.has(row.source)) ids.add(row.id);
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
