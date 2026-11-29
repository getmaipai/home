import { i18n } from "@lingui/core";
import { formatUnit } from "@/lib/format";
export type SkipMode = "skip" | "mark" | "off";
export type SkipRange = { startSec: number; endSec: number; kind: string; status?: string; id?: string; source?: string; confidence?: number; mode?: SkipMode; segmentIds?: string[] };
/** Where the Stack's preparation of an episode stands (AD-SKIP-WATCH-01); null for a show with ad skipping Off. */
export type SkipWatchPhase = "waiting" | "downloading" | "listening" | "finding" | "ready" | "failed";
export type SkipWatch = { phase: SkipWatchPhase; label: string; percent: number | null; can_retry: boolean; reason: string | null; stage?: string; progress?: number | null };
export const skipWatchBusy = (watch: SkipWatch | null | undefined): boolean => !!watch && ["waiting", "downloading", "listening", "finding"].includes(watch.phase);
/** AD-STATS-01: how much ad time the episode holds and how much this person has skipped in it (seconds); `can_analyse` when an adult may ask for it to be analysed. */
export type SkipAdInfo = { found_seconds: number; will_skip_seconds: number; skipped_seconds: number; can_play_clean: boolean; can_analyse: boolean; duration_s: number | null };
export type SkipPlan = { local?: { off: boolean; rejected: string[] }; watch?: SkipWatch | null; ad?: SkipAdInfo; state: string; reason?: string | null; ranges: SkipRange[]; modes?: Record<string, SkipMode>; recordId?: string; sourceHash?: string };

export type SkipToastBatch = { startedAt: number; savedSeconds: number; undoRange: SkipRange; replayEnd: number };
export function mergeSkipToast(batch: SkipToastBatch | null, range: SkipRange, now: number): SkipToastBatch {
  if (!batch || now - batch.startedAt >= 3000) return { startedAt: now, savedSeconds: range.endSec - range.startSec, undoRange: range, replayEnd: range.endSec };
  return { ...batch, savedSeconds: batch.savedSeconds + range.endSec - range.startSec, replayEnd: Math.max(batch.replayEnd, range.endSec) };
}

export type SkipSourceLabel = { id: "Found by the AI, {confidence}% sure"; values: { confidence: number } } | { id: "Found by you" } | { id: "Found by matching the same sound as other episodes" };
export function skipSourceLabel(source: string, confidence: number): SkipSourceLabel {
  if (source === "person") return { id: "Found by you" };
  if (source === "fingerprint" || source === "alignment") return { id: "Found by matching the same sound as other episodes" };
  return { id: "Found by the AI, {confidence}% sure", values: { confidence: Math.round(confidence * 100) } };
}

/** The words for who found a break, with the number filled in. Each wording is written out here so the translation tools can see it (a text chosen by a variable is invisible to them). */
export function skipSourceText(source: string, confidence: number): string {
  if (source === "person") return i18n._({ id: "Found by you", message: "Found by you" });
  if (source === "fingerprint" || source === "alignment") return i18n._({ id: "Found by matching the same sound as other episodes", message: "Found by matching the same sound as other episodes" });
  return i18n._({ id: "Found by the AI, {confidence}% sure", message: "Found by the AI, {confidence}% sure", values: { confidence: Math.round(confidence * 100) } });
}

export function applySkip(plan: SkipPlan | null | undefined, positionSec: number, toleranceSec = 0.35): SkipRange | null {
  if (!plan || plan.state !== "ready") return null;
  return plan.ranges.find((range) => (range.status === undefined || range.status === "auto" || range.status === "confirmed") && (range.mode ?? plan.modes?.[range.kind] ?? "skip") === "skip" && positionSec >= range.startSec - toleranceSec && positionSec < range.endSec) ?? null;
}

/** Convert between a cut timeline and the original source timeline. */
export function mapTime(positionSec: number, ranges: readonly Pick<SkipRange, "startSec" | "endSec">[], direction: "to-source" | "to-skipped" = "to-source"): number {
  const sorted = [...ranges].sort((a, b) => a.startSec - b.startSec);
  if (direction === "to-source") {
    let source = positionSec;
    for (const range of sorted) { const length = range.endSec - range.startSec; if (source < range.startSec) break; if (source < range.endSec) return range.endSec; source += length; }
    return source;
  }
  let skipped = positionSec;
  for (const range of sorted) { if (positionSec < range.startSec) break; skipped -= Math.min(positionSec, range.endSec) - range.startSec; }
  return Math.max(0, skipped);
}

/** A length of time in the active language through the one formatter: "45 sec", "2 min 53 sec", "42 min", "1 hr 4 min". Empty for under a second. */
export function formatSkipDuration(seconds: number): string {
  const total = Math.round(seconds);
  if (!Number.isFinite(total) || total < 1) return "";
  const u = (value: number, unit: "second" | "minute" | "hour") => formatUnit(value, unit, { maximumFractionDigits: 0 });
  if (total < 60) return u(total, "second");
  if (total < 600) { const m = Math.floor(total / 60), r = total % 60; return r ? `${u(m, "minute")} ${u(r, "second")}` : u(m, "minute"); }
  if (total < 3600) return u(Math.round(total / 60), "minute");
  const h = Math.floor(total / 3600), m = Math.round((total % 3600) / 60);
  return m ? `${u(h, "hour")} ${u(m, "minute")}` : u(h, "hour");
}

/** The time a skip saved, with the word "saved". */
export function formatTimeSaved(seconds: number): string {
  const amount = formatSkipDuration(seconds);
  return amount ? i18n._({ id: "{amount} saved", message: "{amount} saved", values: { amount } }) : "";
}

/** The polite screen-reader line for a skipped break (translated by the caller): whole minutes, at least one. */
export function screenReaderSkipLine(savedSeconds: number): { id: "Skipped a {mins} minute break"; values: { mins: number } } {
  return { id: "Skipped a {mins} minute break", values: { mins: Math.max(1, Math.round(savedSeconds / 60)) } };
}

const sectionNames: Record<string, string> = { ad: "Advertisement", sponsor: "Sponsor message", bumper: "Ad break jingle", selfpromo: "Promotion", intro: "Intro", outro: "Outro", recap: "Recap" };
/** The detected section the position is inside, with its plain name, or null in the show itself. */
export function sectionAt(plan: SkipPlan | null | undefined, positionSec: number): { range: SkipRange; label: string } | null {
  if (!plan || plan.state !== "ready") return null;
  const range = plan.ranges.find((entry) => entry.status !== "rejected" && positionSec >= entry.startSec && positionSec < entry.endSec);
  return range ? { range, label: sectionNames[range.kind] ?? range.kind } : null;
}
