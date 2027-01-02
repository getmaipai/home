// UI-SPEED-03: what a Settings page looked like last time, so the next visit can keep the same room while Home answers and nothing that
// arrives late pushes the rows under the pointer. Layout facts only (how many warnings, which rows carried a second line, which
// capability ids were on): never a title, a value or anything a setting holds. Kept in this browser, per person.

export interface SettingsLayout {
  /** How many "Needs attention" rows were drawn, and which menu rows showed a summary line under their name. */
  attention?: { count: number; described: string[] };
  /** The capability ids that were on (`useSettingsCapabilities`), so capability-gated menu entries are there from the first paint. */
  capabilities?: string[];
}

const key = (personId: string) => `maipai:settings-layout:${personId}`;

export function readSettingsLayout(personId: string): SettingsLayout | undefined {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(key(personId));
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    return parsed && typeof parsed === "object" ? parsed as SettingsLayout : undefined;
  } catch { return undefined; }
}

/** Merge what is known now into what was remembered; a browser that blocks storage simply remembers nothing. */
export function rememberSettingsLayout(personId: string, change: SettingsLayout): void {
  try {
    const before = readSettingsLayout(personId) ?? {};
    const next = JSON.stringify({ ...before, ...change });
    if (next !== JSON.stringify(before)) localStorage.setItem(key(personId), next);
  } catch { /* storage blocked */ }
}
