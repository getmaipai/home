// The online evidence writer (design section 4 "Two loops", step 6): an observation that passed its checks becomes one evidence entry on a
// fact record straight away, and confidence and status are recomputed in the same step. Arithmetic, not a batch job. Rules in code set
// every status (D3); a model only proposes. Off until `learning.enabled` is on.
//
// A `seen_once` guess is written at once as encrypted words and numbers and deleted after 30 days if never confirmed (owner decision,
// 2026-12-24). It sits as status "archived" so no recall path can read or say it; a promotion to candidate decrypts it and makes it active.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { getHouseholdSettingValue } from "@/lib/settings";
import { weightFor } from "./confidence";
import { evaluate, mayRelearn, originOf } from "./promotion";
import type { BeliefStatus, Cardinality, Evidence, FactType, Origin } from "./types";

export const LEARNING_KEY = "learning.enabled";
export const learningOn = (): boolean => getHouseholdSettingValue(LEARNING_KEY) === true;
/** Phase 7 fact types (device brand, taste, routine) are written only while this is on (and learning is). */
export const KINDS_KEY = "learning.kinds.enabled";
export const KINDS_TYPES: readonly FactType[] = ["device_brand", "taste", "routine"];
export const kindsOn = (): boolean => learningOn() && getHouseholdSettingValue(KINDS_KEY) === true;
/** Phase 6: while on, observation alone does not promote a candidate that no consolidation pass has tried to contradict. */
const exposureRequired = (): boolean => getHouseholdSettingValue("learning.consolidation.enabled") === true;

const ENC = "enc1:";
const CARDINALITY: Record<FactType, Cardinality> = { name: "one", language: "many", relationship: "one", residency: "one", device_brand: "many", activity_event: "many", hobby: "many", taste: "many", routine: "many" };

export interface EvidenceInput {
  /** Whose record. A fact about nobody is never written. */
  personId: string;
  factType: FactType;
  /** The claim in words, the same text the record shows ("Lucia speaks Portuguese."). With factType it is the dedupe key. */
  value: string;
  /** What happened. `weight` is set here from the verified source, never from model text. */
  evidence: Omit<Evidence, "weight" | "observed_at">;
  now: string;
  /** The facts this inference rests on (design D1 `derived_from`). Merged into the record; a premise that is later contradicted recomputes it. */
  derivedFrom?: string[];
}

export interface EvidenceResult {
  recordId: string | null;
  status: BeliefStatus | null;
  confidence: number | null;
  origin: Origin | null;
  /** True when this call created the record. */
  created: boolean;
  /** False when nothing was written: the flag is off, a block refused it, the person may not be learned about this way, or it repeated. */
  written: boolean;
  reason?: string;
}

const none = (reason: string): EvidenceResult => ({ recordId: null, status: null, confidence: null, origin: null, created: false, written: false, reason });
const key = (s: string) => s.trim().toLowerCase().replace(/[.!\s]+$/g, "");

function readText(row: { text: string }): string { return row.text.startsWith(ENC) ? decryptSecret(row.text.slice(ENC.length)) : row.text; }
function readEvidence(row: { confidenceEvidence: string }): Evidence[] {
  const raw = JSON.parse(row.confidenceEvidence || "[]") as Array<Evidence | { enc: string }>;
  if (raw.length === 1 && "enc" in raw[0]!) return JSON.parse(decryptSecret((raw[0] as { enc: string }).enc)) as Evidence[];
  return raw.filter((e): e is Evidence => "observed_at" in e);
}

/** All learning rows of one person and type, with their decrypted text. */
export function learnedRows(personId: string, factType?: FactType) {
  return db.select().from(memoryRecords).where(and(eq(memoryRecords.person, personId), isNull(memoryRecords.deletedAt))).all()
    .filter((r) => r.factType && (!factType || r.factType === factType))
    .map((r) => ({ row: r, text: readText(r), evidence: readEvidence(r) }));
}

export function recordEvidence(input: EvidenceInput): EvidenceResult {
  if (!learningOn()) return none("learning is off");
  if (KINDS_TYPES.includes(input.factType) && !kindsOn()) return none("device brands, tastes and routines are off");
  const person = db.select().from(people).where(and(eq(people.id, input.personId), isNull(people.deletedAt))).get();
  if (!person) return none("no such person");
  const told = input.evidence.told ?? null;
  // Children and guests: told facts only (owner decision, 2026-12-24).
  if (!told && (isGuestRole(person.role) || audienceBand(person as never) !== "adult")) return none("told facts only for children and guests");
  // A name is told only: never read from a shirt, a screen or a guess.
  if (input.factType === "name" && !told) return none("a name is told only");
  const value = input.value.trim();
  if (!value) return none("empty claim");
  const found = learnedRows(input.personId, input.factType).find((r) => key(r.text) === key(value) && r.row.beliefStatus !== "expired");
  const source = told ? "told" : "observed";
  if (found && found.row.beliefStatus === "contradicted" && !mayRelearn({ blocked_until: found.row.blockedUntil }, input.now, source)) return none("blocked until a person says it again");
  if (found && found.evidence.some((e) => e.source_id === input.evidence.source_id && e.kind === input.evidence.kind)) {
    return { recordId: found.row.id, status: found.row.beliefStatus as BeliefStatus, confidence: found.row.factConfidence, origin: found.row.origin as Origin, created: false, written: false, reason: "already counted" };
  }
  const entry: Evidence = { ...input.evidence, observed_at: input.now };
  entry.weight = weightFor(entry);
  // A person saying a contradicted fact again lifts the contradiction: the evidence restarts from what they just said.
  const prior = found && found.row.beliefStatus !== "contradicted" ? found.evidence : [];
  const evidence = [...prior, entry];
  const verdict = evaluate({ fact_type: input.factType, belief_status: found && found.row.beliefStatus !== "contradicted" ? (found.row.beliefStatus as BeliefStatus | null) : null, blocked_until: null, evidence, require_exposure: exposureRequired() }, input.now);
  const sealed = verdict.status === "seen_once";
  const text = sealed ? ENC + encryptSecret(value) : value;
  const evidenceJson = JSON.stringify(sealed ? [{ enc: encryptSecret(JSON.stringify(evidence)) }] : evidence);
  const priorParents: string[] = found?.row.derivedFrom ? JSON.parse(found.row.derivedFrom) : [];
  const parents = [...new Set([...priorParents, ...(input.derivedFrom ?? [])])];
  const fields = {
    derivedFrom: parents.length ? JSON.stringify(parents) : null,
    text, factConfidence: verdict.confidence, confidenceEvidence: evidenceJson, factType: input.factType, beliefStatus: verdict.status,
    origin: originOf(evidence), cardinality: CARDINALITY[input.factType], blockedUntil: null as string | null,
    status: sealed ? "archived" : "active", archivedReason: null as string | null, lastUsedAt: input.now, hlc: nextHlc(),
  };
  if (found) {
    db.update(memoryRecords).set(fields).where(eq(memoryRecords.id, found.row.id)).run();
    return { recordId: found.row.id, status: verdict.status, confidence: verdict.confidence, origin: fields.origin, created: false, written: true };
  }
  const id = `mem-${randomSuffix(12)}`;
  db.insert(memoryRecords).values({
    id, recordKind: "memory", category: "fact", tier: "durable", scope: "person", person: input.personId, source: `learning:${input.factType}`,
    importance: 0.5, pinned: false, sensitive: false, uses: 0, createdAt: input.now, validFrom: input.now, conflictsWith: "[]", ...fields,
  }).run();
  return { recordId: id, status: verdict.status, confidence: verdict.confidence, origin: fields.origin, created: true, written: true };
}
