// P2-T3: the sandbox ends the local coder owes. A stop or a destroy that has not finished stays here until it settles, so a restart or a session purge never loses it.
// Hub-only operational queue: never synced, no person content. A destroy outlives the session (no foreign key); a stop never replaces a destroy.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSandboxEnds } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";

export type SandboxAction = "stop" | "destroy";
export interface OwedEnd { sessionId: string; action: SandboxAction; since: string; attempts: number }
const view = (r: typeof codingSandboxEnds.$inferSelect): OwedEnd => ({ sessionId: r.sessionId, action: r.action, since: r.since, attempts: r.attempts });

/** Records that an end is owed. A destroy replaces a stop (and restarts its attempts); a stop never replaces a destroy; the same action keeps its first time. */
export function owe(sessionId: string, action: SandboxAction): void {
  const at = new Date().toISOString();
  const row = db.select().from(codingSandboxEnds).where(eq(codingSandboxEnds.sessionId, sessionId)).get();
  if (!row) { db.insert(codingSandboxEnds).values({ id: `sbxend-${randomSuffix(10)}`, sessionId, action, since: at, attempts: 0, lastError: null, provenance: "Owed by the local coder's sandbox", hlc: nextHlc() }).run(); return; }
  if (row.action === "stop" && action === "destroy") db.update(codingSandboxEnds).set({ action: "destroy", since: at, attempts: 0, lastError: null, hlc: nextHlc() }).where(eq(codingSandboxEnds.sessionId, sessionId)).run();
}
/** Every end still owed, oldest first. */
export function owed(): OwedEnd[] { return db.select().from(codingSandboxEnds).all().sort((a, b) => a.since.localeCompare(b.since)).map(view); }
export function owedFor(sessionId: string): OwedEnd | null { const r = db.select().from(codingSandboxEnds).where(eq(codingSandboxEnds.sessionId, sessionId)).get(); return r ? view(r) : null; }
/** The end finished: the row goes, but only if it still names this action (a destroy owed after a finished stop stays). */
export function settled(sessionId: string, action: SandboxAction): void { db.delete(codingSandboxEnds).where(and(eq(codingSandboxEnds.sessionId, sessionId), eq(codingSandboxEnds.action, action))).run(); }
/** An attempt failed: counts it and keeps a short code (never a message or a path). */
export function failed(sessionId: string, action: SandboxAction, code: string): void {
  const row = db.select().from(codingSandboxEnds).where(and(eq(codingSandboxEnds.sessionId, sessionId), eq(codingSandboxEnds.action, action))).get();
  if (!row) return;
  db.update(codingSandboxEnds).set({ attempts: row.attempts + 1, lastError: code.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 60) || "failed", hlc: nextHlc() }).where(eq(codingSandboxEnds.id, row.id)).run();
}
