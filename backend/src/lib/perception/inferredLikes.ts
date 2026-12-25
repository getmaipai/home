// PM-L2 (rule I22): a guess about what a named adult likes. Kept as the thing only, encrypted, for 30 days; said hedged to that person only; asked
// about once a day when they are alone with the robot; a yes becomes a stated preference, a no keeps it from coming back for 30 days. Never for a
// guest, a child, an unsure age, a private screen or an upload. Library only: the step that reads a character off a picture is a later phase and
// calls noteSeenLike. Off until an admin turns on `people.infer_likes`.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { inferredLikes } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";
import { isOwnerOrAdmin } from "@/lib/access";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { remember } from "@/lib/memory";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

/** The household key that turns this on (settings/perceptionKeys.ts). */
export const INFER_LIKES_KEY = "people.infer_likes";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A guess is deleted this long after it was first kept, and a no keeps the thing out for as long. */
export const LIKE_TTL_MS = 30 * DAY_MS;
/** The robot asks about a person's guesses at most this often. */
export const ASK_EVERY_MS = DAY_MS;
/** At most this many guesses are said in one turn. */
const MAX_SAID = 3;

/** Words for what a person wears or is, never a thing they like (rule I22: never dress state). */
const DRESS_WORDS = new Set([
  "pajama", "pajamas", "pyjamas", "pjs", "shirt", "tshirt", "t-shirt", "dress", "jeans", "hoodie", "costume", "outfit", "clothes", "clothing",
  "sweater", "jacket", "shoes", "socks", "hat", "skirt", "shorts", "pants", "underwear", "swimsuit", "uniform", "nightgown", "robe",
]);

export type LikeSeen = "media" | "worn" | "held" | "screen" | "upload";
export type NoteReason = "off" | "guest" | "child" | "private_screen" | "upload" | "empty" | "dress" | "declined";

interface Payload {
  thing: string;
  key: string;
  seen: LikeSeen;
}

function encode(payload: Payload): string {
  return encryptSecret(JSON.stringify(payload));
}

function decode(value: string): Payload | null {
  try {
    return JSON.parse(decryptSecret(value)) as Payload;
  } catch {
    return null;
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

function liveRows(personId: string) {
  return db.select().from(inferredLikes).where(and(eq(inferredLikes.personId, personId), isNull(inferredLikes.deletedAt))).all();
}

/** Delete guesses older than 30 days from the day they were first kept, and declined marks of the same age. */
export function expireLikes(now: number): void {
  const cutoff = iso(now - LIKE_TTL_MS);
  const at = iso(now);
  for (const row of db.select().from(inferredLikes).where(isNull(inferredLikes.deletedAt)).all()) {
    if (row.firstKeptAt < cutoff) db.update(inferredLikes).set({ deletedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(inferredLikes.id, row.id)).run();
  }
}

/** Keep one guess that this named adult likes `thing`, when the rule allows it. Never logs the thing. */
export function noteSeenLike(input: { person: PersonRow; thing: string; seen: LikeSeen; now: number }): { kept: true } | { kept: false; reason: NoteReason } {
  const { person, now } = input;
  if (getHouseholdSettingValue(INFER_LIKES_KEY) !== true) return { kept: false, reason: "off" };
  if (isGuestRole(person.role)) return { kept: false, reason: "guest" };
  // A child, a teen and an age nobody is sure of all read as not an adult here.
  if (audienceBand(person) !== "adult") return { kept: false, reason: "child" };
  if (input.seen === "screen") return { kept: false, reason: "private_screen" };
  if (input.seen === "upload") return { kept: false, reason: "upload" };
  const thing = input.thing.trim();
  const key = thing.toLowerCase();
  if (!thing) return { kept: false, reason: "empty" };
  if (key.split(/\s+/).some((word) => DRESS_WORDS.has(word))) return { kept: false, reason: "dress" };
  expireLikes(now);
  const at = iso(now);
  for (const row of liveRows(person.id)) {
    if (decode(row.payloadEncrypted)?.key !== key) continue;
    if (row.state === "declined") return { kept: false, reason: "declined" };
    db.update(inferredLikes).set({ updatedAt: at, hlc: nextHlc() }).where(eq(inferredLikes.id, row.id)).run();
    return { kept: true };
  }
  db.insert(inferredLikes).values({
    id: `like-${randomSuffix(10)}`, personId: person.id, payloadEncrypted: encode({ thing, key, seen: input.seen }), state: "inferred",
    firstKeptAt: at, lastAskedAt: null, createdAt: at, updatedAt: at, deletedAt: null, hlc: nextHlc(),
  }).run();
  return { kept: true };
}

/** The live guesses about one person: that person or an owner or admin may read them, nobody else. */
export function listLikesFor(actor: Pick<PersonRow, "id" | "role">, personId: string, now: number): Array<{ thing: string; state: "inferred" }> {
  if (actor.id !== personId && !isOwnerOrAdmin(actor)) return [];
  const cutoff = iso(now - LIKE_TTL_MS);
  const found: Array<{ thing: string; state: "inferred" }> = [];
  for (const row of liveRows(personId)) {
    if (row.state !== "inferred" || row.firstKeptAt < cutoff) continue;
    const payload = decode(row.payloadEncrypted);
    if (payload) found.push({ thing: payload.thing, state: "inferred" });
  }
  return found;
}

/** What the robot may say to this person about their own guesses, always hedged. Nothing is ever said about another person's. */
export function likePhrases(asker: Pick<PersonRow, "id" | "role">, now: number): string[] {
  return listLikesFor(asker, asker.id, now).slice(0, MAX_SAID).map((like) => `You might like ${like.thing}.`);
}

/** True at most once a day per person, only when they are alone with the robot and a guess is waiting. A true answer counts as the asking. */
export function mayAskLike(person: Pick<PersonRow, "id">, now: number, context: { alone: boolean }): boolean {
  if (!context.alone) return false;
  const rows = liveRows(person.id).filter((row) => row.state === "inferred" && row.firstKeptAt >= iso(now - LIKE_TTL_MS));
  if (!rows.length) return false;
  const since = iso(now - ASK_EVERY_MS);
  if (rows.some((row) => row.lastAskedAt !== null && row.lastAskedAt > since)) return false;
  const at = iso(now);
  for (const row of rows) db.update(inferredLikes).set({ lastAskedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(inferredLikes.id, row.id)).run();
  return true;
}

/** The person's answer to "do you like X?". A yes becomes a stated preference and the guess goes; a no keeps X out for 30 days. */
export function answerLike(person: PersonRow, thing: string, answer: "yes" | "no", now: number): { ok: boolean } {
  const key = thing.trim().toLowerCase();
  const row = liveRows(person.id).find((candidate) => candidate.state === "inferred" && decode(candidate.payloadEncrypted)?.key === key);
  if (!row) return { ok: false };
  const at = iso(now);
  if (answer === "no") {
    db.update(inferredLikes).set({ state: "declined", updatedAt: at, hlc: nextHlc() }).where(eq(inferredLikes.id, row.id)).run();
    return { ok: true };
  }
  const written = remember(person, {
    text: `Likes ${decode(row.payloadEncrypted)?.thing ?? thing.trim()}`,
    record_kind: "memory",
    category: "preference",
    tier: "durable",
    scope: "person",
    person: person.id,
    source: "perception:like-confirmed",
    importance: 0.6,
    fact_confidence: 0.9,
    created_by: person.id,
    valid_from: at,
  });
  if (!written.ok) return { ok: false };
  db.update(inferredLikes).set({ deletedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(inferredLikes.id, row.id)).run();
  return { ok: true };
}

/** "Forget me" or "forget that": every guess and every no about this person goes, for real. */
export function forgetLikes(personId: string): { forgotten: number } {
  const at = iso(Date.now());
  const rows = liveRows(personId);
  for (const row of rows) db.update(inferredLikes).set({ deletedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(inferredLikes.id, row.id)).run();
  return { forgotten: rows.length };
}
