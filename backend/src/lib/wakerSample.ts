// The waker sample (docs/design/voice-separation-2027-01-01.md, "Who joins the waker sample"): a few voice prints of the person who talks
// to a bot, used only to choose their words out of a busy room. One per bot, across calls, in memory only: never on disk, never logged, never
// named. It is dropped after SAMPLE_TTL_MS unused, when the bot is removed, when it stops listening all the time, and on every restart.
import { BUSY_ROOM } from "./busyRoomThresholds";
import { getDeviceSettingValue, onDeviceSettingWrite, onHouseholdSettingWrite } from "./settings";
import { DEVICE_AMBIENT_KEY, HOUSE_AMBIENT_ENABLED_KEY } from "@/settings/ambientKeys";

export type WakerSample = {
  /** The held prints as unit vectors, at most SAMPLE_ENOUGH. */
  vectors(now?: number): number[][];
  /** Whether a print is the voice already held. False when nothing is held. */
  matches(embedding: number[], now?: number): boolean;
  /** Takes a print in when nothing is held or it is the same voice; another voice neither joins nor replaces. */
  add(embedding: number[], now?: number): void;
  /** The sample was of use: it is kept another SAMPLE_TTL_MS. */
  touch(now?: number): void;
  /** What a separated turn made of it: SAMPLE_WEAK_RESET weak ones in a row, with no strong one between, drop the sample. */
  judged(strong: boolean, now?: number): void;
  clear(): void;
};

type Held = { vectors: number[][]; usedAt: number; /** Weak separated turns since the last strong one. */ weak: number };
const EDGE = 1e-9;

function unit(vector: number[]): number[] | null {
  if (!Array.isArray(vector) || vector.length === 0 || vector.some((n) => !Number.isFinite(n))) return null;
  const norm = Math.hypot(...vector);
  return norm > 0 ? vector.map((n) => n / norm) : null;
}

function same(vectors: number[][], vector: number[]): boolean {
  const first = vectors[0];
  if (!first || first.length !== vector.length) return false;
  const mean = unit(first.map((_, i) => vectors.reduce((sum, v) => sum + v[i]!, 0)));
  return !!mean && vector.reduce((dot, n, i) => dot + n * mean[i]!, 0) >= BUSY_ROOM.SAME_VOICE_MIN - EDGE;
}

function sampleIn(map: Map<string, Held>, key: string): WakerSample {
  const held = (now: number): Held | undefined => {
    for (const [id, entry] of map) if (now - entry.usedAt > BUSY_ROOM.SAMPLE_TTL_MS) map.delete(id);
    return map.get(key);
  };
  /** Moves this bot to the newest end, so the bound drops the one longest unused. */
  const keep = (entry: Held, now: number): void => {
    map.delete(key);
    if (map.size >= BUSY_ROOM.MAX_BOTS) map.delete(map.keys().next().value as string);
    entry.usedAt = now;
    map.set(key, entry);
  };
  return {
    vectors: (now = Date.now()) => (held(now)?.vectors ?? []).map((v) => [...v]),
    matches(embedding, now = Date.now()) {
      const vector = unit(embedding);
      const entry = held(now);
      return !!vector && !!entry && same(entry.vectors, vector);
    },
    add(embedding, now = Date.now()) {
      const vector = unit(embedding);
      if (!vector) return;
      const entry = held(now) ?? { vectors: [], usedAt: now, weak: 0 };
      if (entry.vectors.length > 0 && !same(entry.vectors, vector)) return;
      entry.vectors = [...entry.vectors, vector].slice(-BUSY_ROOM.SAMPLE_ENOUGH);
      keep(entry, now);
    },
    touch(now = Date.now()) { const entry = held(now); if (entry) keep(entry, now); },
    judged(strong, now = Date.now()) {
      const entry = held(now);
      if (!entry) return;
      entry.weak = strong ? 0 : entry.weak + 1;
      // The prints are probably not of the people who use this bot: start again from clean lines.
      if (entry.weak >= BUSY_ROOM.SAMPLE_WEAK_RESET) map.delete(key);
    },
    clear() { map.delete(key); },
  };
}

/** A sample of its own, not shared with any bot. */
export const makeWakerSample = (): WakerSample => sampleIn(new Map(), "own");

const bots = new Map<string, Held>();
export const wakerSampleFor = (deviceId: string, now = Date.now()): WakerSample => {
  const sample = sampleIn(bots, deviceId);
  sample.vectors(now); // drops what has gone unused too long
  return sample;
};
export function forgetWakerSample(deviceId: string): void { bots.delete(deviceId); }
export function __resetWakerSamplesForTests(): void { bots.clear(); }

onDeviceSettingWrite((deviceId, key) => { if (key === DEVICE_AMBIENT_KEY && getDeviceSettingValue(deviceId, key) !== "continual") forgetWakerSample(deviceId); });
onHouseholdSettingWrite((key, value) => { if (key === HOUSE_AMBIENT_ENABLED_KEY && value !== true) bots.clear(); });
