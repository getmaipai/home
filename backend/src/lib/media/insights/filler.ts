// Filler detection for any media item: when a person opts in, the local model marks the stretches that are padding,
// and they come back as skip segments of kind "filler". Sponsor reads already fetched are remembered per item so the
// promotion check can reuse them without another remote call.
import type { PersonRow } from "@/types";
import { youtubeChoice } from "@/lib/media/youtubeBrowse";
import { mediaInsight } from "./mediaInsights";

type Cue = { start_s: number; end_s: number; text: string };
export type FillerSegment = { id: string; kind: string; startSec: number; endSec: number };

const CHOICE_KEY = "media.filler.ai";
const KNOWN_LIMIT = 500;
const known = new Map<string, Array<{ kind: string; start_s: number; end_s: number }>>();

export function __resetFillerForTests(): void { paid.clear(); known.clear(); }

/** Empty unless the person opted in; then the model's filler ranges become skip segments. */
export async function fillerSegments(person: PersonRow, source: { title: string; duration: number; cues: Cue[] }): Promise<FillerSegment[]> {
  if (youtubeChoice<boolean>(person.id, CHOICE_KEY, false) !== true) return [];
  const result = await mediaInsight({ person, source, kind: "filler" });
  const ranges = result && typeof result === "object" && Array.isArray((result as { ranges?: unknown }).ranges) ? (result as { ranges: Array<{ start_s: number; end_s: number }> }).ranges : [];
  return ranges.map((range, index) => ({ id: `ai-filler-${index}`, kind: "filler", startSec: range.start_s, endSec: range.end_s }));
}

/** Remembers the segments already fetched for an item, newest write wins, oldest items drop past the limit. */
export function rememberSegments(itemKey: string, segments: Array<{ kind: string; startSec: number; endSec: number }>): void {
  known.set(itemKey, segments.map((segment) => ({ kind: segment.kind, start_s: segment.startSec, end_s: segment.endSec })));
  while (known.size > KNOWN_LIMIT) known.delete(known.keys().next().value as string);
}

/** The segments remembered for an item, or an empty list. */
// Videos whose player declared a paid promotion, noted when a play session is made.
const paid = new Set<string>();

export function rememberPaidPromotion(itemKey: string, declared: boolean): void {
  if (!declared) { paid.delete(itemKey); return; }
  paid.add(itemKey);
  while (paid.size > KNOWN_LIMIT) paid.delete(paid.values().next().value as string);
}

export const knownPaidPromotion = (itemKey: string): boolean => paid.has(itemKey);

export function knownSegments(itemKey: string): Array<{ kind: string; start_s: number; end_s: number }> {
  return known.get(itemKey) ?? [];
}
