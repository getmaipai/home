// The fast loop (design section 4 "Two loops", phase 2): perceive, check at the source, update working memory, act now, write evidence in the
// same step. Names and `language` first, since they need no new model. In RAM, rebuilt from sensors, ends with the encounter.
//
// Reversibility rule: a cheap, reversible act (switch language, look, ask) needs a working belief of 0.5. A statement of fact to the person
// needs 0.8 or the durable fact at `confirmed`. Telling a third person needs `confirmed`.
import { markBusy } from "./consolidation";
import { learningOn, recordEvidence } from "./evidenceWriter";
import type { IdentityLevel } from "./types";

export const REVERSIBLE_MIN = 0.5;
export const STATEMENT_MIN = 0.8;
/** An utterance shorter than this, or read under this score, is not a language reading at all (open-set: unknown below the bar). */
export const LANGUAGE_MIN_SECONDS = 2;
export const LANGUAGE_MIN_SCORE = 0.8;
/** A working belief about a person that nobody refreshed for this long ends with the encounter. */
export const ENCOUNTER_MS = 30 * 60_000;

export type Act = "reversible" | "statement" | "third_person";

export interface WorkingBelief { kind: "language" | "name"; value: string; confidence: number; at: number; encounter: string }

const scene = new Map<string, Map<string, WorkingBelief>>();

/** Every working belief of this person's current encounter, oldest evidence expired. */
export function workingBeliefs(personId: string, nowMs: number): WorkingBelief[] {
  const m = scene.get(personId);
  if (!m) return [];
  for (const [k, b] of m) if (nowMs - b.at > ENCOUNTER_MS) m.delete(k);
  return [...m.values()];
}
export function setWorkingBelief(personId: string, belief: WorkingBelief): void {
  let m = scene.get(personId);
  if (!m) scene.set(personId, (m = new Map()));
  m.set(belief.kind, belief);
}
export function endEncounter(personId: string): void { scene.delete(personId); }
export function resetWorkingMemory(): void { scene.clear(); }

/** May the robot act on this belief that way? `confirmed` is the durable fact's own standing. */
export function mayAct(act: Act, belief: { confidence: number }, durable?: "confirmed" | string | null): boolean {
  if (act === "reversible") return belief.confidence >= REVERSIBLE_MIN || durable === "confirmed";
  if (act === "statement") return belief.confidence >= STATEMENT_MIN || durable === "confirmed";
  return durable === "confirmed";
}

/** A person giving their own name: "My name is Marlow", "Call me Marlow". Narrow on purpose ("I'm tired" is not a name); a missed name costs little. */
export function parseSelfName(text: string): string | null {
  const m = text.trim().match(/^(?:(?:hi|hello|hey)[,.!]?\s+)?(?:my name is|my name's|call me)\s+([A-Za-z]{2,20})[.!]*$/i);
  // The name itself must be written with a capital: "call me later" is not a name.
  return m && /^[A-Z]/.test(m[1]!) ? m[1]! : null;
}

export const LANGUAGE_NAMES: Record<string, string> = { en: "English", es: "Spanish", pt: "Portuguese", fr: "French", de: "German", it: "Italian", nl: "Dutch", ja: "Japanese", zh: "Chinese", ko: "Korean" };
const baseTag = (t: string) => t.toLowerCase().split("-")[0]!;

export interface HeardLine {
  personId: string;
  text: string;
  /** The speech engine's tag and score. */
  language?: string;
  languageScore?: number;
  /** Seconds of the person's own live speech in this line. */
  seconds: number;
  /** The gate's verdict: only a live person produces observations. Playback, a remote voice and the robot itself produce nothing here. */
  live: boolean;
  identity: IdentityLevel;
  deviceId?: string | null;
  encounterId: string;
  turnId: string;
  /** The language the robot's last reply to this person was spoken in. When they keep to it, the fact's prediction came true. */
  repliedIn?: string;
  now: string;
}

export interface HeardResult { language?: { value: string; confidence: number; written: boolean; status?: string | null }; name?: { value: string; written: boolean } ; ignored?: string }

const nameOf = (tag: string) => LANGUAGE_NAMES[baseTag(tag)] ?? tag;

/** Check at the source, update working memory, write the evidence, all in this call. Never throws: a missed learning never costs the turn. */
export function hearLine(line: HeardLine): HeardResult {
  const out: HeardResult = {};
  try {
    if (!learningOn()) return { ignored: "learning is off" };
    if (!line.live) return { ignored: "not a live person" };
    const nowMs = Date.parse(line.now);
    // An addressed turn outranks upkeep: a running consolidation yields, and this person is due a pass once things go quiet.
    markBusy(nowMs, line.personId);
    // A name the bound speaker gave: told by them, so the durable fact is confirmed at once and the next sentence can use it.
    const given = parseSelfName(line.text);
    if (given) {
      const naming = { name: given };
      const r = recordEvidence({ personId: line.personId, factType: "name", value: `Called ${naming.name}.`, now: line.now, evidence: { source_id: line.turnId, source_person_id: line.personId, kind: "initial_assertion", modality: "speech_words", encounter_id: line.encounterId, device_id: line.deviceId ?? null, identity_level: line.identity, told: "self", source_ref: line.turnId } });
      setWorkingBelief(line.personId, { kind: "name", value: naming.name, confidence: 1, at: nowMs, encounter: line.encounterId });
      out.name = { value: naming.name, written: r.written };
    }
    // A language: from one utterance of 2 s or more read at 0.8, the next reply may switch (reversible, 0.5).
    if (line.language && line.language !== "und" && line.seconds >= LANGUAGE_MIN_SECONDS && (line.languageScore ?? 0) >= LANGUAGE_MIN_SCORE) {
      const tag = baseTag(line.language);
      const before = workingBeliefs(line.personId, nowMs).find((x) => x.kind === "language");
      setWorkingBelief(line.personId, { kind: "language", value: tag, confidence: line.languageScore!, at: nowMs, encounter: line.encounterId });
      const r = recordEvidence({ personId: line.personId, factType: "language", value: `Speaks ${nameOf(tag)}.`, now: line.now, evidence: { source_id: line.turnId, source_person_id: line.personId, kind: "observation", modality: "speech_language", encounter_id: line.encounterId, device_id: line.deviceId ?? null, identity_level: line.identity, score: line.languageScore!, duration_s: line.seconds, source_ref: line.turnId } });
      // The prediction the fact made: she keeps to the language the reply used. One passed prediction per encounter.
      if (r.written && line.repliedIn && baseTag(line.repliedIn) === tag && before?.value === tag) {
        recordEvidence({ personId: line.personId, factType: "language", value: `Speaks ${nameOf(tag)}.`, now: line.now, evidence: { source_id: `pred-${line.encounterId}`, source_person_id: line.personId, kind: "prediction_passed", modality: null, encounter_id: line.encounterId, device_id: line.deviceId ?? null, identity_level: line.identity, source_ref: line.turnId } });
      }
      out.language = { value: tag, confidence: line.languageScore!, written: r.written, status: r.status };
    }
  } catch { /* learning never blocks a turn */ }
  return out;
}

/** The reply language the working belief asks for, or undefined. The home language never needs a switch; the caller decides that. */
export function replyLanguageBelief(personId: string, nowMs: number): string | undefined {
  const b = workingBeliefs(personId, nowMs).find((x) => x.kind === "language");
  return b && mayAct("reversible", b) ? b.value : undefined;
}

/** What the working beliefs add to the next turn's system prompt: a name just heard, a language just heard. Nothing is said as a fact. */
export function learningLine(personId: string, nowMs: number, home = "en"): string {
  if (!learningOn()) return "";
  const parts: string[] = [];
  for (const b of workingBeliefs(personId, nowMs)) {
    if (b.kind === "name") parts.push(`The person speaking just told you their name is ${b.value}. Use it.`);
    if (b.kind === "language" && mayAct("reversible", b) && b.value !== baseTag(home)) parts.push(`The person is speaking ${nameOf(b.value)}. Answer in ${nameOf(b.value)} unless they speak another language.`);
  }
  return parts.join(" ");
}
