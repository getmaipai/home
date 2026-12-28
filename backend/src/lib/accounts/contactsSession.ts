/** CONTACTS-RESOLVE-01: the contacts session seam. Pure types only, no tsdav import.
 * Home holds a ContactsSession per read; the CardDAV and Graph adapters are the
 * only implementations. Errors crossing the seam are ContactsError with a kind,
 * and the message is only the kind string: never server text, never the secret. */

import { fuzzyWordMatch, fuzzyWords } from "@/lib/fuzzyMatch";

export type ContactsFailureKind = "not_connected" | "timed_out" | "failed";

export class ContactsError extends Error {
  kind: ContactsFailureKind;
  constructor(kind: ContactsFailureKind) {
    super(kind);
    this.name = "ContactsError";
    this.kind = kind;
  }
}

/** One match from the address book. Emails are raw strings from the book, not yet validated. */
export interface ContactRow {
  id: string; // short ids "c1".."c25"
  name: string;
  emails: string[];
  org?: string;
}

export interface ContactBirthday { name: string; date: string }

export interface ContactsSession {
  /** At most CONTACTS_FIND_MAX raw matches for a name; an empty query returns []. */
  find(name: string): Promise<ContactRow[]>;
  birthdays?(): Promise<ContactBirthday[]>;
  close(): Promise<void>;
}

export const CONTACTS_FIND_MAX = 25;

/** Lowercase, trim and collapse internal runs of whitespace. */
function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** True when the name contains the query, or every query word prefixes some name word.
 * An empty query, an empty name or whitespace-only input never matches. */
export function matchesName(query: string, name: string): boolean {
  const q = normalizeName(query);
  const n = normalizeName(name);
  if (!q || !n) return false;
  if (n.includes(q)) return true;
  const nameWords = n.split(" ").filter(Boolean);
  const queryWords = q.split(" ").filter(Boolean);
  return queryWords.every((word) => nameWords.some((nw) => nw.startsWith(word)));
}

/** Read-only `who` fallback, after the exact provider lookup missed. */
export function matchesNameTypo(query: string, name: string): { matched: boolean; corrections: string[] } {
  const wanted = fuzzyWords(query);
  const available = fuzzyWords(name);
  if (!wanted.length || !available.length) return { matched: false, corrections: [] };
  const corrections: string[] = [];
  const matched = wanted.every((word) => {
    if (available.includes(word)) return true;
    const candidate = available.find((value) => fuzzyWordMatch(word, value));
    if (candidate) corrections.push(`${word} → ${candidate}`);
    return candidate !== undefined;
  });
  return { matched, corrections };
}
