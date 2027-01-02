// Which outside coding agents an admin switched off for a person. The setting alone cannot say: a worker missing from the list was either never turned on
// or turned off, and only the first may be turned on again by connecting an account. No imports from lib/settings.ts: it calls this.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { codingOutsideOffs, people, settingsChanges } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";

export const OUTSIDE_WORKERS_KEY = "coding.person.outside_workers";
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((w): w is string => typeof w === "string") : []);

/** Called after an admin's write or reset of a person's list succeeded: what left the list is switched off, what is in it is not. */
export function noteOutsideWorkers(personId: string, previous: unknown, next: unknown): void {
  if (!db.select({ id: people.id }).from(people).where(eq(people.id, personId)).get()) return;
  const now = list(next);
  for (const worker of now) db.delete(codingOutsideOffs).where(and(eq(codingOutsideOffs.personId, personId), eq(codingOutsideOffs.worker, worker))).run();
  for (const worker of list(previous).filter((w) => !now.includes(w))) {
    const set = { changedAt: new Date().toISOString(), provenance: "Switched off by the person who manages Home", hlc: nextHlc() };
    db.insert(codingOutsideOffs).values({ id: `coff-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, personId, worker, ...set })
      .onConflictDoUpdate({ target: [codingOutsideOffs.personId, codingOutsideOffs.worker], set }).run();
  }
}

export const outsideSwitchedOff = (personId: string, worker: string): boolean =>
  Boolean(db.select({ id: codingOutsideOffs.id }).from(codingOutsideOffs).where(and(eq(codingOutsideOffs.personId, personId), eq(codingOutsideOffs.worker, worker))).get());

/** Switch-offs made before the table existed are only in the settings audit, which names no person: if any removed this worker, Home does not guess whose it was. */
export function removedBeforeRecords(worker: string): boolean {
  const parse = (text: string | null): string[] => { try { return list(JSON.parse(text ?? "null")); } catch { return []; } };
  return db.select({ value: settingsChanges.value, previous: settingsChanges.previous }).from(settingsChanges).where(eq(settingsChanges.key, OUTSIDE_WORKERS_KEY)).all()
    .some((c) => parse(c.previous).includes(worker) && !parse(c.value).includes(worker));
}
