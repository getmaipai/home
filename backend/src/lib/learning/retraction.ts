// Retraction (design "Decay, forgetting and contradiction"): when a fact is contradicted, expired or forgotten, every fact listing it in
// `derived_from` is recomputed without it at once, and so on down the chain. An inference that rested only on the retracted fact goes with it.
import { learnedRows } from "./evidenceWriter";
import { realEvidence } from "./markers";
import { evaluate } from "./promotion";
import { saveRow, tombstone } from "./rowStore";
import type { BeliefStatus, FactType } from "./types";

/** Returns how many facts were recomputed or forgotten. Safe on cycles. */
export function retractCascade(personId: string, parentId: string, now: string, seen: Set<string> = new Set()): number {
  if (seen.has(parentId)) return 0;
  seen.add(parentId);
  let changed = 0;
  for (const r of learnedRows(personId)) {
    const parents: string[] = r.row.derivedFrom ? JSON.parse(r.row.derivedFrom) : [];
    if (!parents.includes(parentId)) continue;
    const rest = parents.filter((p) => p !== parentId);
    // Drop only the inference entries that cited the parent; observations and told evidence stay.
    const kept = r.evidence.filter((e) => !(e.kind === "inference" && e.source_ref === parentId));
    const real = realEvidence(kept);
    changed++;
    if (!real.length && !rest.length) { tombstone(r.row.id, now); changed += retractCascade(personId, r.row.id, now, seen); continue; }
    const v = evaluate({ fact_type: r.row.factType as FactType, belief_status: null, blocked_until: r.row.blockedUntil, evidence: kept }, now);
    const status: BeliefStatus = r.row.beliefStatus === "contradicted" ? "contradicted" : v.status;
    saveRow(r, { evidence: kept, status, confidence: v.confidence, now, derivedFrom: rest });
    if (status !== r.row.beliefStatus && (status === "expired" || status === "contradicted")) changed += retractCascade(personId, r.row.id, now, seen);
  }
  return changed;
}
