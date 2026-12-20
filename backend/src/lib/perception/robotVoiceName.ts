// PERCEPT-48 (backlog ROBOT-VOICE-ID-01): name an enrolled, opted-in speaker by voice. This module only names: it returns a personId and a displayName and nothing else. No turn uses the name yet - no route calls it, no greeting or address line reads it - so wiring it into speech is future work, not a promise of this file.
import { and, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { isVoicePrintRoleAllowed } from "@/lib/audience";
import { decryptVoicePrintEmbeddingsForPerson } from "@/lib/biometricPrints";
import { getSettingValueForPerson } from "@/lib/settings";
import type { PersonRow } from "@/types";

/** The best cosine that still counts as this person's voice. Unmeasured starting value: picked before any real household spoke into the robot, to be tuned against recordings. */
export const VOICE_NAME_MIN_SCORE = 0.6;

/** How far the winner must lead the runner-up person before a name is spoken. Unmeasured starting value, like VOICE_NAME_MIN_SCORE above. */
export const VOICE_NAME_MARGIN = 0.05;

/** May this person's voice be compared with their own recorded samples: the role rule plus their own opt-in. Defined once here; lib/duplexDeps.ts imports it back. */
export function voicePrintAllowed(person: PersonRow): boolean {
  if (!isVoicePrintRoleAllowed(person.role)) return false;
  return getSettingValueForPerson(person.id, "person.voice.match") === true
    && getSettingValueForPerson(person.id, "person.voice_print.enrollment") === true;
}

/** Cosine of two vectors of the same length; zero when either has no energy. */
function cosine(a: number[], b: number[]): number {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; aa += a[i]! * a[i]!; bb += b[i]! * b[i]!; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

/** Name the speaker behind one embedding: the best-matching enrolled, opted-in person, or null when nobody clears both bars. Samples of another length never join the comparison, so a wrong-sized vector matches nobody. */
export function nameVoice(vector: number[]): { personId: string; displayName: string } | null {
  const named = scoreVoice(vector);
  return named ? { personId: named.personId, displayName: named.displayName } : null;
}

/** The same naming with how sure it was, for the one caller that keeps something only above its own higher bar (lib/perception/heardFact.ts). */
export function scoreVoice(vector: number[]): { personId: string; displayName: string; score: number } | null {
  if (!vector.length) return null;
  const candidates = db.select().from(people).where(and(isNull(people.deletedAt))).all() as PersonRow[];
  const scored: Array<{ person: PersonRow; score: number }> = [];
  for (const person of candidates) {
    if (!voicePrintAllowed(person)) continue;
    let best = -1;
    for (const sample of decryptVoicePrintEmbeddingsForPerson(person.id)) {
      if (sample.length !== vector.length) continue;
      best = Math.max(best, cosine(vector, sample));
    }
    if (best >= 0) scored.push({ person, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  const winner = scored[0];
  if (!winner || winner.score < VOICE_NAME_MIN_SCORE) return null;
  const runnerUp = scored[1];
  if (runnerUp && winner.score - runnerUp.score < VOICE_NAME_MARGIN) return null;
  return { personId: winner.person.id, displayName: winner.person.displayName, score: winner.score };
}
