// MEM-07: a forgotten fact stays forgotten. forgetByIds() (memory.ts)
// records what the forgotten fact leaves behind, and quiet extraction
// (memoryJudge.ts) drops a fact that matches it. Only the person asking again
// (the remember tool, command or page) saves it, and that clears the block.
//
// The block holds no readable text: a one-way hash of the normalized text, the
// stored vector, hashed content words and the hashed subject name. Per person,
// removed with the person (ON DELETE CASCADE) and with "forget everything".
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { memoryForgottenFacts, memoryEmbeddings } from "@/db/schema";

/** Same cosine bar the judge uses for "the same fact" (its near-duplicate band is 0.92; this is lower
 * because a restatement in other words scores lower, and a word and subject check backs it). */
export const FORGOTTEN_MIN_COSINE = 0.72;
/** The newest blocks kept per person; the oldest go first. */
const KEEP_PER_PERSON = 500;

const SKIP = new Set(["the", "and", "that", "this", "with", "for", "are", "was", "has", "have", "his", "her", "their", "its", "very", "really", "best", "like", "likes", "who", "not"]);

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);

function normalize(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Hashed content words with possessives folded; short and filler words skipped. */
function wordHashes(text: string): string[] {
  const words = (normalize(text).match(/[\p{L}\p{N}']+/gu) ?? []).map((w) => w.replace(/^'+/, "").replace(/'s$|'+$/, "")).filter((w) => w.length > 2 && !SKIP.has(w));
  return [...new Set(words)].map(hash);
}

const subjectKeyOf = (name: string | null | undefined): string | null => (name && name.trim() ? hash(normalize(name)) : null);

function toVector(buffer: Buffer): Float32Array {
  const aligned = new Uint8Array(buffer.length);
  aligned.set(buffer);
  return new Float32Array(aligned.buffer, 0, buffer.length / 4);
}

function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** Called by forgetByIds() BEFORE the record is wiped (its text and vector are still there). */
export function recordForgottenFact(personId: string, record: { id: string; text: string; subjectName?: string | null }): void {
  const stored = db.select().from(memoryEmbeddings).where(eq(memoryEmbeddings.memoryId, record.id)).get();
  recordForgottenText(personId, { text: record.text, subjectName: record.subjectName, space: stored?.space, dims: stored?.dims, preprocess: stored?.preprocess, vector: stored?.vector });
}

/** The block for text that never became a record (MEM-03: a discarded review item). */
export function recordForgottenText(personId: string, record: { text: string; subjectName?: string | null; space?: string | null; dims?: number | null; preprocess?: string | null; vector?: Buffer | null }): void {
  const now = new Date().toISOString();
  db.insert(memoryForgottenFacts).values({
    id: randomUUID(),
    personId,
    keyHash: hash(normalize(record.text)),
    space: record.space ?? null,
    dims: record.dims ?? null,
    preprocess: record.preprocess ?? null,
    vector: record.vector ?? null,
    wordHashes: JSON.stringify(wordHashes(record.text)),
    subjectKey: subjectKeyOf(record.subjectName),
    forgottenAt: now,
  }).run();
  const all = db.select({ id: memoryForgottenFacts.id }).from(memoryForgottenFacts).where(eq(memoryForgottenFacts.personId, personId)).orderBy(asc(memoryForgottenFacts.forgottenAt)).all();
  if (all.length > KEEP_PER_PERSON) db.delete(memoryForgottenFacts).where(inArray(memoryForgottenFacts.id, all.slice(0, all.length - KEEP_PER_PERSON).map((r) => r.id))).run();
}

export interface ForgottenProbe {
  personId: string;
  text: string;
  subjectName?: string | null;
  vector?: { vector: ArrayLike<number>; space: string; dims: number; preprocess: string };
}

/** True when this fact is one the person forgot: the exact normalized text, or
 * the same vector space with cosine at or above the bar, sharing a content
 * word, and the same subject when both name one. */
export function isForgottenFact(probe: ForgottenProbe): boolean {
  const rows = db.select().from(memoryForgottenFacts).where(eq(memoryForgottenFacts.personId, probe.personId)).all();
  if (rows.length === 0) return false;
  const key = hash(normalize(probe.text));
  const words = new Set(wordHashes(probe.text));
  const subject = subjectKeyOf(probe.subjectName);
  for (const row of rows) {
    if (row.keyHash === key) return true;
    if (!probe.vector || !row.vector || row.space !== probe.vector.space || row.dims !== probe.vector.dims || row.preprocess !== probe.vector.preprocess) continue;
    if (subject && row.subjectKey && subject !== row.subjectKey) continue;
    const theirs = JSON.parse(row.wordHashes) as string[];
    if (!theirs.some((w) => words.has(w))) continue;
    if (cosine(probe.vector.vector, toVector(row.vector)) >= FORGOTTEN_MIN_COSINE) return true;
  }
  return false;
}

/** The person asked for it again: clear the blocks it matches (the same
 * text, or at least two thirds of the content words shared both ways). */
export function clearForgottenFor(personId: string, text: string): number {
  const rows = db.select().from(memoryForgottenFacts).where(eq(memoryForgottenFacts.personId, personId)).all();
  if (rows.length === 0) return 0;
  const key = hash(normalize(text));
  const words = new Set(wordHashes(text));
  const gone = rows.filter((row) => {
    if (row.keyHash === key) return true;
    const theirs = JSON.parse(row.wordHashes) as string[];
    const shared = theirs.filter((w) => words.has(w)).length;
    return shared > 0 && shared / Math.max(theirs.length, words.size) >= 0.66;
  });
  if (gone.length > 0) db.delete(memoryForgottenFacts).where(and(eq(memoryForgottenFacts.personId, personId), inArray(memoryForgottenFacts.id, gone.map((r) => r.id)))).run();
  return gone.length;
}
