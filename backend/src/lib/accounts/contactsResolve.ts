// CONTACTS-RESOLVE-01 part B: the one grounding case where code, not the person, supplies an address: a NAME the
// person typed that matches exactly one entry in their own address book. The model never supplies an address, and a
// contact read never grounds one either: an address copied out of a `who` list stays ungrounded. Contact fields are
// untrusted text (a name or note can carry an injected instruction), so every contact string shown to the model goes
// through the inbound redactor in mailTool.ts, and a contact read sets both taint bits. Nothing here throws: a
// ContactsError, a bad open or anything else becomes reason "failed".
import { checkAddress, MailError } from "./mailSession";
import { createInboundRedactor } from "./redact";
import { openContactsSessionFor } from "./sessions";
import type { ContactRow, ContactsSession } from "./contactsSession";
import { listAccounts, type LinkedAccountWire } from "./store";
import { matchesNameTypo } from "./contactsSession";

/** What a caller may replace: the contacts open (default openContactsSessionFor with verb contacts_read) and the account lookup. */
export interface ContactsResolveDeps {
  openContacts?: (account: LinkedAccountWire) => Promise<ContactsSession>;
  accounts?: () => LinkedAccountWire[];
}

export interface FindContactsOptions {
  allowTypoMatch?: boolean;
}

/** At most this many rows cross the seam, in a `who` list or as ambiguity candidates. */
const ROWS_MAX = 5;

/** One address-book match with only validated emails; ids are renumbered c1.. for this call. */
export type ContactSummary = { id: string; name: string; org?: string; emails: string[] };

export type ContactsFindResult = { ok: true; rows: ContactSummary[] } | { ok: false; reason: "no_contacts" | "failed" };

/** The person's active account carrying verb contacts_read, or null. */
export function contactsAccountFor(personId: string, deps?: ContactsResolveDeps): LinkedAccountWire | null {
  const owned = (deps?.accounts ?? (() => listAccounts(personId)))();
  return owned.find((item) => item.status === "active" && item.verbs.includes("contacts_read")) ?? null;
}

/** Only validated emails, in the book's order, with a repeat of the same address dropped. */
function validEmails(emails: readonly string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const email of emails) {
    if (!validEmail(email)) continue;
    const lower = email.trim().toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    kept.push(email);
  }
  return kept;
}

/** True when the address passes checkAddress; anything it throws means "not an address", not a failure to report. */
function validEmail(value: string): boolean {
  try {
    checkAddress(value);
    return true;
  } catch (err) {
    if (err instanceof MailError) return false;
    throw err;
  }
}

/** Look a name up in this person's own address book: only validated emails survive, a row left with none is dropped,
 * rows with the same name AND the same email set collapse, at most 5 rows come back renumbered c1.. Never throws. */
export async function findContacts(actor: { id: string }, query: string, deps?: ContactsResolveDeps, options: FindContactsOptions = {}): Promise<ContactsFindResult> {
  const account = contactsAccountFor(actor.id, deps);
  if (account === null) return { ok: false, reason: "no_contacts" };
  let session: ContactsSession | undefined;
  try {
    const open = deps?.openContacts ?? ((acct: LinkedAccountWire) => openContactsSessionFor(actor, acct, "contacts_read"));
    session = await open(account);
    let found = await session.find(query);
    if (found.length === 0 && options.allowTypoMatch) {
      if (query.trim()) {
        const all = await session.find("");
        const fuzzy = all.map((row) => {
          const match = matchesNameTypo(query, row.name);
          return match.matched && match.corrections.length ? { ...row, org: row.org ? `${row.org} [name read as ${match.corrections.join(", ")}]` : `Name read as ${match.corrections.join(", ")}` } : null;
        }).filter((row): row is NonNullable<typeof row> => row !== null);
        found = fuzzy;
      }
    }
    const kept = found
      .map((row) => ({ ...row, emails: validEmails(row.emails) }))
      .filter((row) => row.emails.length > 0);
    const seen = new Set<string>();
    const rows: ContactSummary[] = [];
    for (const row of kept) {
      const key = `${row.name.trim().toLowerCase()}|${[...row.emails].map((email) => email.toLowerCase()).sort().join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(summaryOf(rows.length + 1, row));
      if (rows.length >= ROWS_MAX) break;
    }
    return { ok: true, rows };
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    await session?.close().catch(() => {});
  }
}

/** One row in the shape callers see: a fresh short id, the name, the org when the book has one, the valid emails. */
function summaryOf(index: number, row: ContactRow): ContactSummary {
  return { id: `c${index}`, name: row.name, ...(row.org === undefined ? {} : { org: row.org }), emails: row.emails };
}

/** A whole name inside what the person typed: not preceded or followed by a word character. */
function mentions(text: string, name: string): boolean {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(name.trim())}(?![\\p{L}\\p{N}])`, "iu");
  return pattern.test(text);
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type ResolveNamedInput = {
  actor: { id: string };
  /** The model's recipients: an address, or a typed name with no "@". */
  to: readonly string[];
  /** Only the words the person typed this turn. Nothing else grounds a name. */
  typedTexts: readonly string[];
  deps?: ContactsResolveDeps;
};

export type ResolveNamedFailure = {
  ok: false;
  reason: "no_match" | "ambiguous" | "no_contacts" | "failed" | "ungrounded_name";
  /** The name that stopped the plan, quoted in the plain message the person sees. */
  name: string;
  /** Contact display names only, at most 5: never an address. */
  candidates?: string[];
};

export type ResolveNamedResult =
  | { ok: true; to: string[]; resolved: string[] }
  | ResolveNamedFailure;

/** Turn the model's recipients into addresses. An entry with "@" passes through untouched (resolveRecipients still
 * grounds it against what the person typed); an entry without "@" is a typed name that code looks up, and it is used
 * only when the book holds exactly one contact with exactly one valid address. Never pick between two contacts. */
export async function resolveNamedRecipients(input: ResolveNamedInput): Promise<ResolveNamedResult> {
  const to: string[] = [];
  const resolved: string[] = [];
  for (const entry of input.to) {
    if (entry.includes("@")) {
      to.push(entry);
      continue;
    }
    const name = entry.trim();
    if (!input.typedTexts.some((text) => mentions(text, name))) {
      return { ok: false, reason: "ungrounded_name", name };
    }
    const found = await findContacts(input.actor, name, input.deps);
    if (!found.ok) return { ok: false, reason: found.reason, name };
    if (found.rows.length === 0) return { ok: false, reason: "no_match", name };
    if (found.rows.length > 1 || found.rows[0]!.emails.length > 1) {
      return { ok: false, reason: "ambiguous", name, candidates: candidatesFor(found.rows.slice(0, ROWS_MAX)) };
    }
    const address = found.rows[0]!.emails[0]!;
    to.push(address);
    resolved.push(address);
  }
  return { ok: true, to, resolved };
}

/** Candidate display text is capped this many characters after redaction. */
const CANDIDATE_MAX = 60;

/** Display names for an ambiguity: the org rides along only when two rows share the same name, so the person can tell
 * them apart. Contact fields are untrusted, so each candidate goes through one fresh inbound redactor per call, then
 * has its whitespace collapsed and is cut to CANDIDATE_MAX characters before it crosses back to the model. */
function candidatesFor(rows: readonly ContactSummary[]): string[] {
  const redactor = createInboundRedactor();
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  return rows.map((row) => {
    const raw = row.org !== undefined && (counts.get(row.name) ?? 0) > 1 ? `${row.name} (${row.org})` : row.name;
    return redactor.redact(raw).replace(/\s+/g, " ").trim().slice(0, CANDIDATE_MAX);
  });
}

/** TASK-05: true only when every address is held by a contact in this person's own address book (an exact, case-blind match). Anything unreadable is false. */
export async function allKnownContacts(actor: { id: string }, addresses: readonly string[], deps?: ContactsResolveDeps): Promise<boolean> {
  if (addresses.length === 0) return false;
  for (const address of addresses) {
    const wanted = address.trim().toLowerCase();
    const found = await findContacts(actor, wanted, deps);
    if (!found.ok || !found.rows.some((row) => row.emails.some((email) => email.trim().toLowerCase() === wanted))) return false;
  }
  return true;
}
