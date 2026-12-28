// HOME-03: what an adult lets one free-form errand do on the house without asking. One kind only, "house_actions", and it names the
// scenes it may run in plain words, given at hand-off. A scope entry written "device: Porch light" also lets it turn that one light or
// switch on or off. A switch counts as the integration reports it: a plug the adult names in the grant is acted on, whatever it is wired
// to, because the adult chose it and the integration cannot see what a plug powers. Only the kinds light and switch ever act (never a lock, door, alarm, camera or thermostat: the house tool keeps those for the person). Default is none. Adults only (never a child or teen), revocable, with a use
// limit and an expiry. The errand's own step log shows every use. Scheduled tasks keep their own grants (lib/taskGrants.ts).
import { and, desc, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { errandGrants, errands } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newErrandGrantId } from "@/lib/id";
import { isAdultBand } from "@/lib/audience";

export const ERRAND_GRANT_KIND = "house_actions";
export const ERRAND_GRANT_LABEL = "Run these home scenes";
const DEFAULT_USES = 5;
const DEFAULT_DAYS = 7;
const MAX_USES = 50;
const MAX_DAYS = 30;
const MAX_NAMES = 10;
const DAY_MS = 86_400_000;

export type ErrandGrantView = { id: string; kind: typeof ERRAND_GRANT_KIND; label: string; scope: string[]; uses_left: number; uses_max: number; expires_at: string; state: "live" | "used_up" | "expired" | "revoked" };
export type ErrandGrantResult = { ok: true; grant: ErrandGrantView } | { ok: false; reason: "not_allowed" | "no_errand" | "invalid"; text: string };

type Row = typeof errandGrants.$inferSelect;
/** Owner, admin and adult only; a teen, a child, a guest or an unknown speaker never grants (the same rule as lib/schedules/guard.ts, kept here so this module imports no house code). */
const isAdultGranter = (person: { id: string; role: string }): boolean => Boolean(person.id) && ["owner", "admin", "adult"].includes(person.role);
const norm = (name: string) => name.trim().toLocaleLowerCase();
/** A scope entry as a comparable key: "device: Porch light" is a device, anything else a scene. */
const scopeKey = (entry: string): string => { const device = /^\s*device\s*:\s*(.+)$/i.exec(entry); return device ? `device:${norm(device[1]!)}` : `scene:${norm(entry)}`; };

function viewOf(row: Row, now: Date): ErrandGrantView {
  const state = row.revokedAt !== null ? "revoked" : Date.parse(row.expiresAt) <= now.getTime() ? "expired" : row.usesLeft <= 0 ? "used_up" : "live";
  return { id: row.id, kind: ERRAND_GRANT_KIND, label: ERRAND_GRANT_LABEL, scope: row.scope, uses_left: row.usesLeft, uses_max: row.usesMax, expires_at: row.expiresAt, state };
}

/** Stores one grant on one of the adult's own live errands. */
export function createErrandGrant(input: { person: { id: string; role: string }; errandId: string; scope: string[]; uses?: number; expires_days?: number; now?: Date }): ErrandGrantResult {
  const refuse = (reason: "not_allowed" | "no_errand" | "invalid", text: string): ErrandGrantResult => ({ ok: false, reason, text });
  if (!isAdultGranter(input.person)) return refuse("not_allowed", "Only an adult can let a task act on the house.");
  const errand = db.select().from(errands).where(and(eq(errands.id, input.errandId), eq(errands.personId, input.person.id), isNull(errands.deletedAt))).get();
  if (!errand) return refuse("no_errand", "There is no task like that. Refresh the list and try again.");
  const scope = [...new Set(input.scope.map((name) => name.trim()).filter((name) => name.length > 0 && name.length <= 80))];
  if (scope.length === 0 || scope.length > MAX_NAMES) return refuse("invalid", `Name between 1 and ${MAX_NAMES} home scenes.`);
  const uses = input.uses ?? DEFAULT_USES;
  const days = input.expires_days ?? DEFAULT_DAYS;
  if (!Number.isInteger(uses) || uses < 1 || uses > MAX_USES) return refuse("invalid", `Pick between 1 and ${MAX_USES} uses.`);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return refuse("invalid", `Pick between 1 and ${MAX_DAYS} days.`);
  const now = input.now ?? new Date();
  const stamp = now.toISOString();
  const row: Row = { id: newErrandGrantId(), personId: input.person.id, errandId: input.errandId, kind: ERRAND_GRANT_KIND, scope, usesMax: uses, usesLeft: uses, expiresAt: new Date(now.getTime() + days * DAY_MS).toISOString(), revokedAt: null, provenance: "app", hlc: nextHlc(), createdAt: stamp, updatedAt: stamp };
  db.insert(errandGrants).values(row).run();
  return { ok: true, grant: viewOf(row, now) };
}

/** True when the errand is this person's own and live (the grant routes check it before anything else). */
export function ownsErrand(personId: string, errandId: string): boolean {
  return db.select({ id: errands.id }).from(errands).where(and(eq(errands.id, errandId), eq(errands.personId, personId), isNull(errands.deletedAt))).get() !== undefined;
}

export function listErrandGrants(personId: string, errandId: string, now: Date = new Date()): ErrandGrantView[] {
  return db.select().from(errandGrants).where(and(eq(errandGrants.personId, personId), eq(errandGrants.errandId, errandId))).orderBy(desc(errandGrants.createdAt)).all().map((row) => viewOf(row, now));
}

/** Stops a grant at once. Someone else's, or one already stopped, changes nothing and returns false. */
export function revokeErrandGrant(personId: string, grantId: string, now: Date = new Date()): boolean {
  const stamp = now.toISOString();
  return db.update(errandGrants).set({ revokedAt: stamp, updatedAt: stamp, hlc: nextHlc() })
    .where(and(eq(errandGrants.id, grantId), eq(errandGrants.personId, personId), isNull(errandGrants.revokedAt))).returning({ id: errandGrants.id }).all().length === 1;
}

/** Counts one use for a scene by name, only when a live grant of the errand's owner names it. Never throws; false means "needs you". */
export function claimErrandGrant(input: { personId: string; errandId: string; band: string; scene?: string; device?: string; now?: Date }): boolean {
  try {
    if (!isAdultBand(input.band)) return false;
    const stamp = (input.now ?? new Date()).toISOString();
    const candidates = db.select().from(errandGrants)
      .where(and(eq(errandGrants.errandId, input.errandId), eq(errandGrants.personId, input.personId), eq(errandGrants.kind, ERRAND_GRANT_KIND), isNull(errandGrants.revokedAt), gt(errandGrants.usesLeft, 0), gt(errandGrants.expiresAt, stamp))).orderBy(errandGrants.expiresAt).all();
    for (const candidate of candidates) {
      const wanted = input.device !== undefined ? `device:${norm(input.device)}` : `scene:${norm(input.scene ?? "")}`;
      if (!candidate.scope.some((name) => scopeKey(name) === wanted)) continue;
      const claimed = db.update(errandGrants).set({ usesLeft: sql`${errandGrants.usesLeft} - 1`, updatedAt: stamp, hlc: nextHlc() })
        .where(and(eq(errandGrants.id, candidate.id), isNull(errandGrants.revokedAt), gt(errandGrants.usesLeft, 0), gte(errandGrants.expiresAt, stamp))).returning({ id: errandGrants.id }).all();
      if (claimed.length === 1) return true;
    }
    return false;
  } catch {
    return false;
  }
}
