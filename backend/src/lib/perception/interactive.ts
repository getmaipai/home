// PERCEPT-35, rules I11 and I17: unprompted remarks start only from allowed kinds of evidence, within the manners counters.

export type RemarkKind =
  | "pet"
  | "new_object"
  | "weather"
  | "sound"
  | "body"
  | "appearance"
  | "private_screen"
  | "printed_mail"
  | "document";

export interface RemarkContext {
  /** The companion's presence `remarks` value. */
  level: "none" | "rare" | "some";
  mediaPlaying: boolean;
  inCall: boolean;
  othersPresent: boolean;
}

/** Allow list: only these kinds may ever start a remark, so a new kind stays silent. */
const REMARKABLE_KINDS: readonly RemarkKind[] = ["pet", "new_object", "weather", "sound"];

export const REMARK_LIMITS = {
  rare: { perDay: 2, gapMs: 2 * 60 * 60_000 },
  some: { perDay: 6, gapMs: 30 * 60_000 },
} as const;

const DAY_MS = 24 * 60 * 60_000;

export interface RemarkState {
  /** Timestamps of past remarks, oldest first. */
  history: number[];
}

export function newRemarkState(): RemarkState {
  return { history: [] };
}

/** Returns a new state with `now` recorded as a remark. */
export function noteRemark(state: RemarkState, now: number): RemarkState {
  return { history: [...state.history, now] };
}

/** Whether an unprompted remark of this kind is allowed right now. */
export function mayRemark(state: RemarkState, kind: RemarkKind, context: RemarkContext, now: number): boolean {
  if (context.mediaPlaying || context.inCall) return false;
  if (context.level === "none") return false;
  if (!REMARKABLE_KINDS.includes(kind)) return false;

  const limits = REMARK_LIMITS[context.level];
  const recent = state.history.filter((t) => now - t < DAY_MS);
  if (recent.length >= limits.perDay) return false;

  const last = recent[recent.length - 1];
  if (last !== undefined && now - last < limits.gapMs) return false;

  return true;
}
