// COMP-16: a household's pronunciation fixes. Applied to the final spoken text only, in the one step before the speech engine
// (lib/tts.ts), so written and stored text never change and every surface that speaks gets the same fix.
export const PRONUNCIATIONS_KEY = "voice.pronunciations";
export const PRONUNCIATION_MAX_ENTRIES = 200;
export const PRONUNCIATION_MAX_WORD = 40;
export const PRONUNCIATION_MAX_SAY_AS = 80;

export interface Pronunciation { word: string; say_as: string }

// Plain text only: no markup, brackets (a speech tag such as "[laugh]") or control characters.
const NOT_PLAIN = /[<>\[\]{}`\u0000-\u001f\u007f]/;
const isPlain = (value: string) => !NOT_PLAIN.test(value);

/** The plain-words problem with a pronunciation list, or null when it is fine. Used by the setting's write check. */
export function pronunciationsProblem(value: unknown): string | null {
  if (!Array.isArray(value)) return "Pronunciations are a list of words with how to say each one.";
  if (value.length > PRONUNCIATION_MAX_ENTRIES) return `Home keeps at most ${PRONUNCIATION_MAX_ENTRIES} pronunciations. Remove one before adding another.`;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || typeof (entry as Pronunciation).word !== "string" || typeof (entry as Pronunciation).say_as !== "string") return "Each pronunciation needs a word and how to say it.";
    const { word, say_as } = entry as Pronunciation;
    if (word.trim().length === 0 || say_as.trim().length === 0) return "Each pronunciation needs a word and how to say it. Fill in both or remove the row.";
    if (word.length > PRONUNCIATION_MAX_WORD) return `The word "${word.slice(0, 20)}..." is too long. Use ${PRONUNCIATION_MAX_WORD} characters or fewer.`;
    if (say_as.length > PRONUNCIATION_MAX_SAY_AS) return `"How to say it" for "${word}" is too long. Use ${PRONUNCIATION_MAX_SAY_AS} characters or fewer.`;
    if (!isPlain(word) || !isPlain(say_as)) return `"${word}" has symbols Home cannot say, such as < > [ ] { } or a backtick. Spell it out in plain letters.`;
    const folded = word.trim().toLocaleLowerCase();
    if (seen.has(folded)) return `"${word}" is in the list twice. Keep one.`;
    seen.add(folded);
  }
  return null;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");

/** Whole-word, case-insensitive replacement, longest word first, in one pass so a replacement is never expanded again. An empty list returns the text as is. */
export function applyPronunciations(text: string, list: readonly Pronunciation[]): string {
  const entries = list.filter((entry) => entry && typeof entry.word === "string" && typeof entry.say_as === "string" && entry.word.trim().length > 0);
  if (entries.length === 0 || text.length === 0) return text;
  const byWord = new Map<string, string>();
  for (const entry of entries) { const key = entry.word.trim().toLocaleLowerCase(); if (!byWord.has(key)) byWord.set(key, entry.say_as); }
  const words = [...byWord.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  return text.replace(pattern, (match) => byWord.get(match.toLocaleLowerCase()) ?? match);
}
