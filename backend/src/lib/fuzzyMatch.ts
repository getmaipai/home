/** Shared, accent-insensitive spelling comparison for read-only lookups. */
export function foldFuzzyText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
}

/** True Damerau–Levenshtein distance (adjacent swaps count as one edit). */
export function damerauLevenshtein(left: string, right: string): number {
  const a = [...foldFuzzyText(left)];
  const b = [...foldFuzzyText(right)];
  const max = a.length + b.length;
  const d = Array.from({ length: a.length + 2 }, () => new Array<number>(b.length + 2).fill(0));
  d[0]![0] = max;
  for (let i = 0; i <= a.length; i++) { d[i + 1]![0] = max; d[i + 1]![1] = i; }
  for (let j = 0; j <= b.length; j++) { d[0]![j + 1] = max; d[1]![j + 1] = j; }
  const last = new Map<string, number>();
  for (let i = 1; i <= a.length; i++) {
    let db = 0;
    for (let j = 1; j <= b.length; j++) {
      const i1 = last.get(b[j - 1]!) ?? 0;
      const j1 = db;
      let cost = 1;
      if (a[i - 1] === b[j - 1]) { cost = 0; db = j; }
      d[i + 1]![j + 1] = Math.min(
        d[i]![j]! + cost,
        d[i + 1]![j]! + 1,
        d[i]![j + 1]! + 1,
        d[i1]![j1]! + (i - i1 - 1) + 1 + (j - j1 - 1),
      );
    }
    last.set(a[i - 1]!, i);
  }
  return d[a.length + 1]![b.length + 1]!;
}

export function typoAllowance(word: string): number {
  const length = [...foldFuzzyText(word)].length;
  return length < 4 ? 0 : length <= 8 ? 1 : 2;
}

export function fuzzyWordMatch(left: string, right: string, allowance = typoAllowance(left)): boolean {
  return damerauLevenshtein(left, right) <= allowance;
}

export function fuzzyWords(value: string): string[] {
  return foldFuzzyText(value).match(/[\p{L}\p{N}]+/gu) ?? [];
}
