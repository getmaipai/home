// memory-r4 B1: a compound question ("What's my daughter's name and what's happening with her next fall?") embeds as one blurred
// vector that sits under the recall floor for both of its halves. Recall also runs on each clause, and a row keeps its best
// score. No model call: the split is on sentence marks and "and"; the extra embeds happen only for a compound question.
import type { RecallMatch } from "@/lib/memory";

const MIN_CLAUSE_WORDS = 3;
const MAX_CLAUSES = 3;

/** The clauses of a compound question, or [] when it is not compound (fewer than two clauses of three words or more). */
export function splitQueryClauses(utterance: string): string[] {
  const parts = utterance
    .split(/[?!.;]+|\s+(?:and|but|also|plus)\s+/i)
    .map((p) => p.trim())
    .filter((p) => p.split(/\s+/).filter(Boolean).length >= MIN_CLAUSE_WORDS);
  return parts.length >= 2 ? parts.slice(0, MAX_CLAUSES) : [];
}

/** One list from several recalls: each record once, at its best score, best first. */
export function mergeRecallMatches(lists: RecallMatch[][]): RecallMatch[] {
  const best = new Map<string, RecallMatch>();
  for (const match of lists.flat()) {
    const prior = best.get(match.record.id);
    if (!prior || match.score > prior.score) best.set(match.record.id, match);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 20);
}
