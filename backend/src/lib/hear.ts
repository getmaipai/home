import { SOUND_CLASSES } from "@maipai/spec/sound/ts/soundEvents.js";

export type HearEvent = { class: string; tier: "E" | "N" | "A" };
export type HearState = Record<string, { previous: boolean; lastFiredAt: number; touchedAt: number }>;
const classes = new Map<string, (typeof SOUND_CLASSES.classes)[number]>(SOUND_CLASSES.classes.map((entry) => [entry.id, entry]));
const MAX_AGE_MS = 10 * 60_000;
const MAX_ENTRIES = 512;
export function createHearState(): HearState { return {}; }
export function decideSoundEvent(windowEvents: Array<{ class: string; score: number }>, state: HearState, now: number, deviceId = "default"): { event: HearEvent | null; state: HearState } {
  const next: HearState = {};
  for (const [key, entry] of Object.entries(state)) if (now - entry.touchedAt < MAX_AGE_MS) next[key] = { ...entry, previous: false };
  const present = new Set(windowEvents.map((event) => event.class).filter((id) => classes.has(id)));
  let fired: HearEvent | null = null;
  for (const id of present) {
    const spec = classes.get(id)!;
    const key = `${deviceId}:${id}`;
    const old = state[key] && now - state[key].touchedAt < MAX_AGE_MS ? state[key] : undefined;
    if (old?.previous && now - old.lastFiredAt >= SOUND_CLASSES.debounce_seconds[spec.tier] * 1000) {
      fired ??= { class: id, tier: spec.tier };
      next[key] = { previous: true, lastFiredAt: now, touchedAt: now };
    } else {
      next[key] = { previous: true, lastFiredAt: old?.lastFiredAt ?? Number.NEGATIVE_INFINITY, touchedAt: now };
    }
  }
  const bounded = Object.fromEntries(Object.entries(next).sort((a, b) => b[1].touchedAt - a[1].touchedAt).slice(0, MAX_ENTRIES));
  return { event: fired, state: bounded };
}
