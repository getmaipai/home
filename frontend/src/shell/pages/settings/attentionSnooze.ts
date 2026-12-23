// A per-browser 24 hour hide for the one calm Overview card that may be put off
// (the off-machine backup reminder). Same class of preference as
// railCollapsePreference.ts: never a household setting, localStorage can throw.
const KEY = "maipai.settings.attention-snoozed";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Only these card ids offer "Hide for a day"; repairs and setup rows never do. */
export const SNOOZABLE_ATTENTION_IDS = new Set(["backup-offmachine"]);

function read(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, number>; } catch { return {}; }
}
export function isAttentionSnoozed(id: string, now = Date.now()): boolean {
  const until = read()[id];
  return typeof until === "number" && until > now;
}
export function snoozeAttention(id: string, now = Date.now()): void {
  try { localStorage.setItem(KEY, JSON.stringify({ ...read(), [id]: now + DAY_MS })); } catch { /* a private window just shows the card again */ }
}
