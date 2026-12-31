// PREP-49: the newest Codex limit reading, handed over by the adapter module so the send checks can read it without importing the adapter (an import cycle).
type Reading = (personId: string) => readonly { used_percent: number; resets_at: string | null }[] | null;
let reading: Reading = () => null;
export function setCodexReading(next: Reading): void { reading = next; }
export const lastCodexWindows: Reading = (personId) => reading(personId);
