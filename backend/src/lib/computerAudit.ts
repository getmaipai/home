// PC-GRANTS-01 slice 3 (docs/plans/computer-grants-2026-12-16.md, threat G3; RULES 6a's owner-approved exception of 2026-12-16): what was asked,
// answered and run on a paired computer. The hub writes a row when it decides; a frame from a computer never writes one. `ran` and `exit` are the
// computer's own report. A person sees their own rows; admins see them all, command text included, and the Code screen says so.
import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingComputers, codingSessions, computerAudit, people } from "@/db/schema";
import { redactDeep } from "@/lib/codingRedact";
import { accessFor, type Level } from "@/lib/computerAccess";
import { randomSuffix } from "@/lib/id";

export type AuditKind = (typeof computerAudit.$inferSelect)["kind"];
export const AUDIT_DAYS = 90;
const MAX_COMMAND = 20_000;

export function recordComputerAudit(input: { computerId: string; personId: string; sessionId?: string; kind: AuditKind; level?: Level; command?: string }): void {
  // Credentials are removed first, then the text is cut: a token straddling the cut would otherwise survive.
  const command = input.kind === "asked" && input.command ? (redactDeep({ c: input.command }).value.c as string).slice(0, MAX_COMMAND) : null;
  db.insert(computerAudit).values({ id: `caud-${randomSuffix(12)}`, computerId: input.computerId, personId: input.personId, sessionId: input.sessionId ?? null, kind: input.kind, level: input.level ?? null, command, at: new Date().toISOString() }).run();
}

/** The only way rows leave: the lock row and the delete are one transaction. */
function unlocked(remove: () => void): void {
  sqlite.transaction(() => {
    sqlite.query("INSERT OR REPLACE INTO computer_audit_unlock (one) VALUES (1)").run();
    remove();
    sqlite.query("DELETE FROM computer_audit_unlock").run();
  })();
}
export const pruneComputerAudit = (now = new Date()): void => unlocked(() => { db.delete(computerAudit).where(lt(computerAudit.at, new Date(now.getTime() - AUDIT_DAYS * 86_400_000).toISOString())).run(); });
/** A person's erasure takes their rows with it. */
export const eraseComputerAudit = (personId: string): void => unlocked(() => { db.delete(computerAudit).where(eq(computerAudit.personId, personId)).run(); });

export interface AuditWire { id: string; computer_id: string; computer: string; kind: AuditKind; level: Level | null; command: string | null; at: string; reported_by_computer: boolean }
export interface AdminAuditWire extends AuditWire { person_id: string; person: string }

const names = () => ({
  computers: new Map(db.select({ id: codingComputers.id, name: codingComputers.name }).from(codingComputers).all().map((r) => [r.id, r.name])),
  people: new Map(db.select({ id: people.id, name: people.displayName }).from(people).all().map((r) => [r.id, r.name])),
});
type Row = typeof computerAudit.$inferSelect;
const wire = (row: Row, computers: Map<string, string>): AuditWire => ({
  id: row.id, computer_id: row.computerId, computer: computers.get(row.computerId) ?? "", kind: row.kind, level: row.level, command: row.command, at: row.at,
  reported_by_computer: row.kind === "ran" || row.kind === "exit",
});

export function listOwnAudit(personId: string, limit = 200): AuditWire[] {
  const { computers } = names();
  return db.select().from(computerAudit).where(eq(computerAudit.personId, personId)).orderBy(desc(computerAudit.at), desc(computerAudit.id)).limit(limit).all().map((r) => wire(r, computers));
}

/** Admins only (the route checks): each running session's person and level, and the command audit. Nothing else of the session: no title, no folder. */
export function adminComputerView(limit = 200): { running: { person_id: string; person: string; computer_id: string; computer: string; level: Level | null }[]; audit: AdminAuditWire[] } {
  const { computers, people: named } = names();
  const running = db.select({ personId: codingSessions.personId, environmentId: codingSessions.environmentId }).from(codingSessions)
    .where(and(inArray(codingSessions.state, ["queued", "starting", "working", "needs_you"]), isNull(codingSessions.deletedAt))).all()
    .flatMap((s) => {
      if (!s.environmentId.startsWith("cenv-pc")) return [];
      const id = s.environmentId.slice(5);
      const computer = db.select().from(codingComputers).where(eq(codingComputers.id, id)).get();
      return [{ person_id: s.personId, person: named.get(s.personId) ?? "", computer_id: id, computer: computers.get(id) ?? "", level: computer ? accessFor(s.personId, computer)?.level ?? null : null }];
    });
  const audit = db.select().from(computerAudit).orderBy(desc(computerAudit.at), desc(computerAudit.id)).limit(limit).all()
    .map((r) => ({ ...wire(r, computers), person_id: r.personId, person: named.get(r.personId) ?? "" }));
  return { running, audit };
}
