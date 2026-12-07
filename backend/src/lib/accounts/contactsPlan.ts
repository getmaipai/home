/** CONTACTS-CLEANUP-03b: the change plan. Code proposes, the person approves.
 * A plan is a list of proposed items; nothing is written until approve() claims the plan
 * exactly once with a matching payload hash. Pure module: no network, no db, no app imports. */
import { createHash } from "node:crypto";
import type { ContactCard, ContactPatch } from "./contactsVcard";
import type { ContactOp } from "./contactsWrite";
import type { IndexedCard, DuplicateGroup } from "./contactsMatch";

/** One visible before/after pair; lists are joined with ", ". */
export interface FieldChange {
  field: string;
  before: string;
  after: string;
}

/** What the person sees of a card: raw strings, no normalization. */
export interface CardView {
  url: string;
  fn: string;
  emails: string[];
  phones: string[];
  org: string;
  note: string;
}

export type PlanItem =
  | { id: string; kind: "update"; url: string; label: string; changes: FieldChange[]; patch: ContactPatch }
  | { id: string; kind: "note_set"; url: string; label: string; changes: FieldChange[]; note: string }
  | { id: string; kind: "merge"; keepUrl: string; deleteUrls: string[]; cards: CardView[]; patch: ContactPatch; changes: FieldChange[]; reasons: string[] }
  | { id: string; kind: "delete"; url: string; label: string; card: CardView; reason: string }
  | { id: string; kind: "create"; addressBook: string; uid: string; label: string; patch: ContactPatch; source: "person" | "email" }
  | { id: string; kind: "group_set"; addressBook: string; uid: string; name: string; memberUids: string[] };

export interface ChangePlan {
  id: string;
  personId: string;
  createdAt: string;
  items: PlanItem[];
}

/** The person-facing view of an indexed card. */
export function cardView(c: IndexedCard): CardView {
  return {
    url: c.url,
    fn: c.card.fn,
    emails: c.card.emails.map((entry) => entry.value),
    phones: c.card.phones.map((entry) => entry.value),
    org: c.card.org,
    note: c.card.note,
  };
}

/** Fields the patch actually moves: present in the patch and different from the card. */
export function diffPatch(card: ContactCard, patch: ContactPatch): FieldChange[] {
  const out: FieldChange[] = [];
  const push = (field: string, before: string, after: string): void => {
    if (before !== after) out.push({ field, before, after });
  };
  if (patch.fn !== undefined || patch.given !== undefined || patch.family !== undefined) {
    const after =
      patch.fn ??
      [patch.given ?? card.given, patch.family ?? card.family].filter(Boolean).join(" ");
    push("name", card.fn, after);
  }
  if (patch.emails !== undefined) {
    push("emails", card.emails.map((e) => e.value).join(", "), patch.emails.map((e) => e.value).join(", "));
  }
  if (patch.phones !== undefined) {
    push("phones", card.phones.map((p) => p.value).join(", "), patch.phones.map((p) => p.value).join(", "));
  }
  if (patch.org !== undefined) push("org", card.org, patch.org);
  if (patch.title !== undefined) push("title", card.title, patch.title);
  if (patch.note !== undefined) push("note", card.note, patch.note);
  if (patch.categories !== undefined) {
    push("categories", card.categories.join(", "), patch.categories.join(", "));
  }
  return out;
}

/** Propose an update; null when the patch would change nothing on this card. */
export function updateItem(c: IndexedCard, patch: ContactPatch, id: string): PlanItem | null {
  const changes = diffPatch(c.card, patch);
  if (changes.length === 0) return null;
  return { id, kind: "update", url: c.url, label: c.card.fn, changes, patch };
}

/** Propose a note-only edit; null when the card already carries that note. */
export function noteItem(c: IndexedCard, note: string, id: string): PlanItem | null {
  if (c.card.note === note) return null;
  const changes: FieldChange[] = [{ field: "note", before: c.card.note, after: note }];
  return { id, kind: "note_set", url: c.url, label: c.card.fn, changes, note };
}

/** Propose a merge: the first card is kept, the rest are deleted; every card is shown. */
export function mergeItem(group: DuplicateGroup, patch: ContactPatch, id: string): PlanItem {
  const kept = group.cards[0]!;
  return {
    id,
    kind: "merge",
    keepUrl: kept.url,
    deleteUrls: group.cards.slice(1).map((c) => c.url),
    cards: group.cards.map(cardView),
    patch,
    changes: diffPatch(kept.card, patch),
    reasons: [...group.reasons],
  };
}

/** Propose a deletion with the reason the person needs to see. */
export function deleteItem(c: IndexedCard, reason: string, id: string): PlanItem {
  return { id, kind: "delete", url: c.url, label: c.card.fn, card: cardView(c), reason };
}

/** Canonical JSON: object keys sorted, arrays kept in order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) out[key] = canonical(obj[key]);
    return out;
  }
  return value;
}

/** sha256 hex over the canonical JSON of the items: any field or order change moves it. */
export function planHash(items: readonly PlanItem[]): string {
  return createHash("sha256").update(JSON.stringify(canonical(items))).digest("hex");
}

/** One-to-one mapping onto the journal ops of contactsWrite. */
export function planToOps(items: readonly PlanItem[]): ContactOp[] {
  return items.map((item): ContactOp => {
    switch (item.kind) {
      case "update":
        return { kind: "update", url: item.url, patch: item.patch };
      case "note_set":
        return { kind: "note_set", url: item.url, note: item.note };
      case "merge":
        return { kind: "merge", keepUrl: item.keepUrl, patch: item.patch, deleteUrls: item.deleteUrls };
      case "delete":
        return { kind: "delete", url: item.url };
      case "create":
        return { kind: "create", addressBook: item.addressBook, uid: item.uid, patch: item.patch };
      case "group_set":
        return { kind: "group_set", addressBook: item.addressBook, uid: item.uid, name: item.name, memberUids: item.memberUids };
    }
  });
}

/** The person's answer: which items they opted out of, plus the hash of what they were shown. */
export interface Approval {
  planId: string;
  hash: string;
  skip: string[];
}

export type ApproveResult =
  | { ok: true; items: PlanItem[]; ops: ContactOp[] }
  | { ok: false; reason: "unknown_plan" | "expired" | "already_used" | "hash_mismatch" | "empty" };

export interface PlanStore {
  park(plan: ChangePlan, now?: number): { planId: string; hash: string };
  approve(a: Approval, now?: number): ApproveResult;
}

/** How long a parked plan stays approvable: after that the person's yes has gone stale. */
const PLAN_TTL_MS = 30 * 60_000;

interface ParkedPlan {
  plan: ChangePlan;
  expiresAt: number;
  used: boolean;
}

/** In-memory single-use plan approvals bound to the exact payload the person was shown.
 * A merge or delete can only land through approve; there is no auto-approve path. */
export function createPlanStore(ttlMs: number = PLAN_TTL_MS): PlanStore {
  const parked = new Map<string, ParkedPlan>();
  return {
    park(plan: ChangePlan, now?: number): { planId: string; hash: string } {
      const at = now ?? Date.now();
      parked.set(plan.id, { plan, expiresAt: at + ttlMs, used: false });
      return { planId: plan.id, hash: planHash(plan.items) };
    },
    approve(a: Approval, now?: number): ApproveResult {
      const at = now ?? Date.now();
      const entry = parked.get(a.planId);
      if (entry === undefined) return { ok: false, reason: "unknown_plan" };
      if (at >= entry.expiresAt) return { ok: false, reason: "expired" };
      if (entry.used) return { ok: false, reason: "already_used" };
      const items = entry.plan.items.filter((item) => !a.skip.includes(item.id));
      if (items.length === 0) return { ok: false, reason: "empty" };
      if (planHash(items) !== a.hash) return { ok: false, reason: "hash_mismatch" };
      entry.used = true;
      return { ok: true, items, ops: planToOps(items) };
    },
  };
}
