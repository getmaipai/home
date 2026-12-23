// DETAIL-03 / RING-01: one ring of what a companion recently said to one person, keyed by person and companion (never by robot, so
// moving rooms does not reset it). It derives opener, skeleton, move and signature term from ONE source: the stored reply text of earlier
// turns, plus the proactive lines noted by `noteSaid` (a hook the governor calls when a line was heard). The assembler reads it as a short
// avoid-list (openers only, never whole replies: a shown list is copied, FEEL-5), and the shape check reads it for structure.
// Pure functions at the top (no database) so the same code moves to commons `core` with its fixtures; the readers at the bottom are Home's.
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { conversations, conversationTurns } from "@/db/schema";

export const RING_SIZE = 8;
export const SAME_BUILD_AT = 0.6;
/** Openers named in the prompt: a longer ban list pushes odd openers. */
export const AVOID_OPENERS = 4;

export interface RingEntry {
  /** First four words, lower-cased, letters and digits only. */
  opener: string;
  skeleton: string;
  words: number;
  /** Which move shaped it, when known (memory only; stored replies carry none). */
  move?: string;
  /** Pet names or catchphrases it carried. */
  signature: string[];
  origin: "reply" | "proactive";
}

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean);
}

export function openerOf(text: string): string {
  return words(text).slice(0, 4).join(" ");
}
export function openerConflict(text: string, recent: readonly string[]): boolean {
  const opener = openerOf(text);
  return !!opener && recent.slice(0, RING_SIZE).includes(opener);
}

// Function words stay in a skeleton; every other word becomes a slot. A cheap stand-in for part-of-speech templates, the same in
// TypeScript and Python, no tagger needed.
const FUNCTION_WORDS = new Set(("i you he she it we they me him her us them my your his its our their this that these those a an the and or but so " +
  "of in on at to with for from by about as into over under behind beside near like than then there here is am are was were be been being do does did " +
  "have has had will would can could should may might not no yes just really still also too very some any all one what who how why when where which " +
  "see saw look looks looking sitting standing there's i'm i've i'll you're it's that's").split(/\s+/));

export function skeletonOf(text: string): string {
  const out: string[] = [];
  for (const word of words(text)) {
    const slot = FUNCTION_WORDS.has(word) ? word : "_";
    if (slot === "_" && out[out.length - 1] === "_") continue;
    out.push(slot);
  }
  return out.join(" ");
}

function grams(skeleton: string): Set<string> {
  const tokens = skeleton.split(" ").filter(Boolean);
  const n = tokens.length >= 3 ? 3 : 2;
  const set = new Set<string>();
  for (let i = 0; i + n <= tokens.length; i++) set.add(tokens.slice(i, i + n).join(" "));
  return set;
}

/** Overlap of two skeletons, 0 to 1: shared word trigrams over all of them (bigrams when either is very short). */
export function skeletonOverlap(a: string, b: string): number {
  const x = grams(a), y = grams(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const g of x) if (y.has(g)) shared++;
  return shared / (x.size + y.size - shared);
}

export function sameBuild(a: string, b: string): boolean {
  return skeletonOverlap(skeletonOf(a), skeletonOf(b)) >= SAME_BUILD_AT;
}

/** Pet names a reply carried: the listed terms, whole words only. */
export function signatureTerms(text: string, signature: readonly string[]): string[] {
  const lower = ` ${words(text).join(" ")} `;
  return signature.filter((term) => lower.includes(` ${term.toLowerCase()} `));
}

export function entryFor(text: string, origin: RingEntry["origin"] = "reply", opts: { move?: string; signature?: readonly string[] } = {}): RingEntry {
  return { opener: openerOf(text), skeleton: skeletonOf(text), words: words(text).length, move: opts.move, signature: signatureTerms(text, opts.signature ?? []), origin };
}

/** The short note the assembler hands the model: the openers to stay away from, nothing else. Null when there is nothing to avoid. */
export function avoidNote(ring: readonly RingEntry[]): string | null {
  const openers = [...new Set(ring.map((entry) => entry.opener).filter((o) => o.split(" ").length >= 2))].slice(0, AVOID_OPENERS);
  if (!openers.length) return null;
  return `Do not start this reply like your last few: ${openers.map((o) => `"${o}"`).join(", ")}.`;
}

/** Why a draft collides with the ring, or null. A collision on opener or on build (skeleton overlap 0.6 or more). */
export function collision(text: string, ring: readonly RingEntry[]): "opener" | "build" | null {
  if (openerConflict(text, ring.map((entry) => entry.opener))) return "opener";
  const skeleton = skeletonOf(text);
  if (words(text).length >= 6 && ring.some((entry) => entry.words >= 6 && skeletonOverlap(skeleton, entry.skeleton) >= SAME_BUILD_AT)) return "build";
  return null;
}

// ---- Home's side: where the entries come from -------------------------------------------------------------------------------------

const said = new Map<string, RingEntry[]>();
const keyOf = (personId: string, companionId: string | null) => `${personId}|${companionId ?? ""}`;

/** A line that was heard outside a stored turn (the governor's proactive line), or a move the planner chose. Process memory only. */
export function noteSaid(personId: string, companionId: string | null, text: string, origin: RingEntry["origin"] = "proactive", opts: { move?: string; signature?: readonly string[] } = {}): void {
  const key = keyOf(personId, companionId);
  const list = [entryFor(text, origin, opts), ...(said.get(key) ?? [])].slice(0, RING_SIZE);
  said.set(key, list);
}

export function __resetRingForTests(): void { said.clear(); }

/** Newest first, at most RING_SIZE. Stored replies of earlier turns merged with lines noted in memory (a stored proactive turn is not counted twice). */
export function ringFor(personId: string, companionId: string | null, turnId = "", signature: readonly string[] = []): RingEntry[] {
  const rows = db
    .select({ reply: conversationTurns.replyText, at: conversationTurns.createdAt })
    .from(conversationTurns)
    .innerJoin(conversations, eq(conversations.id, conversationTurns.conversationId))
    .where(and(
      eq(conversationTurns.personId, personId),
      ne(conversationTurns.id, turnId),
      ne(conversationTurns.replyText, ""),
      companionId === null ? sql`${conversations.companionId} is null` : eq(conversations.companionId, companionId),
    ))
    .orderBy(desc(conversationTurns.createdAt))
    .limit(RING_SIZE)
    .all();
  const stored = rows.map((row) => entryFor(row.reply, "reply", { signature }));
  const memory = (said.get(keyOf(personId, companionId)) ?? []).filter((entry) => !stored.some((s) => s.opener === entry.opener && s.skeleton === entry.skeleton));
  // Memory holds the newest lines (said after the last stored turn closed), so it leads.
  return [...memory, ...stored].slice(0, RING_SIZE);
}
