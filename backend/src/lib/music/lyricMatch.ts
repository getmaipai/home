const MAX_WORDS = 600;

/** Lowercase text, remove bracketed section tags and punctuation, then return its words. */
export function wordsOf(text: string): string[] {
  return text
    .replace(/\[[^\]\r\n]*\]/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'’\s]/gu, " ")
    .replace(/(?<![\p{L}\p{N}])[’']|[’'](?![\p{L}\p{N}])/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_WORDS);
}

function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; let j = 0; let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

function wordsMatch(a: string, b: string): boolean {
  return a === b || (a.length >= 5 && b.length >= 5 && oneEditApart(a, b));
}

/** Share of written lyric words found in order in the finished audio transcript. */
export function wordsHeardShare(lyrics: string, transcript: string): number {
  const wanted = wordsOf(lyrics);
  if (!wanted.length) return 1;
  const heard = wordsOf(transcript);
  if (!heard.length) return 0;

  // LCS with a single rolling row; orient the shorter side as the row width.
  const rows = wanted.length >= heard.length ? wanted : heard;
  const cols = wanted.length >= heard.length ? heard : wanted;
  let previous = new Uint16Array(cols.length + 1);
  let current = new Uint16Array(cols.length + 1);
  for (const rowWord of rows) {
    current[0] = 0;
    for (let j = 1; j <= cols.length; j++) {
      current[j] = wordsMatch(rowWord, cols[j - 1]!)
        ? previous[j - 1]! + 1
        : Math.max(previous[j]!, current[j - 1]!);
    }
    [previous, current] = [current, previous];
  }
  return previous[cols.length]! / wanted.length;
}

export function betterTake(a: { id: string; heard: number }, b: { id: string; heard: number }): string {
  return b.heard > a.heard ? b.id : a.id;
}

export function needsRetake(heard: number): boolean {
  return heard < 0.5;
}
