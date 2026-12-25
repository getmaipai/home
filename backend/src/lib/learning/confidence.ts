// Continual-learning design section 4 "Confidence": a sum of log-odds points through the logistic function (Fellegi and Sunter).
// L = prior(fact_type) + sum over evidence groups of min(cap, sum of the group's weights) x decay; confidence = 1 / (1 + e^-L).
// Pure: no clock, no store, no model. Every number is a starting value (design section 8, phase 7 fits them).
import type { Evidence, FactType, IdentityLevel, Modality } from "./types";

/** Prior log-odds per fact type. A name has none: it is told only, so it never reaches this arithmetic by observation. */
export const PRIOR: Record<FactType, number> = {
  name: 0,
  language: -2.0,
  relationship: -3.0,
  residency: -3.0,
  device_brand: -1.5,
  activity_event: 0.5,
  hobby: -2.5,
  taste: -3.0,
  routine: -2.5,
};

/** Half-life of evidence in days. null: never decays (a name). A language is 180 days; "prefers" is a separate claim, see `halfLifeFor`. */
export const HALF_LIFE_DAYS: Record<FactType, number | null> = {
  name: null, language: 180, relationship: 730, residency: 60, device_brand: 365, activity_event: 30, hobby: 90, taste: 120, routine: 30,
};

export const OBSERVATION_GROUP_CAP = 2.0;
export const INFERENCE_TOTAL_CAP = 1.0;

export const TOLD_SELF = 4.0;
export const TOLD_ADULT = 3.5;
export const DOUBTFUL_TOLD = 1.0;

/** Log-odds for a direct observation by identity level and recognizer score (design table "Evidence"). */
export function observationWeight(level: IdentityLevel, score: number | null | undefined): number {
  if (level === "tentative") return 0.3;
  if (level === "two_signal" && (score ?? 1) >= 0.8) return 1.5;
  return 0.7;
}

/** The weight an entry carries before caps and decay. The writer stamps this on the entry; a model never chooses it. */
export function weightFor(e: Pick<Evidence, "kind" | "told" | "doubtful" | "identity_level" | "score">): number {
  if (e.told) return e.doubtful ? DOUBTFUL_TOLD : e.told === "self" ? TOLD_SELF : TOLD_ADULT;
  switch (e.kind) {
    case "prediction_passed": return 1.5;
    case "lookup": return 2.0;
    case "inference": return 0.5;
    case "prediction_failed": return -1.5;
    case "contradiction": return -1.5;
    case "observation": return observationWeight(e.identity_level ?? "single", e.score);
    default: return 0;
  }
}

const MS_DAY = 86_400_000;

/** A calendar day in UTC. The design says "calendar day"; a household's own zone changes only which evening counts as one, not the cap. */
export function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

/** Modality family: two recognizers of one sense are one family, so the same extractor twice never counts as two groups. */
export function familyOf(e: Pick<Evidence, "kind" | "modality" | "told">): string {
  if (e.told) return "told";
  if (e.kind === "prediction_passed" || e.kind === "prediction_failed") return "prediction";
  if (e.kind === "lookup") return "lookup";
  if (e.kind === "inference") return "inference";
  const m: Modality | null | undefined = e.modality;
  if (!m) return "other";
  if (m.startsWith("speech")) return "speech";
  if (m.startsWith("vision")) return "vision";
  return m;
}

export interface Group { key: string; day: string; encounter: string; family: string; entries: Evidence[]; sum: number; capped: number; told: boolean }

/** Evidence group = (calendar day, encounter, modality family). Told evidence is not capped. */
export function groupEvidence(evidence: Evidence[]): Group[] {
  const map = new Map<string, Group>();
  for (const e of evidence) {
    const family = familyOf(e);
    const day = dayOf(e.observed_at);
    const encounter = e.encounter_id ?? "";
    // A told statement is its own group per source turn, so two told days stay two groups.
    const key = family === "told" ? `${day}|${encounter}|told|${e.source_id}` : `${day}|${encounter}|${family}`;
    let g = map.get(key);
    if (!g) { g = { key, day, encounter, family, entries: [], sum: 0, capped: 0, told: family === "told" }; map.set(key, g); }
    g.entries.push(e);
    g.sum += e.weight ?? weightFor(e);
  }
  for (const g of map.values()) {
    if (g.told) g.capped = g.sum;
    else if (g.sum < 0) g.capped = g.sum;
    else g.capped = Math.min(OBSERVATION_GROUP_CAP, g.sum);
    // Inference groups are limited by the total cap below, not by the observation cap.
    if (g.family === "inference") g.capped = g.sum;
    // A lookup and a passed prediction are single clean results; the design caps a group at 2.0 for observations only.
    if (g.family === "lookup" || g.family === "prediction") g.capped = g.sum;
  }
  return [...map.values()];
}

export interface ConfidenceOptions { now: string; halfLifeDays?: number | null }

/** Decay factor for a group's contribution: it halves every half-life. Evidence in the future counts in full. */
export function decay(groupDay: string, now: string, halfLifeDays: number | null): number {
  if (halfLifeDays == null) return 1;
  // Whole calendar days: evidence from today counts in full, and the arithmetic does not wobble with the hour.
  const age = Math.max(0, (Date.parse(`${dayOf(now)}T00:00:00Z`) - Date.parse(`${groupDay}T00:00:00Z`)) / MS_DAY);
  return Math.pow(0.5, age / halfLifeDays);
}

/** Total log-odds L. Positive decay applies to supporting groups only; a contrary group is not forgiven by time within its half-life either, so it decays the same way. */
export function logOdds(type: FactType, evidence: Evidence[], opts: ConfidenceOptions): number {
  const half = opts.halfLifeDays === undefined ? HALF_LIFE_DAYS[type] : opts.halfLifeDays;
  let inference = 0;
  let sum = PRIOR[type];
  for (const g of groupEvidence(evidence)) {
    // Told evidence never decays to nothing: a person said it. Decay still applies, but a told group never goes below half weight.
    const d = decay(g.day, opts.now, half);
    const factor = g.told ? Math.max(d, 0.5) : d;
    if (g.family === "inference") { inference += g.capped * factor; continue; }
    sum += g.capped * factor;
  }
  return sum + Math.min(INFERENCE_TOTAL_CAP, Math.max(0, inference));
}

export function sigmoid(l: number): number {
  return 1 / (1 + Math.exp(-l));
}

/** fact_confidence, 0 to 1. Computed from the evidence every time, never incremented. */
export function factConfidence(type: FactType, evidence: Evidence[], opts: ConfidenceOptions): number {
  return sigmoid(logOdds(type, evidence, opts));
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
