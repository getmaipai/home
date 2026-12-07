// T3 (memory recall's keyword leg): the rare-exact-term rule recall() uses
// to keep a row its cosine floor would otherwise drop. A product name, a
// model number or a nickname shared word-for-word with the question is
// real evidence even when a long sentence dilutes the cosine under the
// floor; a word half the household talks about is not. Pure string work
// over word sets the caller already tokenized with lib/text.ts, so
// recall() stays the only place that touches the database.
//
// Rarity is the whole rule: a term may appear in at most max(2, 10 percent)
// of the rows handed in. The floor of 2 lets a pair of related records
// share a term without disqualifying it, and the percentage keeps a common
// household word from qualifying once it really is common.
export interface LexicalRow {
  id: string;
  words: Set<string>;
}

/** Fewest characters a shared term may have to count. Below this a "rare"
 * hit is almost always a fragment or a typo coincidence ("the", "20"), not
 * the exact product name or nickname the rule exists to catch. */
const MIN_TERM_LENGTH = 4;

/** The most rows a term may appear in and still count as rare: at least 2,
 * otherwise 10 percent of the rows handed in, whichever is larger. */
/** memory-r2 D4: rarity is measured against the person's own rows, and in a small store any word in one or two rows looks
 * rare ("babysit" pulled a child's allergy into an unrelated question). Below this many rows nothing is rare. */
const MIN_ROWS_FOR_RARITY = 20;

function maxRowsForRareTerm(totalRows: number): number {
  return Math.max(2, Math.ceil(totalRows * 0.1));
}

/** Rows whose text shares at least one rare exact term with the query,
 * mapped id -> how many such terms it shares (the count a caller may rank
 * by; recall() only asks whether the row is named at all).
 *
 * `queryWords` and each row's `words` come from lib/text.ts's tokenize(),
 * so stopwords and one-character noise are already gone; `ignore` holds the
 * words of every entity name the query matched, which never count on their
 * own (MEM-AUDIT-03: naming a known person is not a topic).
 *
 * A corpus too small to measure rarity against disqualifies everything:
 * with no more rows than the ceiling itself every shared term clears it,
 * and the rule degenerates into the plain keyword overlap the cosine floor
 * replaced (memory.ts's step-5 contract, tested there: a record sharing
 * "house"/"key" with a non-matching vector stays out). */
export function rareTermMatches(queryWords: Set<string>, rows: LexicalRow[], ignore: Set<string>): Map<string, number> {
  const matches = new Map<string, number>();
  const ceiling = maxRowsForRareTerm(rows.length);
  if (queryWords.size === 0 || rows.length < MIN_ROWS_FOR_RARITY || rows.length <= ceiling) return matches;

  // How many of the rows in hand each query term appears in: one pass over
  // the rows. Each row's `words` is a set, so a term repeated inside one
  // row's text is already counted once, and one row is one row.
  const rowsContaining = new Map<string, number>();
  for (const row of rows) {
    for (const word of row.words) {
      if (!queryWords.has(word)) continue;
      rowsContaining.set(word, (rowsContaining.get(word) ?? 0) + 1);
    }
  }

  for (const row of rows) {
    let shared = 0;
    for (const word of row.words) {
      if (!queryWords.has(word) || ignore.has(word)) continue;
      if (word.length < MIN_TERM_LENGTH) continue;
      if ((rowsContaining.get(word) ?? 0) > ceiling) continue;
      shared++;
    }
    if (shared > 0) matches.set(row.id, shared);
  }
  return matches;
}
