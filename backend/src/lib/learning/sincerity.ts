// Sincerity of a told statement (design section 5, "A joke or sarcasm"). Judged locally; a model may PROPOSE a score, code DECIDES (D3).
// A doubtful statement enters at +1.0 instead of +4.0, and a told `taste` then needs a second day or matching behavior to move.
// The rating can only add doubt: nothing a model says can clear doubt that code found, and a garbage proposal is ignored.
import { recordEvidence, type EvidenceResult } from "./evidenceWriter";
import type { FactType } from "./types";

export interface SincerityInput {
  text: string;
  /** The sound-event tagger heard laughter around the statement. */
  laughter?: boolean;
  /** The statement conflicts with a confirmed fact the person already has. */
  conflictsWithConfirmed?: boolean;
  /** A local model's opinion: 0 (not meant) to 1 (meant). Optional, advisory. */
  proposal?: { sincere: number } | null;
}
export interface SincerityRating { doubtful: boolean; reasons: string[] }

const SARCASM: Array<[RegExp, string]> = [
  [/\byeah,?\s+(right|sure)\b/i, "sarcastic phrase"], [/\boh,?\s+sure\b/i, "sarcastic phrase"], [/\bsure,?\s+(i|we)\s+(do|did|would)\b/i, "sarcastic phrase"],
  [/\bas if\b/i, "sarcastic phrase"], [/\/s\s*$/i, "marked as sarcasm"], [/\b(just\s+)?kidding\b|\bjk\b/i, "said it was a joke"], [/\b(lol|haha+|hehe)\b/i, "laughed in the words"],
  [/\bobviously not\b/i, "sarcastic phrase"], [/\bnot!?\s*$/i, "sarcastic ending"],
];
export const PROPOSAL_DOUBT_BELOW = 0.5;

export function rateSincerity(i: SincerityInput): SincerityRating {
  const reasons: string[] = [];
  if (i.laughter) reasons.push("laughter heard");
  for (const [re, why] of SARCASM) if (re.test(i.text) && !reasons.includes(why)) reasons.push(why);
  if (i.conflictsWithConfirmed) reasons.push("conflicts with a confirmed fact");
  const p = i.proposal?.sincere;
  if (typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 1 && p < PROPOSAL_DOUBT_BELOW) reasons.push("the model doubts it");
  return { doubtful: reasons.length > 0, reasons };
}

export interface ToldStatement {
  personId: string;
  factType: FactType;
  value: string;
  /** The words the person said. Never stored: only the rating and the claim are. */
  text: string;
  laughter?: boolean;
  conflictsWithConfirmed?: boolean;
  turnId: string;
  encounterId: string;
  told: "self" | "adult";
  now: string;
  /** Optional local model. A failure or a slow answer falls back to the code rating alone. */
  propose?: (text: string) => Promise<{ sincere: number } | null>;
}

/** A told claim: rate it, then write one told evidence entry, `doubtful` when the rating says so. */
export async function recordToldStatement(s: ToldStatement): Promise<EvidenceResult> {
  let proposal: { sincere: number } | null = null;
  try { proposal = s.propose ? await s.propose(s.text) : null; } catch { proposal = null; }
  const rating = rateSincerity({ text: s.text, laughter: s.laughter, conflictsWithConfirmed: s.conflictsWithConfirmed, proposal });
  return recordEvidence({
    personId: s.personId, factType: s.factType, value: s.value, now: s.now,
    evidence: { source_id: s.turnId, source_person_id: s.personId, kind: "initial_assertion", modality: "speech_words", encounter_id: s.encounterId, identity_level: "single", told: s.told, doubtful: rating.doubtful, source_ref: s.turnId },
  });
}
