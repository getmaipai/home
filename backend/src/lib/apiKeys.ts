// Personal bearer keys. Wire records use spec api-key; secret material stays here.
import crypto from "node:crypto";
import { isIP } from "node:net";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { apiKeys, people } from "@/db/schema";
import { hashApiKeySecret } from "@/lib/secret";
import { newApiKeyId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { mayUse } from "@/lib/filter/pass";
import { audienceBand, isChildBand, isGuestRole, isTeenBand } from "@/lib/audience";
import { isGrantActive, listGrants } from "@/lib/grants";
import { getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { canReadNotes } from "@/lib/notes/access";
import type { PersonRow } from "@/types";
import { isOwnerOrAdmin } from "@/lib/access";

/** `helper` (owner-approved 2026-12-16) opens only the computer helper channel; it is made by pairing (createHelperKey), never in Settings. */
export type ApiKeyScope = "turn" | "code" | "settings" | "diagnose" | "engine" | "perception" | "notes" | "helper";
export type KeyOrigin = { place: "home_network" | "away"; address: string };
type KeyRow = typeof apiKeys.$inferSelect;
const DAY = 86_400_000;
export const API_KEY_REFUSAL = "This key is not valid or its access has changed. Check its expiry and permissions in Settings, or make a new key.";
export const CreateApiKeyInput = z.object({
  name: z.string().trim().min(1).max(60),
  scopes: z.array(z.enum(["turn", "code", "settings", "diagnose", "engine", "perception", "notes"])).min(1).max(6).refine(s => new Set(s).size === s.length)
    // OPS-KEY-01, DIAG-KEY-01, SPLASH-KEY-01: a settings, diagnose or engine key does one thing, so it never shares a key with another scope.
    .refine(s => !(s.includes("settings") || s.includes("diagnose") || s.includes("engine") || s.includes("notes")) || s.length === 1),
  expires_in_days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]).default(90),
}).strict();

/** Classifies a peer address for "last used from". Anything that is not an IP literal is not recorded. */
export function keyOriginOf(address: string | undefined | null): KeyOrigin | undefined {
  if (!address) return undefined;
  const plain = address.replace(/^::ffff:/i, "");
  const kind = isIP(plain);
  if (!kind) return undefined;
  const p = plain.toLowerCase();
  const v4 = kind === 4 ? plain.split(".").map(Number) : [];
  const home = kind === 4
    ? v4[0] === 10 || v4[0] === 127 || (v4[0] === 169 && v4[1] === 254) || (v4[0] === 192 && v4[1] === 168) || (v4[0] === 172 && v4[1]! >= 16 && v4[1]! <= 31)
    : p === "::1" || p.startsWith("fc") || p.startsWith("fd") || p.startsWith("fe80:");
  return { place: home ? "home_network" : "away", address: plain };
}

export function constantTimeHashEqual(left: string, right: string): boolean {
  // All digests are fixed-size. Unknown ids still go through the same comparison.
  const a = Buffer.from(left, "hex"); const b = Buffer.from(right, "hex");
  return a.length === 32 && b.length === 32 && crypto.timingSafeEqual(a, b);
}

/** Four characters from inside the random part. The last base32 character carries only one bit, so it is left out. */
function hintOf(secret: string): string { return secret.slice(-5, -1); }
function usable(row: KeyRow): "revoked" | "expired" | null {
  if (row.revokedAt || row.status === "revoked") return "revoked";
  return Date.parse(row.expiresAt) <= Date.now() ? "expired" : null;
}
/** Why a person may not use a coding key right now. "ok" is the only admission; the rest name the plain reply the gateway gives. */
import { codingPausedByAdmin } from "@/lib/codingPause";

// Lazy: keeps this feature out of the core (docs/dev/core-boundary.md).
function missingCodingPiece(): string | null {
  const pieces = require("@/lib/stackCodingPieces") as typeof import("@/lib/stackCodingPieces");
  return pieces.missingCodingPiece();
}

export type CodeAdmission = "ok" | "not_allowed" | "keys_off" | "coding_off" | "coding_paused" | "piece_missing";
/** The person's controls read NOW, every call: nothing is cached on the key, so a key never widens after a controls change. */
export function codeAdmission(person: PersonRow): CodeAdmission {
  if (person.deletedAt || !person.enabled || person.memorializedAt || isGuestRole(person.role)) return "not_allowed";
  if (getHouseholdSettingValue("coding.enabled") !== true) return "coding_off";
  if (codingPausedByAdmin()) return "coding_paused";
  if (!mayUse(person, "code")) return "not_allowed"; // ACCESS-UI-01: the pass holds `use:code` (adult default, explicit allow, deny wins, timed grants)
  if (missingCodingPiece()) return "piece_missing"; // CODE-STACK-01 H1: the engine or model is not installed; keys are held suspended until it is.
  return getPersonSettingValue(person, "coding.person.api_keys") === true ? "ok" : "keys_off";
}
/** DIAG-KEY-01: a diagnose key is read-only but shows the hub's inner workings, so it has the same holders as a settings key. */
export const mayHoldDiagnoseKey = (person: PersonRow) => mayHoldSettingsKey(person);
/** The longest a diagnose key lives. */
export const DIAGNOSE_KEY_MAX_DAYS = 30;
/** SPLASH-KEY-01: an engine key switches the chat engine and nothing else, so it has the same holders as a settings key. */
export const mayHoldEngineKey = (person: PersonRow) => mayHoldSettingsKey(person);
/** The longest an engine key lives. */
export const ENGINE_KEY_MAX_DAYS = 30;
/** OPS-KEY-01: a settings key belongs to an owner or admin who is still enabled; it stops working the moment that stops being true. */
export function mayHoldSettingsKey(person: PersonRow): boolean {
  return !person.deletedAt && person.enabled && !person.memorializedAt && isOwnerOrAdmin(person);
}
/** The longest a settings key lives. It changes household behaviour, so it is short-lived. */
export const SETTINGS_KEY_MAX_DAYS = 90;
/** A person who is gone, disabled, memorialized or a guest past their stay holds no working key of any scope. */
function personMayHoldKeys(person: PersonRow): boolean {
  if (person.deletedAt || !person.enabled || person.memorializedAt) return false;
  if (isGuestRole(person.role) && person.guestExpiresAt && Date.parse(person.guestExpiresAt) <= Date.now()) return false;
  return true;
}
/** P2: the admin whose `use:code` grant lets this child or teen set up a computer; null when no grant in force names one who can still act. */
export function adultWhoAllowed(person: PersonRow): string | null {
  const now = new Date().toISOString();
  for (const grant of listGrants(person.id)) {
    if (grant.action !== "use:code" || grant.effect !== "allow" || !isGrantActive({ validFrom: grant.valid_from, validTo: grant.valid_to }, now)) continue;
    const by = db.select().from(people).where(eq(people.id, grant.granted_by_person_id)).get() as PersonRow | undefined;
    if (by && by.id !== person.id && mayHoldSettingsKey(by) && audienceBand(by) === "adult") return by.id;
  }
  return null;
}
/** A paired computer's key works only while its person may use Coding with keys. Coding off or paused is not a reason to unpair: runs are refused then. */
export function mayHoldHelperKey(person: PersonRow): boolean {
  // codeAdmission refuses a guest first, whatever else is set.
  return personMayHoldKeys(person) && codeAdmission(person) !== "not_allowed" && mayUse(person, "code") && getPersonSettingValue(person, "coding.person.api_keys") === true
    && (audienceBand(person) === "adult" || adultWhoAllowed(person) !== null);
}
/** HOME-08: a notes key is read-only and belongs to one adult. Read fresh on every call: it stops when the person's notes switch goes off or their role changes. */
export const mayHoldNotesKey = (person: PersonRow) => !isGuestRole(person.role) && audienceBand(person) === "adult" && canReadNotes({ id: person.id, role: person.role });
/** The longest a notes key lives. It reads private notes, so it is short-lived. */
export const NOTES_KEY_MAX_DAYS = 90;
function mayHoldKey(person: PersonRow, scope: ApiKeyScope): boolean {
  if (!personMayHoldKeys(person)) return false;
  if (scope === "settings") return mayHoldSettingsKey(person);
  if (scope === "diagnose") return mayHoldDiagnoseKey(person);
  if (scope === "engine") return mayHoldEngineKey(person);
  if (scope === "helper") return mayHoldHelperKey(person);
  if (scope === "perception") return !isGuestRole(person.role) && audienceBand(person) === "adult";
  if (scope === "notes") return mayHoldNotesKey(person);
  if (scope === "turn") return true; // Preserve the interim voice token's admission rules.
  return codeAdmission(person) === "ok";
}
function status(row: KeyRow, person: PersonRow): KeyRow["status"] {
  const dead = usable(row);
  if (dead) return dead;
  // The wire status shows suspended when any scope is held back; admission below checks only the scope asked for.
  return row.scopes.every(s => mayHoldKey(person, s)) ? "active" : "suspended";
}
function wire(row: KeyRow, person: PersonRow) {
  const currentStatus = status(row, person);
  const admission = row.scopes.includes("code") ? codeAdmission(person) : "ok";
  const suspendedReason = currentStatus !== "suspended" ? null : row.scopes.includes("settings") || row.scopes.includes("diagnose") || row.scopes.includes("engine") ? "Your account is no longer an owner or admin."
    : row.scopes.includes("notes") ? "Notes are turned off for you, or your account is no longer an adult's. Ask an admin to check your notes access."
    : admission === "coding_off" ? "Coding is turned off by an admin."
    : admission === "coding_paused" ? "An admin paused Coding."
      : admission === "piece_missing" ? missingCodingPiece() ?? "A Coding piece is missing."
        : admission === "keys_off" ? "An admin turned off API keys for your account."
          : admission === "not_allowed" ? "Your Coding access changed. Ask an admin to check it."
            : "Your key is not active.";
  return { id: row.id, person_id: row.personId, name: row.name, scopes: row.scopes as Exclude<ApiKeyScope, "helper">[], // helper keys never reach a wire list
    created_at: row.createdAt, expires_at: row.expiresAt, revoked_at: row.revokedAt,
    status: currentStatus, suspended_reason: suspendedReason, last_used_at: row.lastUsedAt, last_used_from: row.lastUsedFrom,
    limits: row.limits, hint: row.hint, provenance: row.provenance, hlc: row.hlc };
}
export function listApiKeys(person: PersonRow) {
  // A per-session coding key is internal: it is never listed or counted, and no one is ever shown it.
  // A paired computer's key is managed under Computers, not in this list.
  return db.select().from(apiKeys).where(and(eq(apiKeys.personId, person.id), isNull(apiKeys.sessionId))).all().filter(r => !r.scopes.includes("helper")).map(r => wire(r, person));
}
/** Explicit whitelist: administrative reads carry the short key hint, never a name or activity. */
export function listApiKeysForAdmin(person: PersonRow) {
  return listApiKeys(person).map(k => ({ id: k.id, person_id: k.person_id, scopes: k.scopes,
    status: k.status, created_at: k.created_at, expires_at: k.expires_at, revoked_at: k.revoked_at, hint: k.hint }));
}
function base32(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, buffer = 0, result = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; result += alphabet[(buffer >>> bits) & 31]; }
  }
  if (bits) result += alphabet[(buffer << (5 - bits)) & 31];
  return result;
}
export function createApiKey(person: PersonRow, input: z.input<typeof CreateApiKeyInput>, compatibility = false) {
  const body = CreateApiKeyInput.safeParse(input);
  if (!body.success) throw new Error("The key details are invalid. Use a name of 1 to 60 characters, turn, code, settings, diagnose or engine scopes, and 7, 30, 90 or 365 days.");
  const { name, scopes, expires_in_days: days } = body.data;
  if (scopes.includes("settings")) {
    if (!mayHoldSettingsKey(person)) throw new Error("Only an owner or admin can make a settings key. Sign in as an owner or admin and try again.");
    if (days > SETTINGS_KEY_MAX_DAYS) throw new Error("A settings key lasts at most 90 days. Choose 7, 30 or 90 days.");
  }
  if (scopes.includes("diagnose")) {
    if (!mayHoldDiagnoseKey(person)) throw new Error("Only an owner or admin can make a diagnostics key. Sign in as an owner or admin and try again.");
    if (days > DIAGNOSE_KEY_MAX_DAYS) throw new Error("A diagnostics key lasts at most 30 days. Choose 7 or 30 days.");
  }
  if (scopes.includes("engine")) {
    if (!mayHoldEngineKey(person)) throw new Error("Only an owner or admin can make a chat engine key. Sign in as an owner or admin and try again.");
    if (days > ENGINE_KEY_MAX_DAYS) throw new Error("A chat engine key lasts at most 30 days. Choose 7 or 30 days.");
  }
  if (scopes.includes("notes")) {
    if (!mayHoldNotesKey(person)) throw new Error("Only an adult with notes turned on can make a notes key. Ask an admin to check your notes access in Settings.");
    if (days > NOTES_KEY_MAX_DAYS) throw new Error("A notes key lasts at most 90 days. Choose 7, 30 or 90 days.");
  }
  if (scopes.includes("perception") && (isGuestRole(person.role) || audienceBand(person) !== "adult")) throw new Error("Only an adult can make a picture recognition key. Ask an adult in the household to make it.");
  if (!scopes.every(s => mayHoldKey(person, s))) throw new Error("Keys are not allowed with your current access. Ask an admin to check your Coding access in Settings.");
  // Design 3.7 rule 9: the minor limits (30 days, 3 keys) are coding limits. A voice (turn) key keeps the ordinary rules.
  const minor = isChildBand(person.role) || isTeenBand(person.role);
  const codeKey = scopes.includes("code");
  if (minor && codeKey && days > 30) throw new Error("A child's or teen's coding key lasts at most 30 days. Choose 7 or 30 days.");
  pruneLegacyApiKeyHashes();
  return db.transaction(() => {
    // Count suspended keys too, so turning Coding off cannot bypass the cap.
    const live = listApiKeys(person).filter(k => k.status !== "expired" && k.status !== "revoked");
    if (live.length >= 10 || (minor && codeKey && live.filter(k => k.scopes.includes("code")).length >= 3)) throw new Error("You have reached your key limit. Revoke a key before making another.");
    const id = newApiKeyId();
    const secret = `maipai_${id}_${base32(crypto.randomBytes(32))}`;
    const at = new Date().toISOString();
    const rpm = getHouseholdSettingValue("coding.requests_per_minute_per_key");
    const row = db.insert(apiKeys).values({ id, personId: person.id, name, scopes, createdAt: at,
      expiresAt: new Date(Date.now() + days * DAY).toISOString(), status: "active", hint: hintOf(secret),
      limits: { requests_per_minute: typeof rpm === "number" && Number.isInteger(rpm) && rpm > 0 ? rpm : 60 },
      secretHash: hashApiKeySecret(secret), compatibility, provenance: "Created in Settings", hlc: nextHlc(), updatedAt: at,
    }).returning().get();
    return { key: wire(row, person), secret };
  });
}
export function renameApiKey(personId: string, id: string, name: string): boolean {
  if (!name.trim() || name.trim().length > 60) throw new Error("The key name must have 1 to 60 characters. Enter a shorter name.");
  return db.update(apiKeys).set({ name: name.trim(), updatedAt: new Date().toISOString(), hlc: nextHlc() })
    .where(and(eq(apiKeys.personId, personId), eq(apiKeys.id, id))).returning({ id: apiKeys.id }).all().length > 0;
}
export function revokeApiKey(personId: string, id: string): boolean {
  const at = new Date().toISOString();
  return db.update(apiKeys).set({ revokedAt: at, status: "revoked", legacyHash: null, updatedAt: at, hlc: nextHlc() })
    .where(and(eq(apiKeys.personId, personId), eq(apiKeys.id, id))).returning({ id: apiKeys.id }).all().length > 0;
}
/** What a bearer secret resolved to. `invalid` covers every case where the secret itself does not open a key (unknown, wrong, expired, revoked, wrong scope), so
 * those cannot be told apart; the other refusals are only reachable by someone holding a real secret. */
export type ApiKeyOutcome =
  | { ok: true; person: PersonRow; key: { id: string; limits: KeyRow["limits"]; sessionId: string | null; tier: KeyRow["tier"] } }
  | { ok: false; reason: "invalid" | Exclude<CodeAdmission, "ok"> };
export function resolveApiKeyOutcome(secret: string, scope: ApiKeyScope, origin?: KeyOrigin): ApiKeyOutcome {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (secret.length > 256) return invalid;
  const digest = hashApiKeySecret(secret);
  const match = /^maipai_(key_[a-z0-9]{6,})_[A-Z2-7]{52}$/.exec(secret);
  let row: KeyRow | undefined;
  let legacy = false;
  if (match) row = db.select().from(apiKeys).where(eq(apiKeys.id, match[1]!)).get();
  else if (/^maipai_[a-f0-9]{64}$/.test(secret)) {
    // Old credentials have no id. After upgrade only the peppered digest is searchable.
    row = db.select().from(apiKeys).where(and(eq(apiKeys.legacyFormat, true), eq(apiKeys.secretHash, digest))).get();
    if (!row) {
      const oldDigest = crypto.createHash("sha256").update(secret).digest("hex");
      row = db.select().from(apiKeys).where(and(eq(apiKeys.legacyFormat, true), eq(apiKeys.legacyHash, oldDigest))).get();
      legacy = !!row && constantTimeHashEqual(oldDigest, row.legacyHash!);
    }
  }
  const valid = constantTimeHashEqual(digest, row?.secretHash ?? "0".repeat(64));
  if (!row || (!valid && !legacy)) return invalid;
  const person = db.select().from(people).where(eq(people.id, row.personId)).get() as PersonRow | undefined;
  if (!person || !personMayHoldKeys(person) || !row.scopes.includes(scope) || usable(row)) return invalid;
  if (scope === "code") {
    // A session key follows the app's admission (Coding on, not paused, `use:code`), not the person's API-key toggle: it is not a key they hold.
    const admission = codeAdmission(person);
    if (admission !== "ok" && !(row.sessionId && admission === "keys_off")) return { ok: false, reason: admission };
  }
  // OPS-KEY-01: read fresh on every call, so a person who stops being an owner or admin loses the key at once.
  if (scope === "settings" && !mayHoldSettingsKey(person)) return invalid;
  if (scope === "diagnose" && !mayHoldDiagnoseKey(person)) return invalid;
  if (scope === "engine" && !mayHoldEngineKey(person)) return invalid;
  if (scope === "helper" && !mayHoldHelperKey(person)) return invalid;
  if (scope === "notes" && !mayHoldNotesKey(person)) return invalid;
  const at = new Date().toISOString();
  if (legacy || !row.lastUsedAt || Date.now() - Date.parse(row.lastUsedAt) >= 60_000) {
    db.update(apiKeys).set({ lastUsedAt: at, ...(origin ? { lastUsedFrom: origin } : {}),
      ...(legacy ? { secretHash: digest, legacyHash: null, hint: hintOf(secret) } : {}), updatedAt: at, hlc: nextHlc(),
    }).where(eq(apiKeys.id, row.id)).run();
  }
  return { ok: true, person, key: { id: row.id, limits: row.limits, sessionId: row.sessionId, tier: row.tier } };
}
/** The same admission again for a key already accepted, read fresh: a request that waited in a queue is checked before it is sent on. `role` is the role it was accepted with. */
export function recheckCodeKey(keyId: string, role: string): "ok" | "invalid" | Exclude<CodeAdmission, "ok"> {
  const row = db.select().from(apiKeys).where(eq(apiKeys.id, keyId)).get();
  if (!row || usable(row) || !row.scopes.includes("code")) return "invalid";
  const person = db.select().from(people).where(eq(people.id, row.personId)).get() as PersonRow | undefined;
  if (!person || person.deletedAt) return "invalid";
  if (person.role !== role) return "not_allowed";
  const admission = codeAdmission(person);
  return row.sessionId && admission === "keys_off" ? "ok" : admission;
}

/** The longest a per-session key lives, whatever the caller asks: a turn's wall-clock budget plus a margin, never more than this. */
export const SESSION_KEY_MAX_MS = 6 * 60 * 60_000;
/**
 * CODE-KEYS (slice four): a short-lived `code` key bound to one Code session and its owner, minted for one turn and handed only to the sandbox workload.
 * One live key per session (an older one is revoked first). It never appears in a list, a log, a transcript or a response: the caller gets the secret once.
 * It ends with the turn (`revokeSessionKeys`), when the session stops or is deleted, at its expiry, and the moment the person loses Coding access.
 */
export function createSessionKey(person: PersonRow, sessionId: string, lifetimeMs: number, tier: "standard" | "boost" | "max" = "standard"): string {
  if (!personMayHoldKeys(person)) throw new Error("Keys are not allowed with your current access. Ask an admin to check your Coding access in Settings.");
  const admission = codeAdmission(person);
  if (admission !== "ok" && admission !== "keys_off") throw new Error("Coding is not available to you right now. Ask an admin to check your Coding access in Settings.");
  return db.transaction(() => {
    revokeSessionKeys(sessionId);
    const id = newApiKeyId();
    const secret = `maipai_${id}_${base32(crypto.randomBytes(32))}`;
    const at = new Date().toISOString();
    const rpm = getHouseholdSettingValue("coding.requests_per_minute_per_key");
    db.insert(apiKeys).values({ id, personId: person.id, sessionId, tier, name: "Code session", scopes: ["code"], createdAt: at,
      expiresAt: new Date(Date.now() + Math.max(60_000, Math.min(lifetimeMs, SESSION_KEY_MAX_MS))).toISOString(), status: "active", hint: "session",
      limits: { requests_per_minute: typeof rpm === "number" && Number.isInteger(rpm) && rpm > 0 ? Math.max(rpm, 600) : 600 },
      secretHash: hashApiKeySecret(secret), compatibility: false, provenance: "Made for one Code session turn", hlc: nextHlc(), updatedAt: at }).run();
    return secret;
  });
}
/** The key a computer gets when it is paired: scope `helper` only, hash stored, the secret returned once. */
export function createHelperKey(person: PersonRow, name: string): { keyId: string; secret: string } {
  if (codeAdmission(person) !== "ok") throw new Error("Coding is not available to you right now. Ask an admin to check your Coding access in Settings.");
  const days = audienceBand(person) === "adult" ? 365 : 30;
  const id = newApiKeyId();
  const secret = `maipai_${id}_${base32(crypto.randomBytes(32))}`;
  const at = new Date().toISOString();
  db.insert(apiKeys).values({ id, personId: person.id, name, scopes: ["helper"], createdAt: at, expiresAt: new Date(Date.now() + days * DAY).toISOString(), status: "active",
    hint: hintOf(secret), limits: { requests_per_minute: 60 }, secretHash: hashApiKeySecret(secret), compatibility: false, provenance: "Made by pairing a computer", hlc: nextHlc(), updatedAt: at }).run();
  return { keyId: id, secret };
}
/** Ends every live key of a session. Returns how many (a count; the log never names a key). */
export function revokeSessionKeys(sessionId: string): number {
  const at = new Date().toISOString();
  return db.update(apiKeys).set({ revokedAt: at, status: "revoked", updatedAt: at, hlc: nextHlc() })
    .where(and(eq(apiKeys.sessionId, sessionId), isNull(apiKeys.revokedAt))).returning({ id: apiKeys.id }).all().length;
}
/** CODE-SAFE-01: the kill switch ends every per-session key at once, whatever session it belongs to. */
export function revokeAllSessionKeys(): number {
  const at = new Date().toISOString();
  return db.update(apiKeys).set({ revokedAt: at, status: "revoked", updatedAt: at, hlc: nextHlc() })
    .where(and(isNotNull(apiKeys.sessionId), isNull(apiKeys.revokedAt))).returning({ id: apiKeys.id }).all().length;
}
export function resolveApiKey(secret: string, scope: ApiKeyScope, origin?: KeyOrigin): PersonRow | null {
  const outcome = resolveApiKeyOutcome(secret, scope, origin);
  return outcome.ok ? outcome.person : null;
}
/** Compatibility endpoints rotate only the former single voice token, not named keys. It keeps the old 365-day lifetime for everyone. */
export function issueApiToken(personId: string): string {
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow;
  return db.transaction(() => {
    revokeApiToken(personId);
    return createApiKey(person, { name: "Voice and Home Assistant", scopes: ["turn"],
      expires_in_days: 365 }, true).secret;
  });
}
export function revokeApiToken(personId: string): void {
  for (const row of db.select().from(apiKeys).where(and(eq(apiKeys.personId, personId), eq(apiKeys.compatibility, true))).all()) revokeApiKey(personId, row.id);
}
/** Lazily erase unpeppered transition digests after their 90-day window. */
export function pruneLegacyApiKeyHashes(): void {
  const now = Date.now();
  for (const row of db.select().from(apiKeys).where(isNotNull(apiKeys.legacyHash)).all()) {
    if (Date.parse(row.expiresAt) <= now) db.update(apiKeys).set({ legacyHash: null, updatedAt: new Date(now).toISOString(), hlc: nextHlc() }).where(eq(apiKeys.id, row.id)).run();
  }
}
/** Ends every key a person holds: the person is deleted, memorialised or otherwise loses access altogether. */
export function revokeAllApiKeys(personId: string): void {
  const at = new Date().toISOString();
  db.update(apiKeys).set({ revokedAt: at, status: "revoked", legacyHash: null, updatedAt: at, hlc: nextHlc() })
    .where(and(eq(apiKeys.personId, personId), isNull(apiKeys.revokedAt))).run();
}
