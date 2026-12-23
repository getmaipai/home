// COMP-07 (RULES.md rule 14, second exception): the one voice block a written chat turn may end with. Built from the companion's
// plain name and its TYPED fields only (formality, humor, warmth, engagement, filler density). No free text from a companion record is
// ever read here: not the tagline, backstory, behavior lines, example lines or tic lines. 40 words at most, enforced by truncating at a
// word boundary. A voice changes wording only; it never loosens a gate.
import { DEFAULT_PERSONA, type Persona } from "@/lib/persona";

export const VOICE_BLOCK_MAX_WORDS = 40;
const DEFAULT_NAME = "MaiPai";
const FORMALITY = { casual: "Speak casually.", neutral: "Speak plainly.", formal: "Speak formally." } as const;
const HUMOR = { low: "No jokes.", medium: "Light humor.", high: "Be playful." } as const;
const WARMTH = { low: "Be matter-of-fact.", medium: "Be friendly.", high: "Be warm." } as const;
const ENGAGEMENT = { brief: "Keep it brief.", balanced: "", curious: "Ask a caring follow-up when it helps." } as const;
const FILLER = { none: "", light: "", frequent: "Use casual asides." } as const;
const CLOSING = "Wording only: never change what you do, refuse or report.";
/** Letters, digits and single spaces, three words and 24 characters at most: a name, not a sentence. */
const PLAIN_NAME = /^(?=.{1,24}$)[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}]*){0,2}$/u;

const pick = <T extends Record<string, string>>(table: T, key: unknown, fallback: keyof T): string => (typeof key === "string" && Object.hasOwn(table, key) ? table[key as keyof T] : table[fallback]) as string;

function capWords(text: string, max: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  const cut = words.slice(0, max).join(" ").replace(/[,;:\s]+$/, "");
  return /[.!?]$/.test(cut) ? cut : `${cut}.`;
}

/** The block for this companion, or null for the default assistant (no companion chosen). */
export function companionVoiceBlock(persona: Pick<Persona, "id" | "display_name" | "formality" | "engagement" | "filler_density" | "social">): string | null {
  if (persona.id === DEFAULT_PERSONA.id) return null;
  const name = typeof persona.display_name === "string" && PLAIN_NAME.test(persona.display_name) ? persona.display_name : DEFAULT_NAME;
  const parts = [`Your name is ${name}.`, pick(FORMALITY, persona.formality, "neutral"), pick(HUMOR, persona.social?.humor, "medium"), pick(WARMTH, persona.social?.warmth, "medium"), pick(ENGAGEMENT, persona.engagement, "balanced"), pick(FILLER, persona.filler_density, "none"), CLOSING];
  return capWords(parts.filter(Boolean).join(" "), VOICE_BLOCK_MAX_WORDS);
}
