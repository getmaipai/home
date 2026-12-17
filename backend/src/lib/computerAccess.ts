// PC-GRANTS-01 (docs/plans/computer-grants-2026-12-16.md): who may reach which computer, at what level. Default none. An admin grants; the computer's
// own helper enforces the smaller of the grant and what was set on the computer. A grant never stands in for another gate: the person must still pass
// the same admission a paired computer always asked (use:code, their coding switch, and for a child or teen the adult who allowed it).
import { and, eq, isNull } from "drizzle-orm";
import { ComputerAccess } from "@maipai/spec/gen/ts/computer-access.js";
import { db } from "@/db";
import { codingComputers, computerAccess, people } from "@/db/schema";
import { codeAdmission, mayHoldHelperKey, mayHoldSettingsKey } from "@/lib/apiKeys";
import { nextHlc } from "@/lib/hlc";
import { WHOLE_MACHINE } from "@/lib/wholeMachine";
import { appendLogLine } from "@/lib/log";
import { randomSuffix } from "@/lib/id";
import { recordComputerAccessChange } from "@/lib/settingsAudit";
import { recordComputerAudit } from "@/lib/computerAudit";
import type { PersonRow } from "@/types";

export const LEVELS = ["look", "folders", "machine"] as const;
export type Level = (typeof LEVELS)[number];
export const rank = (level: Level): number => LEVELS.indexOf(level);
export const lower = (a: Level, b: Level): Level => (rank(a) <= rank(b) ? a : b);
export const isLevel = (value: unknown): value is Level => (LEVELS as readonly unknown[]).includes(value);

/** The gates a person passes to work on any computer, unchanged from pairing (C3, C7). A grant widens none of them. */
export const mayUseComputers = (person: PersonRow): boolean => mayHoldHelperKey(person) && codeAdmission(person) === "ok";

export type ComputerRow = typeof codingComputers.$inferSelect;
export type AccessRow = typeof computerAccess.$inferSelect;
export interface Access { id: string; level: Level; folders: string[]; approval: "ask_each" | "no_ask"; hubData: boolean }

const live = (row: AccessRow, now: string): boolean => !row.revokedAt && row.validFrom <= now && (!row.validTo || row.validTo > now);
const rowsFor = (computerId: string) => db.select().from(computerAccess).where(and(eq(computerAccess.computerId, computerId), isNull(computerAccess.revokedAt))).all();
const personById = (id: string) => db.select().from(people).where(eq(people.id, id)).get() as PersonRow | undefined;

/** The live grants on a computer, newest last. */
export const liveGrants = (computerId: string): AccessRow[] => { const now = new Date().toISOString(); return rowsFor(computerId).filter((row) => live(row, now)); };

/** What this person may do on this computer right now, or null. Read at every use: nothing is cached. */
export function accessFor(personId: string, computer: ComputerRow): Access | null {
  if (computer.revokedAt) return null;
  const row = liveGrants(computer.id).filter((r) => r.personId === personId).at(-1);
  const person = row ? personById(personId) : undefined;
  if (!row || !person || !mayUseComputers(person)) return null;
  // Held off: a stored whole-machine grant is no access at all, never a narrower one.
  if (row.level === "machine" && !WHOLE_MACHINE) return null;
  const offered = computer.offeredFolders ?? [];
  const level = lower(row.level, computer.ceiling);
  const folders = level === "machine" || row.folders.includes("*") ? offered : row.folders.filter((f) => offered.includes(f));
  // The owner's rule: whole machine always asks, whatever a row says.
  return { id: row.id, level, folders, approval: level === "machine" ? "ask_each" : row.approval, hubData: computer.hubHost && row.hubData };
}

export const accessRecord = (row: AccessRow) => ComputerAccess.parse({
  id: row.id, person_id: row.personId, computer_id: row.computerId, level: row.level, folders: row.folders, approval: row.approval, hub_data: row.hubData,
  granted_by_person_id: row.grantedByPersonId, valid_from: row.validFrom, valid_to: row.validTo, revoked_at: row.revokedAt, provenance: row.provenance, hlc: row.hlc,
});

export class AccessError extends Error {
  constructor(readonly status: 400 | 403 | 404, message: string) { super(message); this.name = "AccessError"; }
}

export interface GrantInput { person_id: string; level: Level; folders?: string[]; approval?: "ask_each" | "no_ask"; hub_data?: boolean; valid_to?: string | null }

/** An admin gives one person one level on one computer, replacing what they had there. Clipped to the computer's ceiling and offer list. */
export function grantAccess(by: PersonRow, computer: ComputerRow, input: GrantInput): AccessRow {
  if (!mayHoldSettingsKey(by)) throw new AccessError(403, "Only an owner or admin can give access to a computer. Ask one of them.");
  if (computer.revokedAt) throw new AccessError(404, "That computer is not paired. Reload the page to see the current list.");
  const person = personById(input.person_id);
  if (!person) throw new AccessError(404, "That person is not in this home. Reload the page and pick again.");
  if (!mayUseComputers(person)) throw new AccessError(400, "That person may not work on a computer yet. Allow Coding with keys for them in Settings; for a child or teen an adult must allow it.");
  // Refused before clipping: asking for it at all is what is not allowed.
  if (input.level === "machine" && !WHOLE_MACHINE) throw new AccessError(400, "Whole machine access is turned off for now. Choose look only or chosen folders.");
  if (input.level === "machine" && input.approval === "no_ask") throw new AccessError(400, "Whole machine access always asks before each command. Leave asking on.");
  const level = lower(input.level, computer.ceiling);
  const offered = computer.offeredFolders ?? [];
  const folders = level === "machine" ? [] : [...new Set(input.folders ?? [])].filter((f) => offered.includes(f));
  if (level !== "machine" && folders.length === 0) throw new AccessError(400, "Pick at least one folder the computer offers. Add folders in the helper's window on that computer.");
  const approval = level === "machine" ? "ask_each" : input.approval ?? "ask_each";
  const at = new Date().toISOString();
  if (input.valid_to && !(Date.parse(input.valid_to) > Date.parse(at))) throw new AccessError(400, "The end time has passed. Pick a later time, or none.");
  const before = liveGrants(computer.id).filter((r) => r.personId === person.id);
  for (const old of before) end(old, at);
  const row = db.insert(computerAccess).values({
    id: `cacc-${randomSuffix(10)}`, personId: person.id, computerId: computer.id, level, folders, approval, hubData: computer.hubHost && input.hub_data === true,
    grantedByPersonId: by.id, validFrom: at, validTo: input.valid_to ? new Date(input.valid_to).toISOString() : null, provenance: "Given by an admin", hlc: nextHlc(), updatedAt: at,
  }).returning().get();
  recordComputerAccessChange({ actorRole: by.role, value: level, previous: before.at(-1)?.level, widens: !before.length || rank(level) > rank(before.at(-1)!.level) });
  recordComputerAudit({ computerId: computer.id, personId: person.id, kind: "grant_changed", level });
  appendLogLine(`coding computer_access_granted computer=${computer.id} level=${level}`);
  return row;
}

const end = (row: AccessRow, at: string): void => { db.update(computerAccess).set({ revokedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(computerAccess.id, row.id)).run(); };

/** Returns the row as it was, so the caller can stop that person's sessions there. */
export function revokeAccess(by: PersonRow, computerId: string, accessId: string): AccessRow {
  if (!mayHoldSettingsKey(by)) throw new AccessError(403, "Only an owner or admin can take access away. Ask one of them.");
  const row = rowsFor(computerId).find((r) => r.id === accessId);
  if (!row) throw new AccessError(404, "That access is already gone. Reload the page to see the current list.");
  end(row, new Date().toISOString());
  recordComputerAccessChange({ actorRole: by.role, value: "none", previous: row.level, widens: false });
  recordComputerAudit({ computerId, personId: row.personId, kind: "revoked", level: row.level });
  appendLogLine(`coding computer_access_revoked computer=${computerId}`);
  return row;
}
