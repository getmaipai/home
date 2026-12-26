// Continual-learning design section 4 "Promotion rules by fact type". Rules in code set every status; a model only proposes (D3).
// Evaluated the moment evidence arrives, with no batch step. Pure: the caller passes `now`.
import { factConfidence, groupEvidence, dayOf, type Group } from "./confidence";
import type { BeliefStatus, Evidence, FactType, Origin } from "./types";

export const NEVER_INFERRED = ["health", "mood", "religion", "politics", "sexuality", "ethnicity", "money", "pregnancy", "age"] as const;

export interface FactState {
  fact_type: FactType;
  belief_status: BeliefStatus | null;
  blocked_until: string | null;
  evidence: Evidence[];
  /** True when a person said the fact is wrong (belief_status contradicted). */
  contradicted?: boolean;
  /** "prefers X with the robot" is its own claim with its own prior and rule. */
  variant?: "speaks" | "prefers";
  /** Set while consolidation is on: a candidate may not be confirmed by observation until a pass has looked for the opposite. */
  require_exposure?: boolean;
}

export interface Verdict { status: BeliefStatus; confidence: number; origin: Origin; groups: number; reason: string; /** A guess that may only prompt a question to the person it is about. */ prompt_question?: boolean; /** Held at candidate until a consolidation pass looks for the opposite. */ held_for_exposure?: boolean }

/** Owner decision (2026-12-26): device_brand stays at 0.8. Hobby and taste keep the 0.9 floor, so observation alone never confirms them (three sessions reach 0.88, three uses 0.82); only the person's own word does.
 * Confirmation floor per type. 0.9 unless the type's own rule is the real gate: two independent logo reads can reach at most 0.82. */
export const CONFIRM_MIN: Partial<Record<FactType, number>> = { device_brand: 0.8 };
export const confirmMin = (t: FactType): number => CONFIRM_MIN[t] ?? 0.9;

/** Evidence the person's clothing or a gift supplied for a taste: it can only prompt a question, never count toward a group. */
export const CUE_PREFIX = "cue:";
/** A logo shown inside a program or an ad says nothing about the device. */
export const IN_PROGRAM_PREFIX = "in_program:";
export const isCue = (e: Evidence) => !!e.source_ref?.startsWith(CUE_PREFIX);
const isInProgram = (e: Evidence) => !!e.source_ref?.startsWith(IN_PROGRAM_PREFIX);
/** The evidence that counts toward groups for this type. Cues and in-program logos stay stored but are ignored. */
export function countedEvidence(type: FactType, ev: Evidence[]): Evidence[] {
  if (type === "taste") return ev.filter((e) => !isCue(e));
  if (type === "device_brand") return ev.filter((e) => !isInProgram(e));
  return ev;
}
/** A marker entry (consolidation's own bookkeeping) carries no weight and is never evidence. */
export const isMarkerEntry = (e: Evidence) => e.source_id.startsWith("consolidation-");

/** May the robot say this aloud as a fact to the person it is about? Only a confirmed fact. */
export const maySayAloud = (status: BeliefStatus | null): boolean => status === "confirmed";
/** May it tell a third person? Confirmed only, and a routine is never said to anyone else. */
export const mayTellOthers = (type: FactType, status: BeliefStatus | null): boolean => status === "confirmed" && type !== "routine";

/** Some window of `windowDays` calendar days holds at least `min` of the given distinct days. */
function denseWindow(days: string[], min: number, windowDays: number): boolean {
  const ts = [...new Set(days)].sort().map((d) => Date.parse(d));
  for (let i = 0; i + min - 1 < ts.length; i++) if ((ts[i + min - 1]! - ts[i]!) / 86_400_000 <= windowDays - 1) return true;
  return false;
}

const told = (e: Evidence) => !!e.told;
const supporting = (g: Group) => g.capped > 0;

function liveGroups(ev: Evidence[]): Group[] { return groupEvidence(ev).filter(supporting); }
function distinctDays(groups: Group[], pred: (g: Group) => boolean = () => true): number {
  return new Set(groups.filter(pred).map((g) => g.day)).size;
}
const secondsIn = (g: Group) => g.entries.reduce((s, e) => s + (e.duration_s ?? 0), 0);
const spanDays = (days: string[]) => days.length < 2 ? 0 : (Date.parse(days.sort()[days.length - 1]!) - Date.parse(days[0]!)) / 86_400_000;

/** The strongest origin the evidence has had. Never upgraded by repetition: it reads kinds, not counts. */
export function originOf(ev: Evidence[]): Origin {
  if (ev.some((e) => e.told === "self")) return "told_self";
  if (ev.some((e) => e.told === "adult")) return "told_adult";
  if (ev.some((e) => e.kind === "lookup")) return "looked_up";
  if (ev.some((e) => e.kind === "observation")) return "observed";
  return "inferred";
}

/** A fact whose value was denied. Contrary evidence is a negative group or a contradiction/prediction_failed entry. */
function hasContrary(ev: Evidence[]): boolean {
  return ev.some((e) => e.kind === "contradiction" || e.kind === "prediction_failed");
}

function typeRule(f: FactState, groups: Group[], conf: number): boolean {
  const ev = f.evidence;
  const obs = groups.filter((g) => !g.told);
  switch (f.fact_type) {
    case "name": return false; // told only: a told entry confirms before this runs
    case "relationship": return false; // kin terms told only
    case "residency": return false; // an adult confirms; observation stays candidate
    case "language":
      if (f.variant === "prefers") return distinctDays(obs, (g) => g.entries.some((e) => e.modality === "speech_language")) >= 3;
      return distinctDays(obs, (g) => secondsIn(g) >= 20) >= 2;
    case "device_brand": {
      // Separate looks: distinct sources, and two groups carry the confidence (one capped group alone never reaches the floor).
      const looks = new Set(ev.filter((e) => e.kind === "observation" && e.modality === "vision_object" && (e.score ?? 0) >= 0.8).map((e) => e.source_id)).size;
      const lookup = ev.some((e) => e.kind === "lookup");
      return looks >= 2 || (looks >= 1 && lookup);
    }
    case "activity_event": {
      // Schema fast path (design "Promotion rules"): a confirmed fact predicts this one, so one clean reading of it is enough.
      if (ev.some((e) => e.kind === "inference") && ev.some((e) => e.kind === "observation")) return true;
      const clean = groups.some((g) => !g.told && secondsIn(g) >= 600 && g.entries.some((e) => e.kind === "observation" && e.identity_level === "two_signal"));
      const families = new Set(groups.map((g) => g.family));
      // A detail read off a screen (a title) needs two modalities: a recognizer and a lookup, or two distinct families.
      const detail = ev.some((e) => e.modality === "vision_text");
      return clean && (!detail || families.size >= 2);
    }
    case "hobby": {
      const sessions = obs.filter((g) => secondsIn(g) >= 600);
      const days = [...new Set(sessions.map((g) => g.day))];
      const last = days.sort().at(-1);
      const within30 = last ? days.filter((d) => (Date.parse(last) - Date.parse(d)) / 86_400_000 <= 30) : [];
      return within30.length >= 3;
    }
    case "taste": {
      const days = [...new Set(obs.map((g) => g.day))];
      const toldDays = new Set(groups.filter((g) => g.told).map((g) => g.day));
      return (obs.length >= 3 && spanDays(days) >= 14) || toldDays.size >= 2 || (toldDays.size >= 1 && obs.length >= 1);
    }
    case "routine": return denseWindow(obs.map((g) => g.day), 5, 14);
  }
}

/** Evaluate a fact's standing from its evidence. A sensitive-kind inference never reaches here (see `mayInfer`). */
export function evaluate(f: FactState, now: string): Verdict {
  const stored = f.evidence;
  const cues = f.fact_type === "taste" && stored.some(isCue);
  f = { ...f, evidence: countedEvidence(f.fact_type, stored).filter((e) => !isMarkerEntry(e)) };
  const ev = f.evidence;
  const v = evaluateCounted(f, ev, now);
  const out: Verdict = cues && v.status === "seen_once" ? { ...v, prompt_question: true } : v;
  // The hold: observation alone does not promote a candidate that no pass has tried to contradict. Told evidence is exempt.
  if (f.require_exposure && out.status === "confirmed" && !ev.some((e) => e.told) && !stored.some((e) => e.source_id === "consolidation-opposite")) {
    return { ...out, status: "candidate", held_for_exposure: true, reason: "not yet looked at for the opposite" };
  }
  return out;
}

function evaluateCounted(f: FactState, ev: Evidence[], now: string): Verdict {
  const groups = liveGroups(ev);
  const conf = factConfidence(f.fact_type, ev, { now, halfLifeDays: f.variant === "prefers" ? 90 : undefined });
  const origin = originOf(ev);
  const base = { confidence: conf, origin, groups: groups.length };
  if (f.contradicted || f.belief_status === "contradicted") return { ...base, status: "contradicted", reason: "a person said it is wrong" };
  if (conf < 0.3 && ev.length > 0 && (f.belief_status === "confirmed" || f.belief_status === "candidate" || f.belief_status === "expired")) return { ...base, status: "expired", reason: "confidence under 0.3" };
  const toldEv = ev.filter(told);
  // A statement by the person or a confirmed adult confirms at once, except where the table says otherwise (taste, doubtful words).
  if (toldEv.length) {
    const sincere = toldEv.filter((e) => !e.doubtful);
    if (f.fact_type === "taste") {
      if (typeRule(f, groups, conf) && !hasContrary(ev) && conf >= confirmMin("taste")) return { ...base, status: "confirmed", reason: "taste told twice or told and seen" };
    } else if (sincere.length && !hasContrary(ev)) {
      return { ...base, status: "confirmed", reason: "told by the person or a confirmed adult" };
    }
  }
  if (f.fact_type === "name") return { ...base, status: groups.length ? "seen_once" : "seen_once", reason: "a name is told only" };
  const rule = typeRule(f, groups, conf);
  const hasPrediction = groups.some((g) => g.family === "prediction");
  if (conf >= confirmMin(f.fact_type) && rule && !hasContrary(ev)) return { ...base, status: "confirmed", reason: "the type's rule and its confidence floor" };
  if (conf >= 0.5 && (groups.length >= 2 || (groups.length >= 1 && hasPrediction))) return { ...base, status: "candidate", reason: "two groups or one plus a passed prediction" };
  return { ...base, status: "seen_once", reason: "one evidence group" };
}

/** Maintenance of standing over time (design "Decay, forgetting"): confirmed under 0.7 returns to candidate, under 0.3 expires. */
export function settle(f: FactState, now: string, lastEvidenceAt: string): { status: BeliefStatus; delete: boolean; stillTrue: boolean } {
  const v = evaluate(f, now);
  const ageDays = (Date.parse(now) - Date.parse(lastEvidenceAt)) / 86_400_000;
  if (f.belief_status === "contradicted") return { status: "contradicted", delete: false, stillTrue: false };
  if (v.status === "expired" || v.confidence < 0.3 && f.belief_status !== "seen_once") return { status: "expired", delete: false, stillTrue: false };
  if (f.belief_status === "confirmed" && v.confidence < 0.7) return { status: "candidate", delete: false, stillTrue: true };
  if (f.belief_status === "seen_once" && ageDays > 30 && v.groups < 2) return { status: "seen_once", delete: true, stillTrue: false };
  if (f.belief_status === "candidate" && ageDays > 90) return { status: "candidate", delete: true, stillTrue: false };
  return { status: v.status === "confirmed" && f.belief_status !== "confirmed" ? v.status : (f.belief_status ?? v.status), delete: false, stillTrue: false };
}

/** Observation may not relearn a fact a person called wrong until `blocked_until`. Only the person saying the opposite can. */
export function mayRelearn(f: { blocked_until: string | null }, now: string, source: "observed" | "told"): boolean {
  if (source === "told") return true;
  return !f.blocked_until || Date.parse(now) >= Date.parse(f.blocked_until);
}

export function blockUntil(now: string, days = 180): string {
  return new Date(Date.parse(now) + days * 86_400_000).toISOString();
}

/** The never-inferred list: such a kind is stored only when the person says it, and then as sensitive. */
export function mayInfer(kind: string): boolean {
  return !(NEVER_INFERRED as readonly string[]).includes(kind);
}

/** An inferred fact may not serve as evidence for another until confirmed (NELL drift). */
export function mayDeriveFrom(parent: { belief_status: BeliefStatus | null }): boolean {
  return parent.belief_status === "confirmed";
}

export { dayOf };
