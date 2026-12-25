// HUM-MOOD-01: the companion's own mood after a talk. How a person's last turns felt leaves the companion a little concerned or glad
// for a few hours, in every conversation with that person on any surface, so it can sound like the same someone an hour later.
// Only a label, a strength and a time are kept, in this process's memory like the scene and the tone hints: never the person's words,
// never written to disk, never logged. A child's talk leaves no mood. The mood reaches the model as a typed self fact (SELF-01),
// so it is a reading with a source and an age, not something to invent. A restart forgets it; a stored record is backlog (spec first).
import type { SelfFact } from "@/lib/selfFacts";
import type { Emotion, Intensity } from "@/lib/turnSignal";

export type CompanionMood = "concerned" | "glad";

const MOOD_WINDOW_MS = 6 * 3600_000;
const FADING_AFTER_MS = 3 * 3600_000;

const SAD = new Set<Emotion>(["sadness", "sad", "fear"]);
const HAPPY = new Set<Emotion>(["happiness", "happy", "excited", "proud"]);

const moods = new Map<string, { mood: CompanionMood; strong: boolean; at: number }>();

/** Record what this turn felt like for this person. Only a clear, moderate or high feeling changes the mood; a neutral turn keeps it. */
export function noteTurnMood(personId: string, signal: { expressed_emotion: Emotion; emotion_intensity: Intensity }, adult: boolean, now: number): void {
  if (!adult || (signal.emotion_intensity !== "moderate" && signal.emotion_intensity !== "high")) return;
  const mood: CompanionMood | null = SAD.has(signal.expressed_emotion) ? "concerned" : HAPPY.has(signal.expressed_emotion) ? "glad" : null;
  if (mood) moods.set(personId, { mood, strong: signal.emotion_intensity === "high", at: now });
}

/** The mood as a self fact, or null with none kept or the window over. */
export function moodFact(personId: string, now: number): SelfFact | null {
  const found = moods.get(personId);
  if (!found) return null;
  const age = now - found.at;
  if (age < 0 || age > MOOD_WINDOW_MS) { moods.delete(personId); return null; }
  const strength = age > FADING_AFTER_MS ? "a little" : found.strong ? "quite" : "somewhat";
  const why = found.mood === "concerned" ? "because an earlier talk with this person felt heavy" : "because an earlier talk with this person felt good";
  return { key: "mood", value: `${strength} ${found.mood}, ${why}; let it color your tone lightly and do not announce it`, source: "earlier talk", ageSeconds: Math.round(age / 1000) };
}

export function __resetCompanionMoodForTests(): void { moods.clear(); }
