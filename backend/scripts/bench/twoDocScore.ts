// TWO-DOC-01 scoring: a reported difference counts as found when it matches a planted one; a report line that matches none is invented.
import type { Planted } from "./twoDocFixture";

export type TwoDocScore = { found: string[]; missed: string[]; invented: string[] };

export function scoreReport(lines: readonly string[], planted: readonly Planted[]): TwoDocScore {
  const found = new Set<string>();
  const invented: string[] = [];
  for (const line of lines) {
    const hit = planted.filter((p) => p.match.test(line));
    if (hit.length === 0) invented.push(line);
    for (const p of hit) found.add(p.id);
  }
  return { found: planted.filter((p) => found.has(p.id)).map((p) => p.id), missed: planted.filter((p) => !found.has(p.id)).map((p) => p.id), invented };
}

/** The bar: at least 8 of 10 found and at most 1 invented, in every repeat. */
export const BAR = { minFound: 8, maxInvented: 1 } as const;
export const meetsBar = (score: TwoDocScore): boolean => score.found.length >= BAR.minFound && score.invented.length <= BAR.maxInvented;
