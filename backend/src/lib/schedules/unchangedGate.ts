// AUTO-04: when a repeating scheduled turn says nothing new. No model is involved: the same normalized text, or a token overlap above 0.9.
import { createHash } from "node:crypto";

/** The overlap a new result must pass (strictly) to count as the same as the one already delivered. */
export const SIMILARITY_MIN = 0.9;
/** How much of the delivered text is kept per schedule. */
export const RESULT_TEXT_MAX = 4000;

export function normalizeResult(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** A short stable fingerprint of a result: 12 hex characters of the normalized text. */
export function resultHash(text: string): string {
  return createHash("sha256").update(normalizeResult(text)).digest("hex").slice(0, 12);
}

/** Shared words over the size of the larger word set, 0 to 1. */
export function tokenOverlap(a: string, b: string): number {
  const left = new Set(normalizeResult(a).split(" ").filter(Boolean));
  const right = new Set(normalizeResult(b).split(" ").filter(Boolean));
  const larger = Math.max(left.size, right.size);
  if (larger === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / larger;
}

/** True when `next` says materially what `previous` already said. No previous result, or no new text, is never unchanged. */
export function isMateriallyUnchanged(previous: string | null | undefined, next: string): boolean {
  if (!previous || !normalizeResult(previous) || !normalizeResult(next)) return false;
  return resultHash(previous) === resultHash(next) || tokenOverlap(previous, next) > SIMILARITY_MIN;
}
