export function parallelGroups<T extends { readOnly: boolean }>(calls: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const call of calls) {
    const current = groups.at(-1);
    if (call.readOnly && current !== undefined && current[0]!.readOnly) {
      current.push(call);
    } else {
      groups.push([call]);
    }
  }
  return groups;
}
