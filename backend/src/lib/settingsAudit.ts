// SETTINGS-AUDIT-01: the household record of owner and admin changes to safety-relevant settings.
// Rule 6a: the record carries the actor's role, never a person id or name; a person-scope change names no person.
// This file records; it decides nothing. It is called after a write succeeded, never before.
import { desc, and, eq } from "drizzle-orm";
import { SettingsChange } from "@maipai/spec/gen/ts/settings-change.js";
import { db } from "@/db";
import { settingsChanges, codingOutsideOffs, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { directionFor, isSafetyRelevantKey } from "@/settings/safetyRelevantKeys";

export function newSettingsChangeId(): string {
  return `schg-${randomSuffix(8)}`;
}

export function recordSettingsChange(input: {
  key: string;
  scope: "household" | "person";
  actorRole: string;
  value: unknown;
  previous: unknown;
}): void {
  try {
    if (input.actorRole !== "owner" && input.actorRole !== "admin") return;
    const def = getRegistryKey(input.key);
    if (def?.secret || !isSafetyRelevantKey(input.key, def)) return;
    const record = SettingsChange.parse({
      id: newSettingsChangeId(),
      key: input.key,
      scope: input.scope,
      actor_role: input.actorRole,
      value: input.value === undefined ? null : input.value,
      ...(input.previous === undefined || input.previous === null ? {} : { previous: input.previous }),
      direction: directionFor(input.key, input.previous ?? null, input.value),
      changed_at: new Date().toISOString(),
      hlc: nextHlc(),
    });
    db.insert(settingsChanges).values({
      id: record.id,
      key: record.key,
      scope: record.scope,
      actorRole: record.actor_role,
      value: JSON.stringify(record.value ?? null),
      previous: record.previous === undefined ? null : JSON.stringify(record.previous),
      direction: record.direction,
      changedAt: record.changed_at,
      hlc: record.hlc,
    }).run();
  } catch {
    console.error("[settings-audit] write failed");
  }
}

/** PC-GRANTS-01: an admin gave or took away a computer. By role only, like every row here (rule 6a). */
export function recordComputerAccessChange(input: { actorRole: string; value: string; previous?: string; widens: boolean }): void {
  try {
    if (input.actorRole !== "owner" && input.actorRole !== "admin") return;
    const record = SettingsChange.parse({
      id: newSettingsChangeId(), key: "code.computer_access", scope: "person", actor_role: input.actorRole, value: input.value,
      ...(input.previous === undefined ? {} : { previous: input.previous }), direction: input.widens ? "widens" : "narrows", changed_at: new Date().toISOString(), hlc: nextHlc(),
    });
    db.insert(settingsChanges).values({
      id: record.id, key: record.key, scope: record.scope, actorRole: record.actor_role, value: JSON.stringify(record.value),
      previous: record.previous === undefined ? null : JSON.stringify(record.previous), direction: record.direction, changedAt: record.changed_at, hlc: record.hlc,
    }).run();
  } catch {
    console.error("[settings-audit] write failed");
  }
}

export function listSettingsChanges(limit = 100): SettingsChange[] {
  const rows = db.select().from(settingsChanges).orderBy(desc(settingsChanges.changedAt), desc(settingsChanges.hlc)).limit(limit).all();
  return rows.map((row) => SettingsChange.parse({
    id: row.id,
    key: row.key,
    scope: row.scope,
    actor_role: row.actorRole,
    value: JSON.parse(row.value),
    ...(row.previous === null ? {} : { previous: JSON.parse(row.previous) }),
    direction: row.direction,
    changed_at: row.changedAt,
    hlc: row.hlc,
  }));
}

// ---- Outside coding agents an admin switched off ----------------------------------------------------------------------------------------------
// The setting alone cannot say whether a worker missing from a person's list was never turned on or was turned off, and only the first may be turned
// on again by connecting an account.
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
