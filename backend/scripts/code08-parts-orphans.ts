// CODE-08 one-off cleanup of unreachable part rows (a part whose turn, coding session or owner no longer exists). Counts only in the output.
//   bun run scripts/code08-parts-orphans.ts <data dir holding hub.db> [--apply]
// Default is a dry run; --apply removes at most 500 rows per run (run it again until remaining=0). The same sweep also runs inside the retention sweep, so this script is for a copy or for a one-time clean before that runs.
// Refuses the live hub's data directory: run it on a backup copy, or let the retention sweep clean the live hub.
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const dirArg = args.find((a) => !a.startsWith("--"));
if (!dirArg) { console.error("usage: bun run scripts/code08-parts-orphans.ts <data dir holding hub.db> [--apply]"); process.exit(2); }
const dir = realpathSync(resolve(dirArg));
const { liveDataRefusal } = await import("@/lib/liveDataGuard");
const refusal = liveDataRefusal(dir, { ...process.env, MAIPAI_LIVE_DATA_DIR: process.env.MAIPAI_LIVE_DATA_DIR ?? process.env.MAIPAI_DATA_DIR });
if (refusal) { console.error(`refused: ${refusal}. Use a backup copy; the retention sweep cleans the live hub.`); process.exit(2); }
if (!existsSync(join(dir, "hub.db"))) { console.error(`no hub.db in ${dir}`); process.exit(2); }
process.env.MAIPAI_DATA_DIR = dir;
const { sqlite } = await import("@/db");
const { sweepOrphanParts } = await import("@/lib/codingTurnPartsErase");
const n = (sql: string): number => (sqlite.query(sql).get() as { n: number }).n;
const before = n("SELECT COUNT(*) AS n FROM conversation_turn_parts");
const r = sweepOrphanParts({ apply });
console.log(`${apply ? "apply" : "dry run"}: parts=${before} orphans=${r.orphans} noTurn=${r.noTurn} sessionGone=${r.sessionGone} personErased=${r.personErased} removed=${r.removed} remaining=${r.remaining} partsAfter=${n("SELECT COUNT(*) AS n FROM conversation_turn_parts")}`);
