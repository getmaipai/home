// SPEECH-STYLE-02 (docs/design/companion-speech-style-2026-10-25.md): the companion's speech style as the planner reads it.
// A style is a rate plus the sounds the companion picks from the master list (spec/voice/speech-sounds.json) and any household-written
// custom sounds. Pure data in, pure data out: voiceCues.ts places the sounds, routes/tts.ts resolves the style for the turn's companion.
import { SPEECH_RATES, soundById, type SpeechRate } from "@maipai/spec/voice/ts/speechSounds.js";
import type { Persona } from "@/lib/persona";

export type HesitationMaster = "off" | "light" | "natural";

/** One sound the companion may say, with its weight. Tags are engine tag names; fillers and interjections are the text spoken. */
export interface StyledSound {
  id: string;
  kind: "filler" | "interjection" | "tag";
  text: string;
  where: readonly string[];
  on: readonly string[];
  weight: number;
}

export interface ResolvedSpeechStyle {
  /** The companion's (or the household's) chosen rate; undefined means "use the household master level". */
  rate: SpeechRate | undefined;
  sounds: readonly StyledSound[];
}

/** A companion with no vocabulary of its own keeps today's two fillers, now named master entries (design, Supersedes). */
const DEFAULT_SOUND_IDS = ["hmm", "well"] as const;

function fromMaster(id: string, weight: number): StyledSound | null {
  const sound = soundById(id);
  return sound ? { id: sound.id, kind: sound.kind, text: sound.text, where: sound.where, on: sound.on, weight } : null;
}

type PersonaStyle = NonNullable<Persona["speech_style"]>;

/**
 * The style for one spoken turn. `householdRate` is `companion.speech_rate.<id>` ("default" or unset keeps the companion's own rate).
 * Returns null when there is nothing to apply (no style and no household rate), which leaves today's behavior untouched.
 */
export function resolveSpeechStyle(style: PersonaStyle | undefined, householdRate: unknown): ResolvedSpeechStyle | null {
  const chosen = typeof householdRate === "string" && (SPEECH_RATES as readonly string[]).includes(householdRate) ? (householdRate as SpeechRate) : undefined;
  if (!style && !chosen) return null;
  const rate = chosen ?? style?.rate;
  const listed: StyledSound[] = [];
  for (const ref of style?.sounds ?? []) {
    const sound = fromMaster(ref.id, ref.weight);
    if (sound) listed.push(sound);
  }
  for (const entry of style?.custom ?? []) listed.push({ id: entry.id, kind: entry.kind, text: entry.text, where: entry.where, on: entry.on ?? ["any"], weight: 1 });
  const sounds = listed.length > 0 ? listed : DEFAULT_SOUND_IDS.flatMap((id) => { const sound = fromMaster(id, 1); return sound ? [sound] : []; });
  return { rate, sounds };
}

const RATE_ORDER: readonly SpeechRate[] = ["none", "sparse", "light", "natural", "lively"];

/** The rate that applies: the household master (`voice.hesitations`) is the ceiling. Off is off, light caps at light, natural allows up to lively. */
export function effectiveRate(master: HesitationMaster, requested: SpeechRate | undefined): SpeechRate | "off" {
  if (master === "off") return "off";
  const ceiling: SpeechRate = master === "light" ? "light" : "lively";
  if (requested === undefined) return master;
  return RATE_ORDER.indexOf(requested) > RATE_ORDER.indexOf(ceiling) ? ceiling : requested;
}

/** The sound picked by weight from a roll in [0, 1). */
export function pickWeighted<T extends { weight: number }>(items: readonly T[], roll: number): T | undefined {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  if (items.length === 0 || total <= 0) return undefined;
  let at = roll * total;
  for (const item of items) { at -= item.weight; if (at < 0) return item; }
  return items[items.length - 1];
}

// Counts only (rule 6a): how many times each new situation rule fired, never the words or the transcript.
const ruleCounts = new Map<string, number>();
export function noteSpeechRule(rule: string): void { ruleCounts.set(rule, (ruleCounts.get(rule) ?? 0) + 1); }
export function speechRuleCounts(): Record<string, number> { return Object.fromEntries(ruleCounts); }
export function __resetSpeechRuleCountsForTests(): void { ruleCounts.clear(); }
