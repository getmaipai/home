// PREP-49: the limit readings Home already holds, handed over by the modules that keep them so the send checks can read them without importing those
// modules (both would join the turn pipeline's import cycle). Nothing registered reads as "no reading", which never refuses.
type Window = { used_percent: number; resets_at: string | null };
type Codex = (personId: string) => readonly Window[] | null;
type Stored = (personId: string) => { codex?: { windows: readonly Window[] } | null; claude_code?: { five_hour?: Window | null; seven_day?: Window | null } | null };
let codex: Codex = () => null;
let stored: Stored = () => ({});
export function setCodexReading(next: Codex): void { codex = next; }
export function setStoredLimits(next: Stored): void { stored = next; }
export const lastCodexWindows: Codex = (personId) => codex(personId);
export const storedLimits: Stored = (personId) => stored(personId);
