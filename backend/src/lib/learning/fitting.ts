// The fitting harness (design phase 7): replays recorded household logs through the REAL rules (`evaluate`, `weightFor`) and reports the
// false-positive and miss rate per fact type. It reads and measures; it changes no weight, and it is never run on real data (only the
// synthetic persona fixtures in fixtures/households.json). Reports are what a person reads before moving a number by hand.
import households from "./fixtures/households.json";
import { weightFor } from "./confidence";
import { evaluate } from "./promotion";
import type { BeliefStatus, Evidence, FactType, IdentityLevel, Modality, EvidenceKind } from "./types";

export interface FixtureEvent {
  at: string; kind: EvidenceKind; modality?: Modality | null; score?: number; identity?: IdentityLevel; duration_s?: number; source_ref?: string;
  told?: "self" | "adult"; doubtful?: boolean; encounter: string;
}
export interface FixtureFact { type: FactType; value: string; truth: boolean; note: string; events: FixtureEvent[] }
export interface FixtureHousehold { id: string; persona: string; facts: FixtureFact[] }

export const loadHouseholdFixtures = (): FixtureHousehold[] => (households as unknown as { households: FixtureHousehold[] }).households;

export interface TypeStats { cases: number; positives: number; negatives: number; confirmedTrue: number; falsePositives: number; misses: number; falsePositiveRate: number; missRate: number; candidateFalsePositives: number }
export interface FitReport { byType: Partial<Record<FactType, TypeStats>>; failures: string[]; markdown: string; fittedOnRealData: false }

const toEvidence = (e: FixtureEvent, i: number, id: string): Evidence => {
  const ev: Evidence = { source_id: `${id}-${i}`, source_person_id: null, kind: e.kind, observed_at: e.at, modality: e.modality ?? null, encounter_id: e.encounter, identity_level: e.identity ?? "two_signal", score: e.score ?? null, duration_s: e.duration_s ?? null, source_ref: e.source_ref ?? null, told: e.told ?? null, doubtful: e.doubtful ?? null };
  return { ...ev, weight: weightFor(ev) };
};

/** Replay each fact event by event, the way the writer does, and judge the standing at the end of its log. */
export function standingAtEnd(f: FixtureFact, id: string): BeliefStatus {
  const events = [...f.events].sort((a, b) => a.at.localeCompare(b.at));
  const evidence: Evidence[] = [];
  let status: BeliefStatus | null = null;
  for (const [i, e] of events.entries()) {
    evidence.push(toEvidence(e, i, id));
    status = evaluate({ fact_type: f.type, belief_status: status, blocked_until: null, evidence: [...evidence] }, e.at).status;
  }
  return status ?? "seen_once";
}

export function fitHouseholds(list: FixtureHousehold[]): FitReport {
  const byType: Partial<Record<FactType, TypeStats>> = {};
  const failures: string[] = [];
  for (const h of list) for (const [n, f] of h.facts.entries()) {
    const s = (byType[f.type] ??= { cases: 0, positives: 0, negatives: 0, confirmedTrue: 0, falsePositives: 0, misses: 0, falsePositiveRate: 0, missRate: 0, candidateFalsePositives: 0 });
    const status = standingAtEnd(f, `${h.id}-${n}`);
    s.cases++;
    if (f.truth) { s.positives++; if (status === "confirmed") s.confirmedTrue++; else { s.misses++; failures.push(`miss: ${h.persona} ${f.type} "${f.value}" ended ${status} (${f.note})`); } }
    else { s.negatives++; if (status === "confirmed") { s.falsePositives++; failures.push(`false positive: ${h.persona} ${f.type} "${f.value}" confirmed (${f.note})`); } else if (status === "candidate") s.candidateFalsePositives++; }
  }
  for (const s of Object.values(byType)) { s.falsePositiveRate = s.negatives ? s.falsePositives / s.negatives : 0; s.missRate = s.positives ? s.misses / s.positives : 0; }
  const rows = (Object.entries(byType) as Array<[FactType, TypeStats]>).sort(([a], [b]) => a.localeCompare(b))
    .map(([t, s]) => `| ${t} | ${s.cases} | ${(s.falsePositiveRate * 100).toFixed(0)}% (${s.falsePositives}/${s.negatives}) | ${(s.missRate * 100).toFixed(0)}% (${s.misses}/${s.positives}) | ${s.candidateFalsePositives} |`);
  const markdown = ["# Learning fit report", "", "Synthetic persona fixtures only. Nothing here was fitted on real data and no weight was changed.", "", "| fact type | cases | false positive rate | miss rate | wrong candidates |", "|---|---|---|---|---|", ...rows, "", "A false positive is a fact confirmed that the fixture labels untrue; a miss is a true fact that ended below confirmed.", "", ...failures.map((x) => `- ${x}`)].join("\n");
  return { byType, failures, markdown, fittedOnRealData: false };
}
