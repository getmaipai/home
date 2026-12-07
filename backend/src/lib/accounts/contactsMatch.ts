/** CONTACTS-CLEANUP-03a: normalizers and duplicate matching for contact cards.
 * Pure functions, no app imports, no network, no db. */

import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { getDomain } from "tldts";
import type { ContactCard, ContactPatch, ContactValue } from "./contactsVcard";

/** E.164 phone via libphonenumber-js; null when it does not parse or is not possible. */
export function normalizePhone(raw: string, defaultRegion?: string): string | null {
  const parsed = parsePhoneNumberFromString(raw, (defaultRegion ?? "US") as CountryCode);
  if (!parsed || !parsed.isPossible()) return null;
  return parsed.number;
}

/** Trim, lowercase, strip a leading "mailto:"; null unless it looks like an address. */
export function normalizeEmail(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (value.startsWith("mailto:")) value = value.slice("mailto:".length).trim();
  if (!value) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

/** eTLD+1 of the part after "@"; null when there is none or it is not a real domain. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = getDomain(email.slice(at + 1).trim().toLowerCase());
  return domain || null;
}

/** Lowercase, NFD with combining marks removed, punctuation to spaces, collapsed whitespace, trimmed. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Same treatment as a name, plus common street-type word swaps. */
export function normalizeAddress(adr: string): string {
  const words = normalizeName(adr).split(" ").filter(Boolean).map((word) => {
    if (word === "street") return "st";
    if (word === "avenue") return "ave";
    if (word === "road") return "rd";
    if (word === "drive") return "dr";
    return word;
  });
  return words.join(" ");
}

export interface IndexedCard {
  url: string;
  etag?: string;
  card: ContactCard;
}

export type MatchReason = "email" | "phone" | "name" | "address";

export interface DuplicateGroup {
  /** Cards in input order, at least 2. */
  cards: IndexedCard[];
  /** Every reason that linked any pair in the group; sorted, unique. */
  reasons: MatchReason[];
}

interface CardKeys {
  emails: Set<string>;
  phones: Set<string>;
  /** Normalized fn, only when it has at least two words. */
  name: string;
  /** Normalized family name: N family, else the last word of fn. */
  family: string;
  /** Non-empty normalized ADR values. */
  adrs: Set<string>;
}

function keysFor(entry: IndexedCard, defaultRegion?: string): CardKeys {
  const emails = new Set<string>();
  for (const email of entry.card.emails) {
    const norm = normalizeEmail(email.value);
    if (norm) emails.add(norm);
  }
  const phones = new Set<string>();
  for (const phone of entry.card.phones) {
    const norm = normalizePhone(phone.value, defaultRegion);
    if (norm) phones.add(norm);
  }
  const fnNorm = normalizeName(entry.card.fn);
  const name = fnNorm.split(" ").filter(Boolean).length >= 2 ? fnNorm : "";
  const family = entry.card.family
    ? normalizeName(entry.card.family)
    : (fnNorm.split(" ").filter(Boolean).pop() ?? "");
  const adrs = new Set<string>();
  for (const adr of entry.card.adrs) {
    const norm = normalizeAddress(adr);
    if (norm) adrs.add(norm);
  }
  return { emails, phones, name, family, adrs };
}

function intersects(a: Set<string>, b: Set<string>): boolean {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

/** Reasons two cards link directly; empty when they do not. */
function pairReasons(a: CardKeys, b: CardKeys): MatchReason[] {
  const reasons: MatchReason[] = [];
  if (intersects(a.emails, b.emails)) reasons.push("email");
  if (intersects(a.phones, b.phones)) reasons.push("phone");
  if (a.name && a.name === b.name) reasons.push("name");
  if (
    intersects(a.adrs, b.adrs) &&
    a.family &&
    b.family &&
    a.family === b.family
  ) {
    reasons.push("address");
  }
  return reasons;
}

/** Union-find over individual cards; returns components of 2 or more. */
export function findDuplicateGroups(
  cards: IndexedCard[],
  opts?: { defaultRegion?: string },
): DuplicateGroup[] {
  // Keep original positions so output follows input order.
  const entries = cards
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.card.kind !== "group");
  const keys = entries.map(({ entry }) => keysFor(entry, opts?.defaultRegion));

  const parent = entries.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (pairReasons(keys[i]!, keys[j]!).length > 0) union(i, j);
    }
  }

  const components = new Map<number, number[]>();
  for (let i = 0; i < entries.length; i++) {
    const root = find(i);
    const list = components.get(root);
    if (list) list.push(i);
    else components.set(root, [i]);
  }

  const groups: DuplicateGroup[] = [];
  for (const memberIdx of [...components.values()].sort((a, b) => a[0]! - b[0]!)) {
    if (memberIdx.length < 2) continue;
    const reasons = new Set<MatchReason>();
    for (let x = 0; x < memberIdx.length; x++) {
      for (let y = x + 1; y < memberIdx.length; y++) {
        for (const reason of pairReasons(keys[memberIdx[x]!]!, keys[memberIdx[y]!]!)) {
          reasons.add(reason);
        }
      }
    }
    groups.push({
      cards: memberIdx.map((i) => entries[i]!.entry),
      reasons: [...reasons].sort(),
    });
  }
  return groups;
}

/** UNION of fields across cards; originals stay in the journal, not here. */
export function mergePatch(
  cards: ContactCard[],
  opts?: { defaultRegion?: string },
): ContactPatch {
  const individuals = cards.filter((card) => card.kind !== "group");
  const patch: ContactPatch = {};
  if (individuals.length === 0) return patch;

  // fn: the longest, ties go to the first; given/family follow that card.
  let fnCard = individuals[0]!;
  for (const card of individuals) {
    if (card.fn.length > fnCard.fn.length) fnCard = card;
  }
  if (fnCard.fn) {
    patch.fn = fnCard.fn;
    patch.given = fnCard.given;
    patch.family = fnCard.family;
  }

  const emails: ContactValue[] = [];
  const seenEmails = new Set<string>();
  const emailDigits = new Set<string>();
  for (const card of individuals) {
    for (const email of card.emails) {
      const norm = normalizeEmail(email.value);
      const key = norm ?? email.value.trim().toLowerCase();
      if (!key || seenEmails.has(key)) continue;
      seenEmails.add(key);
      emails.push({ ...email });
      emailDigits.add(email.value.replace(/\D/g, ""));
    }
  }
  patch.emails = emails;

  const phones: ContactValue[] = [];
  const seenPhones = new Set<string>();
  const seenPhoneDigits = new Set<string>();
  for (const card of individuals) {
    for (const phone of card.phones) {
      const norm = normalizePhone(phone.value, opts?.defaultRegion);
      const digits = phone.value.replace(/\D/g, "");
      if (norm) {
        if (seenPhones.has(norm)) continue;
        seenPhones.add(norm);
        seenPhoneDigits.add(digits);
        phones.push({ ...phone });
      } else {
        // A phone that does not normalize is kept when its digits-only text is unique.
        if (!digits) continue;
        if (seenPhoneDigits.has(digits) || emailDigits.has(digits)) continue;
        seenPhoneDigits.add(digits);
        phones.push({ ...phone });
      }
    }
  }
  patch.phones = phones;

  for (const card of individuals) {
    if (patch.org === undefined && card.org) patch.org = card.org;
    if (patch.title === undefined && card.title) patch.title = card.title;
  }

  const notes: string[] = [];
  for (const card of individuals) {
    if (card.note && !notes.includes(card.note)) notes.push(card.note);
  }
  if (notes.length) patch.note = notes.join("\n---\n");

  const categories: string[] = [];
  const seenCats = new Set<string>();
  for (const card of individuals) {
    for (const cat of card.categories) {
      const key = cat.toLowerCase();
      if (seenCats.has(key)) continue;
      seenCats.add(key);
      categories.push(cat);
    }
  }
  patch.categories = categories;

  return patch;
}

export interface BadContact {
  url: string;
  reason: "empty" | "no_contact_info" | "bad_email" | "bad_phone";
}

/** Report-only scan; never deletes anything. One entry per card, first matching reason. */
export function findBadContacts(
  cards: IndexedCard[],
  opts?: { defaultRegion?: string },
): BadContact[] {
  const bad: BadContact[] = [];
  for (const entry of cards) {
    if (entry.card.kind === "group") continue;
    const card = entry.card;
    const hasName = Boolean(card.fn.trim());
    const anyEmailOk = card.emails.some((e) => normalizeEmail(e.value) !== null);
    const anyPhoneOk = card.phones.some((p) => normalizePhone(p.value, opts?.defaultRegion) !== null);
    let reason: BadContact["reason"] | null = null;
    if (!hasName && card.emails.length === 0 && card.phones.length === 0 && !card.org) {
      reason = "empty";
    } else if (hasName && card.emails.length === 0 && card.phones.length === 0) {
      reason = "no_contact_info";
    } else if (card.emails.length > 0 && !anyEmailOk) {
      reason = "bad_email";
    } else if (card.phones.length > 0 && card.emails.length === 0 && !anyPhoneOk) {
      reason = "bad_phone";
    }
    if (reason) bad.push({ url: entry.url, reason });
  }
  return bad;
}
