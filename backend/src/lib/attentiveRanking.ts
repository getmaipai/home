// ATTENTIVE-03, rule A5: what a heard sound is worth to a robot that is listening on purpose.
//
// Pure code: no database, no clock, no imports. It takes the sounds a hub noticed and says which one a robot should
// look at, whether it may also wake, and why. Nothing here stores a class, a score or a bearing; the caller decides
// what to keep (rule A1).

/** Why a robot moved. Safety first, then speech, then someone at a door. */
export type AttentiveReason = "safety" | "speech" | "door";

/** One sound as the ranking sees it: what it was, and where it came from in degrees (null when unknown). */
export interface HeardSound {
  kind: string;
  bearing?: number;
}

export interface AttentiveRankingOptions {
  /** True inside quiet hours, when only a safety sound may move anything. */
  quiet: boolean;
}

/** What the robot does about the loudest thing it heard. */
export interface AttentiveMove {
  type: "look_at";
  /** Degrees toward the sound, or null when the sound had no known direction. */
  bearing: number | null;
  /** Whether the robot may also wake up for it. */
  wake: boolean;
  reason: AttentiveReason;
}

/** The safety classes (rule A5): these may wake a robot even during quiet hours. */
const SAFETY_KINDS: ReadonlySet<string> = new Set(["smoke_alarm", "siren", "glass_breaking", "shouting"]);

/** Speech a person can hear and answer. */
const SPEECH_KINDS: ReadonlySet<string> = new Set(["speech"]);

/** Someone arriving: a doorbell or a knock. */
const DOOR_KINDS: ReadonlySet<string> = new Set(["doorbell", "door_knock"]);

/** Lower wins. Anything not listed here moves nothing. */
function rankOf(kind: string, quiet: boolean): number | null {
  if (SAFETY_KINDS.has(kind)) return 0;
  if (quiet) return null; // quiet hours keep only the safety sounds
  if (SPEECH_KINDS.has(kind)) return 1;
  if (DOOR_KINDS.has(kind)) return 2;
  return null; // background noise (music, TV, pets) is context only
}

/** The best-ranked sound in the window, or null when nothing earned a look. Ties go to the first sound seen. */
export function rankHeard(events: HeardSound[], opts: AttentiveRankingOptions): AttentiveMove | null {
  let best: HeardSound | null = null;
  let bestRank: number | null = null;
  for (const event of events) {
    const rank = rankOf(event.kind, opts.quiet);
    if (rank === null) continue;
    if (bestRank === null || rank < bestRank) {
      best = event;
      bestRank = rank;
    }
  }
  if (!best || bestRank === null) return null;
  return {
    type: "look_at",
    bearing: typeof best.bearing === "number" ? best.bearing : null,
    wake: bestRank === 0,
    reason: bestRank === 0 ? "safety" : bestRank === 1 ? "speech" : "door",
  };
}
