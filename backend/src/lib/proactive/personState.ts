// STATE-01: from cues to a state guess, as a housemate would. Pure: no I/O, nothing stored, no frame or audio here.
// A state needs two independent kinds of cue for "medium"; words that name it count as "high"; a face guess may add to a
// state but never creates one; a duration state (sitting, phone, silence, late) is a fact once its threshold passes.
import { isChildBand } from "@/lib/audience";
export type StateSignal = "fall" | "cry_for_help" | "no_answer" | "sad" | "crying" | "angry" | "exhausted" | "sick" | "lonely" | "sitting_long" | "phone_long" | "up_late" | "skipped_meal" | "long_silence" | "happy" | "bored" | "child_up_late" | "arriving_upset" | "struggling";
export type Confidence = "low" | "medium" | "high";
export type CueKind = "pose" | "sound" | "voice_tone" | "words" | "face" | "time" | "sensor" | "movement";

export interface Cue { kind: CueKind; name: string; /** Minutes the cue has held, for duration cues. */ minutes?: number }
export interface PersonFacts {
  band: "adult" | "teen" | "child";
  /** Minutes past the person's usual bedtime, negative before it. Null when unknown. */
  minutesPastBedtime: number | null;
  /** Thresholds the person set for the duration nudges. Null when they did not opt in. */
  phoneMinutes: number | null;
  sitMinutes: number | null;
}
export interface StateGuess { signal: StateSignal; confidence: Confidence; since: number; evidence: CueKind[] }

const has = (cues: readonly Cue[], kind: CueKind, name: string): boolean => cues.some((c) => c.kind === kind && c.name === name);
const minutesOf = (cues: readonly Cue[], kind: CueKind, name: string): number => cues.find((c) => c.kind === kind && c.name === name)?.minutes ?? 0;
const kindsOf = (cues: readonly Cue[], names: readonly [CueKind, string][]): CueKind[] => {
  const kinds = new Set<CueKind>();
  for (const [kind, name] of names) if (has(cues, kind, name)) kinds.add(kind);
  return [...kinds];
};

/** Words that name a state count for themselves ("I'm exhausted"). */
const WORD_STATES: Record<string, StateSignal> = { exhausted: "exhausted", tired: "exhausted", sick: "sick", bored: "bored", help: "cry_for_help", struggling: "struggling", nobody_calls: "lonely", sad: "sad" };

export function readState(cues: readonly Cue[], person: PersonFacts, now: number): StateGuess[] {
  const out: StateGuess[] = [];
  const add = (signal: StateSignal, confidence: Confidence, evidence: CueKind[], since = now) => { if (!out.some((g) => g.signal === signal)) out.push({ signal, confidence, since, evidence }); };

  // Danger first: it never waits for a second cue the way a mood does.
  if (has(cues, "words", "help")) add("cry_for_help", "high", ["words"]);
  const lying = has(cues, "pose", "on_floor") && !has(cues, "movement", "getting_up");
  if (lying && (has(cues, "sound", "thud") || minutesOf(cues, "pose", "on_floor") >= 0.1)) add("fall", has(cues, "sound", "thud") ? "high" : "medium", kindsOf(cues, [["pose", "on_floor"], ["sound", "thud"]]));
  if (has(cues, "sensor", "no_answer_after_check")) add("no_answer", "high", ["sensor"]);

  // Duration facts: high once the person's own threshold passes. No threshold means they did not opt in: no guess.
  if (person.phoneMinutes != null && minutesOf(cues, "pose", "phone_in_hand") >= person.phoneMinutes) add("phone_long", "high", ["pose"]);
  if (person.sitMinutes != null && minutesOf(cues, "movement", "still_seated") >= person.sitMinutes) add("sitting_long", "high", ["movement"]);
  if (person.minutesPastBedtime != null && person.minutesPastBedtime > 0 && has(cues, "movement", "moving")) add(isChildBand(person.band) ? "child_up_late" : "up_late", "high", ["time", "movement"]);
  if (has(cues, "sensor", "no_movement_vs_routine")) add("long_silence", "medium", ["sensor", "time"]);

  // Mood and body states: two independent cue kinds for medium, words alone for high. A face is only ever a vote.
  const strong = (signal: StateSignal, names: [CueKind, string][]) => {
    const kinds = kindsOf(cues, names);
    const wordsName = Object.entries(WORD_STATES).find(([w, s]) => s === signal && has(cues, "words", w));
    if (wordsName) return add(signal, "high", ["words", ...kinds.filter((k) => k !== "words")]);
    if (kinds.length >= 2) add(signal, "medium", kinds);
  };
  if (has(cues, "sound", "crying")) add("crying", has(cues, "pose", "face_in_hands") || has(cues, "pose", "slumped") ? "high" : "medium", kindsOf(cues, [["sound", "crying"], ["pose", "face_in_hands"], ["pose", "slumped"]]));
  strong("sad", [["pose", "slumped"], ["voice_tone", "flat"], ["sound", "sigh"], ["movement", "slow"]]);
  strong("angry", [["voice_tone", "raised"], ["sound", "slam"], ["movement", "pacing_fast"]]);
  strong("exhausted", [["sound", "yawn"], ["pose", "slumped"], ["time", "late_or_long_day"]]);
  strong("sick", [["sound", "cough"], ["sound", "sniff"], ["voice_tone", "hoarse"], ["time", "home_on_workday"]]);
  strong("happy", [["sound", "laughter"], ["sound", "cheering"], ["voice_tone", "bright"]]);
  strong("struggling", [["words", "struggling"], ["movement", "repeated_tries"], ["sound", "muttering"]]);
  strong("bored", [["words", "bored"], ["movement", "wandering"], ["sound", "sigh"]]);
  strong("lonely", [["words", "nobody_calls"], ["time", "days_no_visitor"], ["time", "long_tv_stretch"]]);
  strong("arriving_upset", [["sound", "slam"], ["movement", "fast_steps"], ["voice_tone", "tight"]]);

  // A face guess may add to a state that already exists, never create one.
  for (const guess of out) if (guess.confidence !== "high" && has(cues, "face", guess.signal) && !guess.evidence.includes("face")) guess.evidence = [...guess.evidence, "face"];
  return out;
}
