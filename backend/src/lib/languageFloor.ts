// PERCEPT-53: which language the reply is spoken in. The speech engine tags every utterance with a language, but a cough, a hum or one
// stray word is tagged too, and must never flip the voice. A switch needs a few real words and either a confident engine or a second
// phrase in a row that agrees. The next ordinary phrase in the home language returns the voice home. In memory only, per conversation.

/** Words a person says to fill a pause or clear the throat: sounds, not language. */
const FILLER = /^(?:a+h+|h+m+|m+|m*h+m+|u+h+m*|u+m+|e+h+|e+r+m*|o+h+|o+o+h+|a+a+h+|h+u+h+|t+s+k+)$/i;
/** A confident engine reading: one phrase may switch the voice alone. */
export const CONFIDENT = 0.85;
/** Words a phrase needs before it may switch the voice, and before it counts as an ordinary phrase at all. */
export const SWITCH_WORDS = 3;
export const ORDINARY_WORDS = 2;

/** Letters-only words of a transcript, leaving out bracketed sounds like [cough] and fillers like "mm". */
export function realWordCount(text: string): number {
  const spoken = text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ");
  return (spoken.match(/\p{L}+/gu) ?? []).filter((word) => word.length >= 2 && !FILLER.test(word) && /[aeiouyáéíóúàèìòùâêîôûãõäëïöü]/i.test(word)).length;
}

export type LanguageFloor = { current: string | undefined; pending: string | undefined };

export function newLanguageFloor(): LanguageFloor {
  return { current: undefined, pending: undefined };
}

function base(language: string | undefined): string | undefined {
  const tag = language?.toLowerCase().split("-")[0];
  return !tag || tag === "und" ? undefined : tag;
}

/**
 * The language to speak the reply in after this utterance, or undefined for the home language. `home` is the household's own language,
 * which never needs a switch.
 */
export function nextSpokenLanguage(floor: LanguageFloor, heard: { text: string; language?: string; confidence?: number }, home = "en"): string | undefined {
  const words = realWordCount(heard.text);
  if (words < ORDINARY_WORDS) return floor.current;          // a hum, a cough or one word changes nothing
  const language = base(heard.language);
  if (!language) return floor.current;                       // the engine could not tell: leave it as it was
  if (language === base(home)) {                             // an ordinary phrase at home: the voice goes home
    floor.current = undefined;
    floor.pending = undefined;
    return undefined;
  }
  if (language === floor.current) {
    floor.pending = undefined;
    return floor.current;
  }
  if (words >= SWITCH_WORDS && ((heard.confidence ?? 0) >= CONFIDENT || floor.pending === language)) {
    floor.current = language;
    floor.pending = undefined;
    return language;
  }
  if (words >= SWITCH_WORDS) floor.pending = language;
  return floor.current;
}
