// ACCT-STORE-01: a person's linked mail/calendar accounts (spec linked-account). The secret (a password or an OAuth refresh
// token) is a write-only secret kept encrypted with the household keystore (lib/secrets); no function here returns it on the
// wire, nothing here logs it, and only `secretFor` reads it back, and only for the owner with a verb the row grants.
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people } from "@/db/schema";
import { newLinkedAccountId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { encryptSecret, decryptSecret } from "@/lib/secrets";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { getPersonSettingSource, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

export type LinkedAccountVerb = "mail_read" | "mail_send" | "calendar_read" | "calendar_write" | "contacts_read" | "contacts_write";
/** The video link keeps its own verbs and screen; it never appears in the mail and calendar list. */
export type StoredAccountVerb = LinkedAccountVerb | "video_read" | "video_write";
export type LinkedAccountAuth = "password" | "oauth";
export type LinkedAccountStatus = "active" | "failing" | "expired" | "revoked";
type Row = typeof linkedAccounts.$inferSelect;

/** What a revoked account keeps in place of its account name: the record stays (spec shape), the details do not. Provider stays. */
const REMOVED = "removed";

/** The wire shape (spec linked-account plus nothing secret): never the secret, never a field named for it. */
export interface LinkedAccountWire {
  id: string; person_id: string; provider: string; account: string; label?: string;
  auth: LinkedAccountAuth; verbs: LinkedAccountVerb[]; granted_scopes: string[]; status: LinkedAccountStatus;
  expires_at: string | null; last_checked_at: string | null; provenance: string; hlc: string;
}

export interface LinkAccountInput {
  provider: string; account: string; label?: string | null; auth: LinkedAccountAuth;
  verbs: LinkedAccountVerb[]; grantedScopes?: string[]; expiresAt?: string | null;
  secret: string; provenance: string;
}

export class AccountStoreError extends Error {}

function statusOf(row: Row): LinkedAccountStatus {
  if (row.revokedAt || row.status === "revoked") return "revoked";
  if (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()) return "expired";
  return row.status === "failing" ? "failing" : "active";
}

function wire(row: Row): LinkedAccountWire {
  return { id: row.id, person_id: row.personId, provider: row.provider, account: row.account,
    ...(row.label === null ? {} : { label: row.label }), auth: row.auth, verbs: row.verbs as LinkedAccountVerb[],
    granted_scopes: row.grantedScopes, status: statusOf(row), expires_at: row.expiresAt,
    last_checked_at: row.lastCheckedAt, provenance: row.provenance, hlc: row.hlc };
}

/** Links one account: validates the request, stores the secret encrypted, returns the wire record, never the secret. */
export function linkAccount(personId: string, input: LinkAccountInput): LinkedAccountWire {
  if (input.verbs.length === 0) throw new AccountStoreError("Choose at least one thing Home may do with this account, like read mail, and try again.");
  if (new Set(input.verbs).size !== input.verbs.length) throw new AccountStoreError("The permission list repeats a verb. List each permission once and try again.");
  if (!input.secret.trim()) throw new AccountStoreError("Enter the account's password or token before linking it.");
  const at = new Date().toISOString();
  const row = db.insert(linkedAccounts).values({
    id: newLinkedAccountId(), personId, provider: input.provider, account: input.account, label: input.label ?? null,
    auth: input.auth, verbs: input.verbs, grantedScopes: input.grantedScopes ?? [], status: "active",
    expiresAt: input.expiresAt ?? null, secretEncrypted: encryptSecret(input.secret), createdAt: at,
    provenance: input.provenance, hlc: nextHlc(), updatedAt: at,
  }).returning().get();
  ensureMorningNoteDefault(personId);
  return wire(row);
}

/** Whether this person has a mail or calendar account of their own that is live right now: revoked and expired rows do not count. */
function hasLiveMailOrCalendarAccount(personId: string): boolean {
  return listAccounts(personId).some((account) => account.status === "active" && (account.verbs.includes("mail_read") || account.verbs.includes("calendar_read")));
}

/** AUTO-03: stores the morning-note default so the settings switch reads the truth. An adult with no stored
 * `brief.morning.enabled` and a live mail or calendar account of their own gets `true` written through the normal
 * settings write path. A stored value is never overwritten, and children and teens are never written for. */
export function ensureMorningNoteDefault(personId: string): void {
  const person = db.select().from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get() as PersonRow | undefined;
  if (!person || !isAdultBand(audienceBand(person))) return;
  if (getPersonSettingSource(personId, "brief.morning.enabled") !== undefined) return;
  if (!hasLiveMailOrCalendarAccount(personId)) return;
  setValue(person, `person:${personId}`, "brief.morning.enabled", true);
}

/** Replaces the secret on a live account the person owns (a re-authenticated password or a refreshed OAuth token): status back to
 * active, a fresh hlc. Optional expiry and scope updates apply only when given. Null when there is no such live row: unknown id,
 * another person's, or already revoked. */
export function replaceSecret(personId: string, id: string, update: { secret: string; expiresAt?: string | null; grantedScopes?: string[] }): LinkedAccountWire | null {
  const at = new Date().toISOString();
  const row = db.update(linkedAccounts)
    .set({ secretEncrypted: encryptSecret(update.secret), status: "active", lastCheckedAt: at, updatedAt: at, hlc: nextHlc(),
      ...(update.expiresAt !== undefined ? { expiresAt: update.expiresAt } : {}),
      ...(update.grantedScopes !== undefined ? { grantedScopes: update.grantedScopes } : {}) })
    .where(and(eq(linkedAccounts.personId, personId), eq(linkedAccounts.id, id), sql`(${linkedAccounts.revokedAt} is null and ${linkedAccounts.status} != 'revoked')`))
    .returning().get();
  return row ? wire(row) : null;
}

/** Sets the permission list on a live account the person owns: at least one verb, no repeats, and only for a row that uses a
 * password (an OAuth row's scopes come from the provider). Bumps hlc and updatedAt; never touches or returns the secret.
 * Null when there is no such row: unknown id, another person's, revoked, or not a password row. */
export function setVerbs(personId: string, id: string, verbs: LinkedAccountVerb[]): LinkedAccountWire | null {
  if (verbs.length === 0) throw new AccountStoreError("Choose at least one thing Home may do with this account, like read mail, and try again.");
  if (new Set(verbs).size !== verbs.length) throw new AccountStoreError("The permission list repeats a verb. List each permission once and try again.");
  const at = new Date().toISOString();
  const row = db.update(linkedAccounts)
    .set({ verbs, updatedAt: at, hlc: nextHlc() })
    .where(and(eq(linkedAccounts.personId, personId), eq(linkedAccounts.id, id), eq(linkedAccounts.auth, "password"), sql`(${linkedAccounts.revokedAt} is null and ${linkedAccounts.status} != 'revoked')`))
    .returning().get();
  return row ? wire(row) : null;
}

/** Marks one live account the person owns as expired: the provider said its secret no longer works (an OAuth refresh token the
 * provider refused). statusOf then reports "expired" and secretFor returns null for it. True when a row changed. */
export function markExpired(personId: string, id: string): boolean {
  const at = new Date().toISOString();
  return db.update(linkedAccounts)
    .set({ status: "expired", expiresAt: at, lastCheckedAt: at, updatedAt: at, hlc: nextHlc() })
    .where(and(eq(linkedAccounts.personId, personId), eq(linkedAccounts.id, id), sql`(${linkedAccounts.revokedAt} is null and ${linkedAccounts.status} != 'revoked')`))
    .returning({ id: linkedAccounts.id }).all().length > 0;
}

/** Revokes one account and wipes the stored secret. True when the person had it. The provider stays; the account name does not. */
export function revokeAccount(personId: string, id: string): boolean {
  const at = new Date().toISOString();
  return db.update(linkedAccounts)
    .set({ revokedAt: at, status: "revoked", secretEncrypted: "", account: REMOVED, label: null, grantedScopes: [], expiresAt: null, lastCheckedAt: null, provenance: "Revoked", updatedAt: at, hlc: nextHlc() })
    .where(and(eq(linkedAccounts.personId, personId), eq(linkedAccounts.id, id))).returning({ id: linkedAccounts.id }).all().length > 0;
}

/** Marks one active row the person owns as failing after the provider refused its secret (the linked-account counterpart of
 * gitConnections's markGitConnectionFailing): only an `active` row owned by personId changes, gaining lastCheckedAt and a new
 * hlc. True only when it changed, so a caller can fire a once-per-transition notification. Never reads or touches the secret. */
export function markAccountFailing(personId: string, id: string): boolean {
  const at = new Date().toISOString();
  return db.update(linkedAccounts)
    .set({ status: "failing", lastCheckedAt: at, updatedAt: at, hlc: nextHlc() })
    .where(and(eq(linkedAccounts.personId, personId), eq(linkedAccounts.id, id), eq(linkedAccounts.status, "active")))
    .returning({ id: linkedAccounts.id }).all().length > 0;
}

export function listAccounts(personId: string): LinkedAccountWire[] {
  // Newest first by created_at (the ids carry a random suffix, not a clock); id breaks same-millisecond ties stably.
  // A YouTube link has no mail or calendar verb, so it is not a LinkedAccount record on the wire; lib/youtubeAccount owns it.
  return db.select().from(linkedAccounts).where(eq(linkedAccounts.personId, personId)).all()
    .filter((row) => row.provider !== "youtube")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map(wire);
}

/** The only reader of the secret: the owner's own live row, and only for a verb it grants. Null for no row, another person's row,
 * a revoked or expired row, an empty secret, or an off verb. Never throws, so nothing here can leak the secret into a message. */
export function secretFor(actor: { id: string }, accountId: string, verb: LinkedAccountVerb): string | null {
  const row = db.select().from(linkedAccounts).where(and(eq(linkedAccounts.personId, actor.id), eq(linkedAccounts.id, accountId))).get();
  if (!row) return null;
  const status = statusOf(row);
  if (status === "revoked" || status === "expired") return null;
  if (!row.secretEncrypted) return null;
  if (!row.verbs.includes(verb)) return null;
  return decryptSecret(row.secretEncrypted);
}

/** The account Home reaches for when a turn names none: the oldest active row that grants the verb, or null. */
export function defaultAccountFor(personId: string, verb: LinkedAccountVerb): LinkedAccountWire | null {
  const rows = db.select().from(linkedAccounts).where(eq(linkedAccounts.personId, personId)).all()
    .filter((row) => statusOf(row) === "active" && row.verbs.includes(verb))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return rows[0] ? wire(rows[0]) : null;
}
