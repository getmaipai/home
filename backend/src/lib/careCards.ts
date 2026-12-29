// CARE-CARD-01: the emergency and allergy card of a person or pet. Health data: the one reader and writer of `care_cards`. Who may do what:
// the person reads their own card, and writes and shares it unless they are a child; an owner or admin manages a child's card, a pet's card and
// the card of a person with no account; anyone else signed in (never a guest) reads a card only once it is shared. Nothing here is logged,
// put in chat, memory, search, prompts or notifications, and a card that may not be read answers the same as a missing one.
import { isChildRole, isGuestRole } from "@/lib/audience";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { CareCard } from "@maipai/spec/gen/ts/care-card.js";
import { db } from "@/db";
import { careCards, entities, people } from "@/db/schema";
import { isOwnerOrAdmin } from "@/lib/access";
import { nextHlc } from "@/lib/hlc";
import { newCareCardId } from "@/lib/id";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { ensurePersonEntity } from "@/lib/subjects";
import type { PersonRow } from "@/types";

const PRIVATE = ["allergies", "conditions", "medicines", "contacts", "clinician", "notes"] as const;
export const CareCardInput = CareCard.pick({ shared: true, allergies: true, conditions: true, medicines: true, contacts: true, clinician: true, notes: true }).strict();

export interface CareSubject {
  /** The entity id, or the person id for a household member who has no entity yet. */
  id: string;
  name: string;
  kind: "person" | "pet";
  can_edit: boolean;
  card: CareCard | null;
}

type CardRow = typeof careCards.$inferSelect;
type Target = { id: string; entityId: string | null; name: string; kind: "person" | "pet"; account: { id: string; displayName: string; role: string } | null };

/** Every person and pet a card could be about. Guests, deleted people, private entities and unconfirmed guesses have none. */
function targets(): Target[] {
  const members = db.select().from(people).where(isNull(people.deletedAt)).all();
  const byId = new Map(members.map((row) => [row.id, row]));
  const rows = db.select().from(entities).where(and(isNull(entities.deletedAt), eq(entities.scope, "household"), inArray(entities.kind, ["person", "pet"]))).all()
    .filter((row) => !(row.source === "inferred" && !row.confirmedByPersonId));
  const taken = new Set(rows.map((row) => row.accountPersonId));
  const out: Target[] = [];
  for (const row of rows) {
    const account = row.accountPersonId ? byId.get(row.accountPersonId) : undefined;
    if (row.accountPersonId && (!account || isGuestRole(account.role))) continue;
    out.push({ id: row.id, entityId: row.id, name: account?.displayName ?? row.name, kind: row.kind as "person" | "pet", account: account ?? null });
  }
  for (const member of members) {
    if (isGuestRole(member.role) || taken.has(member.id)) continue;
    out.push({ id: member.id, entityId: null, name: member.displayName, kind: "person", account: member });
  }
  return out;
}

function manages(actor: PersonRow, target: Target): boolean {
  if (isGuestRole(actor.role)) return false;
  if (!target.account) return isOwnerOrAdmin(actor);
  if (actor.id === target.account.id) return !isChildRole(actor.role);
  return isChildRole(target.account.role) && isOwnerOrAdmin(actor);
}

function mayRead(actor: PersonRow, target: Target, row: CardRow | undefined): boolean {
  if (isGuestRole(actor.role)) return false;
  return actor.id === target.account?.id || manages(actor, target) || row?.shared === true;
}

const liveCard = (entityId: string): CardRow | undefined => db.select().from(careCards).where(and(eq(careCards.entityId, entityId), isNull(careCards.deletedAt))).get();

function cardOf(row: CardRow): CareCard {
  return CareCard.parse({
    ...(JSON.parse(decryptSecret(row.sealed!)) as object),
    id: row.id, entity_id: row.entityId, shared: row.shared, source: row.source, created_at: row.createdAt, updated_at: row.updatedAt, deleted_at: row.deletedAt, hlc: row.hlc,
  });
}

/** The people and pets whose card `actor` may write, plus those whose card they may read. Another adult's unshared card is not listed at all. */
export function listCareSubjects(actor: PersonRow): CareSubject[] {
  if (isGuestRole(actor.role)) return [];
  return targets().flatMap((target) => {
    const row = target.entityId ? liveCard(target.entityId) : undefined;
    const canEdit = manages(actor, target);
    if (!canEdit && !mayRead(actor, target, row)) return [];
    return [{ id: target.id, name: target.name, kind: target.kind, can_edit: canEdit, card: row ? cardOf(row) : null }];
  }).sort((a, b) => Number(b.id === actor.id) - Number(a.id === actor.id) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

export type CareResult<T> = { ok: true; value: T } | { ok: false; status: 403 | 404; error: string };
const MISSING = { ok: false as const, status: 404 as const, error: "There is no emergency card there. Open Family and pick someone from the list." };
const NOT_YOURS = { ok: false as const, status: 403 as const, error: "You can read this card but not change it. Ask the person it is about, or an admin." };

function writable(actor: PersonRow, subjectId: string): CareResult<Target> {
  const target = targets().find((entry) => entry.id === subjectId || entry.account?.id === subjectId);
  if (!target) return MISSING;
  if (manages(actor, target)) return { ok: true, value: target };
  return mayRead(actor, target, target.entityId ? liveCard(target.entityId) : undefined) ? NOT_YOURS : MISSING;
}

export function saveCareCard(actor: PersonRow, subjectId: string, input: unknown): CareResult<CareCard> {
  const found = writable(actor, subjectId);
  if (!found.ok) return found;
  const values = CareCardInput.parse(input);
  let entityId = found.value.entityId;
  if (!entityId) {
    const made = ensurePersonEntity(found.value.account!);
    if (!made.ok || !made.value) return MISSING;
    entityId = made.value.id;
  }
  const sealed = encryptSecret(JSON.stringify(Object.fromEntries(PRIVATE.map((key) => [key, values[key]]))));
  const now = new Date().toISOString();
  const existing = liveCard(entityId);
  if (existing) db.update(careCards).set({ shared: values.shared, sealed, updatedAt: now, hlc: nextHlc() }).where(eq(careCards.id, existing.id)).run();
  else db.insert(careCards).values({ id: newCareCardId(), entityId, shared: values.shared, sealed, source: "hub", createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
  return { ok: true, value: cardOf(liveCard(entityId)!) };
}

/** Deletes the card of every given entity: the sealed value is cleared, the row stays as the record of the delete. */
export function deleteCardsOfEntities(entityIds: string[]): void {
  if (entityIds.length === 0) return;
  const now = new Date().toISOString();
  for (const row of db.select().from(careCards).where(and(inArray(careCards.entityId, entityIds), isNull(careCards.deletedAt))).all()) {
    db.update(careCards).set({ sealed: null, shared: false, deletedAt: now, updatedAt: now, hlc: nextHlc() }).where(eq(careCards.id, row.id)).run();
  }
}

export function removeCareCard(actor: PersonRow, subjectId: string): CareResult<{ id: string }> {
  const found = writable(actor, subjectId);
  if (!found.ok) return found;
  if (!found.value.entityId || !liveCard(found.value.entityId)) return MISSING;
  deleteCardsOfEntities([found.value.entityId]);
  return { ok: true, value: { id: subjectId } };
}
