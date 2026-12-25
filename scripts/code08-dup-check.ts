// Intent: CODE-08 end-state prep (2026-12-24 plan, section 4): READ-ONLY duplicate (conversation, seq) check over the copy table
// conversation_turn_parts and between coding_messages and the copy. Prints a clear result, exits 1 on any duplicate, 2 on a bad call.
// Usage: bun scripts/code08-dup-check.ts <path-to-a-COPY-of-the-database>
// Never opens the database for writing, takes no default path, refuses the installed hub's folder. Not run on live-shaped data.
import { Database } from "bun:sqlite";
import { refuseLivePath, NOT_RUN_NOTE } from "./code08Common";

export interface DupReport {
  copyDuplicates: { conversation: string; seq: number; rows: number }[];
  sourceDuplicates: { conversation: string; seq: number; rows: number }[];
  /** The copy and coding_messages hold a different message at the same (conversation, seq). */
  crossConflicts: { conversation: string; seq: number; messageId: string; copyMessageId: string }[];
  copyRows: number;
  sourceRows: number;
}

/** The conversation of a copy row: the coding session its turn key names (coding:<session>:<seq>), else the turn id itself. */
export function conversationOf(turnId: string): string {
  const m = /^coding:(.+):\d+$/.exec(turnId);
  return m ? (m[1] as string) : turnId;
}

export function checkDuplicates(db: Database): DupReport {
  const copy = db.query("SELECT turn_id AS turnId, seq, message_id AS messageId FROM conversation_turn_parts").all() as { turnId: string; seq: number; messageId: string }[];
  const source = db.query("SELECT id, session_id AS sessionId, seq FROM coding_messages").all() as { id: string; sessionId: string; seq: number }[];
  const key = (c: string, s: number) => `${c}\u0000${s}`;
  const tally = <T>(rows: T[], k: (r: T) => [string, number]) => {
    const m = new Map<string, { conversation: string; seq: number; rows: number }>();
    for (const r of rows) { const [c, s] = k(r); const e = m.get(key(c, s)); if (e) e.rows++; else m.set(key(c, s), { conversation: c, seq: s, rows: 1 }); }
    return [...m.values()].filter((e) => e.rows > 1).sort((a, b) => a.conversation.localeCompare(b.conversation) || a.seq - b.seq);
  };
  const copyDuplicates = tally(copy, (r) => [conversationOf(r.turnId), r.seq]);
  const sourceDuplicates = tally(source, (r) => [r.sessionId, r.seq]);
  const sourceBySlot = new Map<string, string[]>();
  for (const r of source) { const k = key(r.sessionId, r.seq); sourceBySlot.set(k, [...(sourceBySlot.get(k) ?? []), r.id]); }
  const crossConflicts: DupReport["crossConflicts"] = [];
  for (const r of copy) {
    const ids = sourceBySlot.get(key(conversationOf(r.turnId), r.seq));
    if (ids && !ids.includes(r.messageId)) for (const id of ids) crossConflicts.push({ conversation: conversationOf(r.turnId), seq: r.seq, messageId: id, copyMessageId: r.messageId });
  }
  return { copyDuplicates, sourceDuplicates, crossConflicts, copyRows: copy.length, sourceRows: source.length };
}

export function formatReport(r: DupReport): string {
  const bad = r.copyDuplicates.length + r.sourceDuplicates.length + r.crossConflicts.length;
  const lines = [`CODE-08 duplicate check (${NOT_RUN_NOTE})`, `copy rows: ${r.copyRows}, coding_messages rows: ${r.sourceRows}`,
    `duplicate (conversation, seq) in conversation_turn_parts: ${r.copyDuplicates.length}`,
    `duplicate (session, seq) in coding_messages: ${r.sourceDuplicates.length}`,
    `different message at the same (conversation, seq) between coding_messages and the copy: ${r.crossConflicts.length}`];
  // Counts and ids only; no message text is ever printed.
  for (const d of r.copyDuplicates.slice(0, 20)) lines.push(`  copy ${d.conversation} seq ${d.seq}: ${d.rows} rows`);
  for (const d of r.sourceDuplicates.slice(0, 20)) lines.push(`  source ${d.conversation} seq ${d.seq}: ${d.rows} rows`);
  for (const d of r.crossConflicts.slice(0, 20)) lines.push(`  cross ${d.conversation} seq ${d.seq}: source ${d.messageId} vs copy ${d.copyMessageId}`);
  lines.push(bad === 0 ? "RESULT: OK, no duplicates" : `RESULT: FAIL, ${bad} duplicate group(s)`);
  return lines.join("\n");
}

/** Runs the check on a database path; returns the exit code and the text to print. */
export function run(path: string | undefined, env: Record<string, string | undefined> = process.env): { code: number; out: string } {
  try {
    const target = refuseLivePath(path ?? "", "code08-dup-check", env);
    const db = new Database(target, { readonly: true });
    try {
      const r = checkDuplicates(db);
      return { code: r.copyDuplicates.length + r.sourceDuplicates.length + r.crossConflicts.length === 0 ? 0 : 1, out: formatReport(r) };
    } finally { db.close(); }
  } catch (e) {
    return { code: 2, out: `code08-dup-check could not run (${NOT_RUN_NOTE}): ${(e as Error).message}` };
  }
}

if (import.meta.main) {
  const { code, out } = run(process.argv[2]);
  console.log(out);
  process.exit(code);
}
