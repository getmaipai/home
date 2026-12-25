// Consolidation's own bookkeeping, kept as weightless entries inside `confidence_evidence` so no new column or migration is needed.
// A marker is never evidence: `evaluate` drops it, and the People page does not count it. Each marker is updated in place, so a fact
// never grows by one entry per pass.
import type { Evidence } from "./types";

export const OPPOSITE_MARK = "consolidation-opposite";
export const REPLAY_MARK = "consolidation-replay";

export const isMarker = (e: Evidence): boolean => e.source_id.startsWith("consolidation-");
export const realEvidence = (ev: Evidence[]): Evidence[] => ev.filter((e) => !isMarker(e));
export const markerAt = (ev: Evidence[], id: string): string | null => ev.find((e) => e.source_id === id)?.observed_at ?? null;

/** The same evidence with the marker set to `at`, replacing any earlier one. */
export function withMarker(ev: Evidence[], id: string, at: string): Evidence[] {
  return [...ev.filter((e) => e.source_id !== id), { source_id: id, source_person_id: null, kind: "clarification", observed_at: at, modality: null, weight: 0 }];
}
