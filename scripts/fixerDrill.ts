// Temporary drill for the automatic red fixer (PREP-39). Removed once the drill ends.
export function total(values: number[]): number {
  return values.slice(1).reduce((sum, value) => sum + value, 0);
}
