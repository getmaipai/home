// Intent: CODE-08 end-state prep (2026-12-24 plan, step E item 1): READ-ONLY whole-database "matched" check. Every coding_messages row must have exactly
// one conversation_turn_parts row with the same id, seq, role, created time, clock stamp and parts, per session, and no part row may be left over.
// This is the check the drop migration refuses on; here it runs on a COPY, nothing is dropped and no flag is read. Counts and ids only in the output.
// Usage: bun scripts/code08-matched-check.ts <path-to-a-COPY-of-the-database>   (exit 0 EQUAL, 1 not equal, 2 could not run)
// Takes no default path, refuses the installed hub's folder, never opens the database for writing. Not run on live-shaped data.
import { Database } from "bun:sqlite";
import { compareTurnParts, type ShadowDifference } from "../backend/src/lib/codingTurnPartsShadow";
import type { CodingMessageRow, TurnPartRow } from "../backend/src/lib/codingTurnParts";
import { conversationOf } from "./code08-dup-check";
import { refuseLivePath, NOT_RUN_NOTE } from "./code08Common";

export interface SessionDivergence { sessionId: string; missing: number; extra: number; duplicate: number; changed: number; order: boolean }
export interface MatchedReport { equal: boolean; sessions: number; messages: number; partRows: number; queuedRows: number; sessionsDiverged: SessionDivergence[] }

const parse = (s: string): unknown[] => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

export function checkMatched(db: Database): MatchedReport {
  const msgs = db.query("SELECT id, session_id AS sessionId, person_id AS personId, seq, role, parts, created_at AS createdAt, hlc FROM coding_messages").all() as (Omit<CodingMessageRow, "parts"> & { parts: string })[];
  const rows = db.query("SELECT id, turn_id AS turnId, message_id AS messageId, seq, role, parts, message_created_at AS messageCreatedAt, source_hlc AS sourceHlc, hlc FROM conversation_turn_parts").all() as (Omit<TurnPartRow, "parts"> & { parts: string })[];
  const queuedRows = (db.query("SELECT COUNT(*) AS n FROM coding_queued_messages").get() as { n: number }).n;
  const bySession = new Map<string, { m: CodingMessageRow[]; p: TurnPartRow[] }>();
  const slot = (id: string) => { let e = bySession.get(id); if (!e) bySession.set(id, (e = { m: [], p: [] })); return e; };
  for (const m of msgs) slot(m.sessionId).m.push({ ...m, parts: parse(m.parts) });
  // A part row of a turn that is not a coding turn is not ours; only rows keyed coding:<session>:<n> belong to a session.
  for (const p of rows) if (p.turnId.startsWith("coding:")) slot(conversationOf(p.turnId)).p.push({ ...p, parts: parse(p.parts) });
  const sessionsDiverged: SessionDivergence[] = [];
  for (const [sessionId, e] of [...bySession].sort((a, b) => a[0].localeCompare(b[0]))) {
    const rep = compareTurnParts(e.m, e.p);
    if (rep.ok) continue;
    const n = (k: ShadowDifference["kind"]) => rep.differences.filter((d) => d.kind === k).length;
    sessionsDiverged.push({ sessionId, missing: n("missing"), extra: n("extra"), duplicate: n("duplicate"), changed: n("field"), order: rep.differences.some((d) => d.kind === "order") });
  }
  return { equal: sessionsDiverged.length === 0, sessions: bySession.size, messages: msgs.length, partRows: rows.length, queuedRows, sessionsDiverged };
}

export function format(r: MatchedReport): string {
  const lines = [`CODE-08 matched check (${NOT_RUN_NOTE})`, `sessions: ${r.sessions}, coding_messages rows: ${r.messages}, part rows: ${r.partRows}, queued rows (archived, not compared): ${r.queuedRows}`,
    `sessions not equal: ${r.sessionsDiverged.length}`];
  for (const d of r.sessionsDiverged.slice(0, 20)) lines.push(`  ${d.sessionId}: missing ${d.missing}, extra ${d.extra}, duplicate ${d.duplicate}, changed ${d.changed}, order ${d.order ? "differs" : "same"}`);
  lines.push(r.equal ? "RESULT: EQUAL, every message is matched" : `RESULT: FAIL, ${r.sessionsDiverged.length} session(s) not matched`);
  return lines.join("\n");
}

export function run(path: string | undefined, env: Record<string, string | undefined> = process.env): { code: number; out: string } {
  try {
    const target = refuseLivePath(path ?? "", "code08-matched-check", env);
    const db = new Database(target, { readonly: true });
    try { const r = checkMatched(db); return { code: r.equal ? 0 : 1, out: format(r) }; } finally { db.close(); }
  } catch (e) {
    return { code: 2, out: `code08-matched-check could not run (${NOT_RUN_NOTE}): ${(e as Error).message}` };
  }
}

if (import.meta.main) {
  const { code, out } = run(process.argv[2]);
  console.log(out);
  process.exit(code);
}
