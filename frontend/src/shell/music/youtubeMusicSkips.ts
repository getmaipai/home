export type SkipRange = { start_sec: number; end_sec: number };
export function skipAtTime(current: number, ranges: SkipRange[], done: Set<number>): number | null {
  const index = ranges.findIndex((range, i) => !done.has(i) && current >= range.start_sec && current < range.end_sec);
  if (index < 0) return null;
  done.add(index);
  return ranges[index]!.end_sec;
}
