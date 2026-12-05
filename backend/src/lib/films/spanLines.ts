// A line longer than one shot can hold is spread over consecutive shots of the same speaker and framing, split at sentence or
// clause boundaries, each shot's seconds following its words at 0.4 s a word (2.5 words a second, the pace of a person talking).
// The clip ceiling comes from the engine profile (maxSecondsFor); the planner passes it in, never a constant.
const SECONDS_PER_WORD = 0.4;
const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** Splits text into the fewest parts of at most `maxWords` words, breaking after a sentence end first, then a comma or semicolon, then anywhere. */
export function splitSpoken(text: string, maxWords: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return [words.join(" ")];
  const parts = Math.ceil(words.length / maxWords);
  const target = Math.ceil(words.length / parts);
  const out: string[] = [];
  let start = 0;
  while (start < words.length) {
    const remainingParts = parts - out.length;
    if (remainingParts <= 1) { out.push(words.slice(start).join(" ")); break; }
    const ideal = Math.min(start + target, words.length - (remainingParts - 1));
    const lo = Math.max(start + 1, ideal - Math.floor(target / 3)), hi = Math.min(start + maxWords, ideal + Math.floor(target / 3), words.length - (remainingParts - 1));
    let cut = ideal;
    for (const test of [/[.!?]["')\]]*$/, /[,;:]["')\]]*$/]) {
      let best = -1;
      for (let i = lo; i <= hi; i++) if (test.test(words[i - 1]!) && (best < 0 || Math.abs(i - ideal) < Math.abs(best - ideal))) best = i;
      if (best > 0) { cut = best; break; }
    }
    out.push(words.slice(start, cut).join(" "));
    start = cut;
  }
  return out;
}

type SpanShot = { id?: string; seconds: number; line?: string; lines?: unknown; transition?: string };

/** Replaces each shot whose single line needs more seconds than `ceiling` with consecutive shots of the same framing, still and motion. */
export function spanLongLines<T extends SpanShot>(shots: T[], ceiling: number): T[] {
  const maxWords = Math.max(1, Math.floor(ceiling / SECONDS_PER_WORD));
  return shots.flatMap((shot) => {
    if (!shot.line || shot.lines || wordCount(shot.line) <= maxWords) return [shot];
    return splitSpoken(shot.line, maxWords).map((part, i) => ({
      ...shot,
      line: part,
      seconds: Math.max(1, Math.min(ceiling, Math.ceil(wordCount(part) * SECONDS_PER_WORD))),
      // Every shot of a film has its own id (the stored clips, stills and receipts are keyed by it): the first keeps the planned id, the rest get -2, -3.
      ...(shot.id && i > 0 ? { id: `${shot.id}-${i + 1}` } : {}),
      ...(i > 0 ? { transition: "cut" } : {}),
    }) as T);
  });
}
