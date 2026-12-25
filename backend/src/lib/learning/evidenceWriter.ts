// Interface for the online evidence writer (design section 4 "Two loops", step 6): an observation that passed its checks becomes one
// evidence entry on a fact record straight away, and confidence and status are recomputed in the same step. Arithmetic, not a batch job.
// Implementation lands with phase 2 (`recordEvidence`); the signature is committed first so other tracks can build against it.
import type { BeliefStatus, Evidence, FactType, Origin } from "./types";

export interface EvidenceInput {
  /** Whose record. A fact about nobody is never written. */
  personId: string;
  factType: FactType;
  /** The claim in words, the same text the record shows ("Lucia speaks Portuguese."). The stored dedupe key with factType and value. */
  value: string;
  /** What happened. `weight` and `told` are set here from the verified source, never from model text. */
  evidence: Omit<Evidence, "weight">;
  now: string;
}

export interface EvidenceResult {
  recordId: string;
  status: BeliefStatus;
  confidence: number;
  origin: Origin;
  /** True when this call created the record. */
  created: boolean;
  /** False when a block (blocked_until) refused an observation. Nothing was written. */
  written: boolean;
}
