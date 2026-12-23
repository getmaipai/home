import { parallelGroups } from "@/lib/parallelGroups";

/** Runs `items` in order: neighboring read-only items together (at most `cap` at once), every other item alone.
 * Results come back in the items' own order, and one rejection never stops the others. */
export async function runInGroups<T, R>(
  items: readonly T[],
  isReadOnly: (item: T) => boolean,
  run: (item: T) => Promise<R>,
  cap = Number.POSITIVE_INFINITY,
): Promise<PromiseSettledResult<R>[]> {
  const groups = parallelGroups(items.map((item) => ({ item, readOnly: isReadOnly(item) })));
  const results: PromiseSettledResult<R>[] = [];
  const width = Math.max(1, Math.floor(cap));
  for (const group of groups) {
    const settled: PromiseSettledResult<R>[] = new Array(group.length);
    let next = 0;
    const worker = async () => {
      while (next < group.length) {
        const at = next++;
        try { settled[at] = { status: "fulfilled", value: await run(group[at]!.item) }; } catch (reason) { settled[at] = { status: "rejected", reason }; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(width, group.length) }, worker));
    results.push(...settled);
  }
  return results;
}
