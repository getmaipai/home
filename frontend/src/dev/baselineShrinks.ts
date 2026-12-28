export type BaselineValue = number | string | BaselineValue[] | { [key: string]: BaselineValue };

/** Return paths whose allowance grew. Arrays are compared as sets of entries. */
export function baselineGrowth(before: BaselineValue, after: BaselineValue, path = ""): string[] {
  if (typeof before === "number" && typeof after === "number") {
    return after > before ? [path || "<root>"] : [];
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const prior = new Set(before.map((entry) => JSON.stringify(entry)));
    return after.filter((entry) => !prior.has(JSON.stringify(entry))).map((entry) => `${path}[${JSON.stringify(entry)}]`);
  }
  if (isObject(before) && isObject(after)) {
    return Object.entries(after).flatMap(([key, value]) => {
      const nextPath = path ? `${path}.${key}` : key;
      if (!(key in before)) return [nextPath];
      const prior = before[key];
      return prior === undefined ? [nextPath] : baselineGrowth(prior, value, nextPath);
    });
  }
  return [];
}

/** A kit pin brings files Home could not have assessed before; their first entry is not a grown allowance. Entries for files already listed still count. */
export function withoutNewKitFiles(before: BaselineValue, after: BaselineValue): BaselineValue {
  if (!isObject(before) || !isObject(after) || before.kitTag === after.kitTag) return after;
  const { items: prior } = before;
  const { items: next } = after;
  if (!Array.isArray(prior) || !Array.isArray(next)) return after;
  const listed = new Set(prior.map((entry) => (isObject(entry) ? entry.file : entry)));
  return { ...after, items: next.filter((entry) => isObject(entry) && entry.file !== undefined && listed.has(entry.file)) };
}

function isObject(value: BaselineValue): value is { [key: string]: BaselineValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
