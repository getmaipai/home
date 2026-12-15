// Talk timing, step 4: the labels move one number per robot, the follow-up window, slowly and inside fixed limits.
// A pure function of the recent labels, so a reset (drop the labels from the count) puts it back and nothing else holds state.
// Only the follow-up window moves: a false reply that came from the follow-up shortens it, a miss lengthens it.
export const TUNER_LABELS_USED = 50;
export const TUNER_STEP_MS = 150;
export const TUNER_MIN_OFFSET_MS = -3_000;
export const TUNER_MAX_OFFSET_MS = 4_000;
export const FOLLOW_UP_FLOOR_MS = 2_000;
export const FOLLOW_UP_CEILING_MS = 20_000;

export interface TunerLabel { label: "false_reply" | "miss" | null; reason: string }

export function followUpOffsetMs(labels: TunerLabel[]): number {
  let raw = 0;
  for (const entry of labels.slice(-TUNER_LABELS_USED)) {
    if (entry.label === "miss") raw += TUNER_STEP_MS;
    else if (entry.label === "false_reply" && entry.reason.startsWith("follow_up")) raw -= TUNER_STEP_MS;
  }
  return Math.min(TUNER_MAX_OFFSET_MS, Math.max(TUNER_MIN_OFFSET_MS, raw));
}

export function tunedFollowUpMs(baseMs: number, offsetMs: number): number {
  if (baseMs <= 0) return baseMs; // follow-up turned off by the person stays off
  return Math.min(FOLLOW_UP_CEILING_MS, Math.max(FOLLOW_UP_FLOOR_MS, baseMs + offsetMs));
}
