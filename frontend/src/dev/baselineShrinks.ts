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

function isObject(value: BaselineValue): value is { [key: string]: BaselineValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
