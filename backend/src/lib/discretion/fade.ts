import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { discretionLog, memoryRecords } from "@/db/schema";

export const FADE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const FADING_SOURCES = new Set(["witnessed", "overheard", "inferred", "screen"]);

export const fadesAtFor = (lastSeen: Date): Date => new Date(lastSeen.getTime() + FADE_DAYS * DAY_MS);

interface Viewer { personId: string; signedIn: boolean }

const row = (id: string) => db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
const ownsIt = (viewer: Viewer, id: string) => {
  const r = row(id);
  return r && viewer.signedIn && r.discretionOwner != null && r.discretionOwner === viewer.personId ? r : null;
};
const isKept = (r: { discretion: boolean | null; labelSource: string | null; fadesAt: string | null }) =>
  r.discretion === true && r.labelSource === "person" && r.fadesAt == null;

/** A witnessed, overheard, inferred or screen discretion item starts its 30 days. A told item never fades. */
export function markNewHeld(id: string, now = new Date()): void {
  const r = row(id);
  if (!r || r.discretion !== true || !r.sourceKind || !FADING_SOURCES.has(r.sourceKind)) return;
  db.update(memoryRecords).set({ fadesAt: fadesAtFor(now).toISOString(), lastSeenAt: now.toISOString() }).where(eq(memoryRecords.id, id)).run();
}

/** Seen again: the 30 days restart, unless the owner chose Keep. */
export function touchSeen(id: string, now = new Date()): void {
  const r = row(id);
  if (!r || isKept(r)) return;
  markNewHeld(id, now);
}

export function ownerKeep(viewer: Viewer, id: string): boolean {
  if (!ownsIt(viewer, id)) return false;
  db.update(memoryRecords).set({ fadesAt: null, labelSource: "person" }).where(eq(memoryRecords.id, id)).run();
  return true;
}

export function ownerForget(viewer: Viewer, id: string): boolean {
  if (!ownsIt(viewer, id)) return false;
  db.delete(discretionLog).where(eq(discretionLog.memoryId, id)).run();
  db.delete(memoryRecords).where(eq(memoryRecords.id, id)).run();
  return true;
}

/** Loosening is for the owner, signed in, and only for what the judge marked. A list hit or a person's own mark stays. */
export function ownerFineToMention(viewer: Viewer, id: string): boolean {
  const r = ownsIt(viewer, id);
  if (!r || r.labelSource !== "judge") return false;
  db.update(memoryRecords).set({ discretion: false, audience: "household" }).where(eq(memoryRecords.id, id)).run();
  return true;
}

export function sweepFaded(now = new Date()): number {
  let n = 0;
  for (const r of db.select().from(memoryRecords).where(eq(memoryRecords.discretion, true)).all()) {
    if (r.fadesAt && new Date(r.fadesAt).getTime() <= now.getTime()) {
      db.delete(discretionLog).where(eq(discretionLog.memoryId, r.id)).run();
      db.delete(memoryRecords).where(and(eq(memoryRecords.id, r.id))).run();
      n++;
    }
  }
  return n;
}
