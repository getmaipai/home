// CODE-08 read-only check: how many coding sessions hold a repeated (session, seq) pair, or a gap in their seq. Counts only in the output.
//   bun run scripts/code08-seq-duplicates.ts <data dir holding hub.db>
// Opens hub.db of a COPY read-only and never writes. Refuses the live hub's data directory (same guard as code08-parts-orphans.ts): run it on a backup copy.
// A unique index on (session_id, seq) waits until this reports sessionsWithDuplicates=0 on live-shaped data.
import { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

export interface SeqCounts { sessions: number; messages: number; sessionsWithDuplicates: number; duplicateGroups: number; extraRows: number; sessionsWithGaps: number; missingSeqs: number }

/** Counts over coding_messages: a duplicate is a (session, seq) held by more than one row; a gap is a seq missing between 1 and the session's top. */
export function seqDuplicateCounts(db: Database): SeqCounts {
  const one = (sql: string): number => (db.query(sql).get() as { n: number | null }).n ?? 0;
  const dup = "SELECT session_id, seq, COUNT(*) AS c FROM coding_messages GROUP BY session_id, seq HAVING c > 1";
  // Distinct seqs per session against the top: top - distinct = the seq numbers never used (the rows above top cannot be missing).
  const per = "SELECT session_id, MAX(seq) AS top, COUNT(DISTINCT seq) AS d FROM coding_messages GROUP BY session_id";
  return {
    sessions: one("SELECT COUNT(DISTINCT session_id) AS n FROM coding_messages"),
    messages: one("SELECT COUNT(*) AS n FROM coding_messages"),
    sessionsWithDuplicates: one(`SELECT COUNT(DISTINCT session_id) AS n FROM (${dup})`),
    duplicateGroups: one(`SELECT COUNT(*) AS n FROM (${dup})`),
    extraRows: one(`SELECT SUM(c - 1) AS n FROM (${dup})`),
    sessionsWithGaps: one(`SELECT COUNT(*) AS n FROM (${per}) WHERE top > d`),
    missingSeqs: one(`SELECT SUM(top - d) AS n FROM (${per}) WHERE top > d`),
  };
}

if (import.meta.main) {
  const dirArg = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!dirArg) { console.error("usage: bun run scripts/code08-seq-duplicates.ts <data dir holding hub.db>"); process.exit(2); }
  const dir = realpathSync(resolve(dirArg));
  const { liveDataRefusal } = await import("@/lib/liveDataGuard");
  const refusal = liveDataRefusal(dir, { ...process.env, MAIPAI_LIVE_DATA_DIR: process.env.MAIPAI_LIVE_DATA_DIR ?? process.env.MAIPAI_DATA_DIR });
  if (refusal) { console.error(`refused: ${refusal}. Use a backup copy.`); process.exit(2); }
  if (!existsSync(join(dir, "hub.db"))) { console.error(`no hub.db in ${dir}`); process.exit(2); }
  const db = new Database(join(dir, "hub.db"), { readonly: true });
  try { console.log(Object.entries(seqDuplicateCounts(db)).map(([k, v]) => `${k}=${v}`).join(" ")); } finally { db.close(); }
}
