// Continual-learning design section 4. Shapes mirror the optional fields commons spec 0.1.610 adds to MemoryRecord and its evidence entries.
// One definition: when Home pins spec 0.1.610 or later, these are checked against the generated model (tests/learning/specShape.test.ts).

export type FactType = "name" | "language" | "relationship" | "residency" | "device_brand" | "activity_event" | "hobby" | "taste" | "routine";
export type BeliefStatus = "seen_once" | "candidate" | "confirmed" | "contradicted" | "expired";
export type Origin = "told_self" | "told_adult" | "observed" | "inferred" | "looked_up";
export type Cardinality = "one" | "many";
export type EvidenceKind =
  | "initial_assertion" | "detail" | "reassertion" | "corroboration" | "contradiction" | "clarification" | "legacy_assertion"
  | "observation" | "inference" | "lookup" | "prediction_passed" | "prediction_failed";
export type Modality = "speech_words" | "speech_language" | "vision_object" | "vision_activity" | "vision_text" | "sound_event" | "web_text" | "dashboard";
export type IdentityLevel = "two_signal" | "single" | "tentative";

/** One entry of `confidence_evidence`. `told` is derived from kind and origin at write time, never trusted from a model. */
export interface Evidence {
  source_id: string;
  source_person_id: string | null;
  kind: EvidenceKind;
  observed_at: string;
  modality?: Modality | null;
  encounter_id?: string | null;
  device_id?: string | null;
  identity_level?: IdentityLevel | null;
  /** Log-odds points before caps and decay. Set by `weightFor`, never by a model. */
  weight?: number | null;
  source_ref?: string | null;
  duration_s?: number | null;
  score?: number | null;
  /** Who vouched: told evidence is uncapped and never decays to nothing. Set by the writer from the real speaker, not from text. */
  told?: "self" | "adult" | null;
  /** A doubtful statement (joke, sarcasm) enters at +1.0 instead of +4.0. */
  doubtful?: boolean | null;
}

/** The learning fields of a memory record. All optional: a record written before this design has none. */
export interface LearningFields {
  fact_type?: FactType | null;
  belief_status?: BeliefStatus | null;
  origin?: Origin | null;
  cardinality?: Cardinality | null;
  derived_from?: string[] | null;
  blocked_until?: string | null;
  fact_confidence?: number | null;
  confidence_evidence?: Evidence[];
}
