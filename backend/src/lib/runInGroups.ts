import { parallelGroups } from "@/lib/parallelGroups";

export async function runInGroups<T, R>(
  items: readonly T[],
  isReadOnly: (item: T) => boolean,
  run: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const groups = parallelGroups(items.map((item) => ({ item, readOnly: isReadOnly(item) })));
  const results: PromiseSettledResult<R>[] = [];
  for (const group of groups) {
    const settled = await Promise.allSettled(group.map(async ({ item }) => run(item)));
    results.push(...settled);
  }
  return results;
}
