import { createHmac } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { PlateRecord, type PlateRecord as Plate } from "@maipai/spec/gen/ts/plate-record.js";
import { db } from "@/db";
import { plates } from "@/db/schema";
import { decryptSecret, encryptSecret, householdKeyBytes } from "@/lib/secrets";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";

const dedupe = new Map<string, number>();
const DAY = 86400000;
export function normalizePlate(raw: string): string | null { const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, ""); return s.length >= 2 && s.length <= 10 ? s : null; }
function hash(text: string): string { return createHmac("sha256", householdKeyBytes()).update(text).digest("hex"); }
function toRecord(row: typeof plates.$inferSelect): Plate { return PlateRecord.parse({ id: row.id, text: decryptSecret(row.textEncrypted), label: row.label, owner_id: row.ownerId, kind: row.kind, first_seen: row.firstSeen, last_seen: row.lastSeen, visits: row.visits, provenance: JSON.parse(row.provenance), created_at: row.createdAt, updated_at: row.updatedAt, deleted_at: row.deletedAt, hlc: row.hlc }); }
export function recordPlateVisit(raw: string, sourceId: string, eventId: string, now = Date.now()): Plate | null {
  const text = normalizePlate(raw); if (!text) return null;
  for (const [k, at] of dedupe) if (now - at >= DAY) dedupe.delete(k);
  const eventKey = `${eventId}:${hash(text)}`; const h = hash(text); let row = db.select().from(plates).where(eq(plates.textHash, h)).get();
  if (!row) { const stamp = new Date(now).toISOString(); db.insert(plates).values({ id: `plate-${randomSuffix(10)}`, textHash: h, textEncrypted: encryptSecret(text), kind: "unknown", firstSeen: stamp, lastSeen: stamp, visits: 1, provenance: JSON.stringify({ source: sourceId, at: stamp }), createdAt: stamp, updatedAt: stamp, hlc: nextHlc() }).run(); row = db.select().from(plates).where(eq(plates.textHash, h)).get(); }
  else if (!dedupe.has(eventKey)) { const stamp = new Date(now).toISOString(); db.update(plates).set({ lastSeen: stamp, visits: row.visits + 1, updatedAt: stamp, hlc: nextHlc() }).where(eq(plates.id, row.id)).run(); row = db.select().from(plates).where(eq(plates.id, row.id)).get(); }
  dedupe.set(eventKey, now); return row ? toRecord(row) : null;
}
export function lookupPlate(raw: string): Pick<Plate, "id" | "label" | "kind" | "owner_id" | "visits"> | null { const t = normalizePlate(raw); if (!t) return null; const r = db.select().from(plates).where(eq(plates.textHash, hash(t))).get(); return r ? { id: r.id, label: r.label, kind: r.kind as Plate["kind"], owner_id: r.ownerId, visits: r.visits } : null; }
export function listPlates(): Plate[] { return db.select().from(plates).all().map(toRecord); }
export function getPlate(id: string): Plate | null { const r = db.select().from(plates).where(eq(plates.id, id)).get(); return r ? toRecord(r) : null; }
export function labelPlate(id: string, input: { label: string | null; kind: Plate["kind"]; owner_id: string | null }): Plate | null { const old = getPlate(id); if (!old) return null; const stamp = new Date().toISOString(); db.update(plates).set({ label: input.label, kind: input.kind, ownerId: input.owner_id, updatedAt: stamp, hlc: nextHlc() }).where(eq(plates.id, id)).run(); return getPlate(id); }
export function forgetPlate(id: string): boolean { const found = getPlate(id); if (!found) return false; db.delete(plates).where(eq(plates.id, id)).run(); return true; }
export function pruneUnlabeledPlates(now = Date.now()): number { const cutoff = new Date(now - 30 * DAY).toISOString(); const ids = db.select({ id: plates.id }).from(plates).where(and(isNull(plates.label), lt(plates.lastSeen, cutoff))).all(); for (const row of ids) db.delete(plates).where(eq(plates.id, row.id)).run(); return ids.length; }
