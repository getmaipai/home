export interface Spend { modelCalls: number; minutes: number; pages: number }

const KEYS: (keyof Spend)[] = ["modelCalls", "minutes", "pages"];

// Returns the keys where used reached or passed the cap. A zero cap means no limit.
export function overSpendCap(used: Spend, cap: Spend): (keyof Spend)[] {
  return KEYS.filter((key) => cap[key] > 0 && used[key] >= cap[key]);
}

// Whole minutes between two timestamps, rounded up. Zero when the span is not positive.
export function minutesSpent(startMs: number, endMs: number): number {
  const elapsed = endMs - startMs;
  return elapsed > 0 ? Math.ceil(elapsed / 60_000) : 0;
}

// Adds b onto a without mutating a. Only finite positive additions count.
export function addSpend(a: Spend, b: Partial<Spend>): Spend {
  const next = { ...a };
  for (const key of KEYS) {
    const delta = b[key];
    if (typeof delta === "number" && Number.isFinite(delta) && delta > 0) {
      next[key] = a[key] + delta;
    }
  }
  return next;
}