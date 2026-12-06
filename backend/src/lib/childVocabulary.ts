// Note 18.7 (fourth review round): a child's song may only contain words from a vetted children's vocabulary. Every detector for "is this a real person" kept
// failing (a famous name that is also an ordinary word, a handle made of dictionary words, a name typed in lowercase), so for a child the question is turned
// around: a word is kept only when it is on a list of ordinary words, and everything else becomes a plain phrase (`childNames.ts`). The lists are data, each
// with its source and licence, and hold no names of people:
//   - `wordlists/childVocabulary.json`: the most common English words (SCOWL levels 10 and 20, about 10,900 words with their inflections),
//   - `wordlists/childVocabularyExtra.json`: the hand-written animals, foods, nature, vehicles, family roles, feelings, colors, numbers, places, music words and
//     sounds a children's song uses that the base lacks (a few thousand more with their plurals and verb forms),
//   - `wordlists/childBlocklist.json`: the single names, surnames and handles of a few hundred of the most famous real people, and their two-word names. It is
//     consulted FIRST: a word that is a person's name for the public (trump, bush, ninja, pope, washington) is a name here even though it is also a word.
import base from "./wordlists/childVocabulary.json";
import extra from "./wordlists/childVocabularyExtra.json";
import blocklist from "./wordlists/childBlocklist.json";

const split = (text: string): string[] => text.toLowerCase().replace(/[’]/g, "'").split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/^'+|'+$/g, "")).filter(Boolean);

/** A short word that doubles its last letter before -ed and -ing ("hop", "clap", "stop"). */
const consonantVowelConsonant = (w: string) => /^[^aeiou]{1,2}[aeiou][^aeiouwxy]$/.test(w);
function plural(w: string): string {
  if (/(?:s|x|z|ch|sh)$/.test(w)) return `${w}es`;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  return `${w}s`;
}
function verbForms(w: string): string[] {
  const ed = /e$/.test(w) ? `${w}d` : /[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}ied` : consonantVowelConsonant(w) ? `${w}${w.at(-1)}ed` : `${w}ed`;
  const ing = /ie$/.test(w) ? `${w.slice(0, -2)}ying` : /[^eoy]e$/.test(w) ? `${w.slice(0, -1)}ing` : consonantVowelConsonant(w) ? `${w}${w.at(-1)}ing` : `${w}ing`;
  return [w, plural(w), ed, ing];
}

/** Words that are never a person but are capitalized in a song: titles, holidays, planets, continents, oceans. Kept in any capitalization. */
export const PROPER_OK: ReadonlySet<string> = new Set(split(extra.properOk));

/** The names (single words) a child's song may not contain, in any case; plurals and possessives are read too. */
const BLOCKED: ReadonlySet<string> = new Set(Object.values(blocklist.words).flatMap((list) => split(list)));
/** Two-word names ("donald trump", "bill gates"), the words joined by one space. */
const BLOCKED_PHRASES: ReadonlySet<string> = new Set(blocklist.phrases.map((p) => split(p).join(" ")));

const stemOf = (word: string) => word.replace(/'s$/, "");
/** Whether this word is the name of a famous person or a handle (the blocklist), in any capitalization, plural or possessive. */
export function isBlockedWord(raw: string): boolean {
  const word = stemOf(raw.toLowerCase().replace(/[’]/g, "'"));
  return BLOCKED.has(word) || BLOCKED.has(word.replace(/e?s$/, "")) || BLOCKED.has(word.replace(/s$/, ""));
}
/** The spans of a text that are a blocked two-word name ("Bill Gates", "bill   gates"); positions in `text`. */
export function blockedPhraseSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, word: stemOf(m[0].toLowerCase().replace(/[’]/g, "'")) }));
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const [a, b] = [tokens[i]!, tokens[i + 1]!];
    if (/^[\s.\-]*$/.test(text.slice(a.end, b.start)) && BLOCKED_PHRASES.has(`${a.word} ${b.word}`)) spans.push({ start: a.start, end: b.end });
  }
  return spans;
}

const NOUN_LISTS = Object.values(extra.nouns).flatMap((list) => split(list));
/** The common nouns of the hand-written list (singular), for a capitalized "the Bunny" in a song. */
export const EXTRA_NOUNS: ReadonlySet<string> = new Set(NOUN_LISTS.filter((w) => !isBlockedWord(w)));

const VOCABULARY: ReadonlySet<string> = (() => {
  const out = new Set<string>();
  const add = (word: string) => { if (word && !isBlockedWord(word)) out.add(word); };
  for (const w of split(base.words)) add(w);
  for (const w of NOUN_LISTS) { add(w); add(plural(w)); }
  for (const w of split(extra.verbs)) for (const form of verbForms(w)) add(form);
  for (const list of [extra.describing, extra.numbers, extra.timeWords, extra.sounds, extra.function, extra.properOk]) for (const w of split(list)) add(w);
  return out;
})();

const CONTRACTION_SUFFIX = /^(.+?)(?:n't|'ll|'re|'ve|'d|'m|'s)$/;
const WHOLE_CONTRACTIONS = new Set(["can't", "won't", "ain't", "y'all", "o'clock", "ma'am", "let's", "'cause", "cause", "ya'll", "gonna", "wanna", "gotta", "kinda", "sorta", "lemme", "gimme", "dunno", "c'mon", "cmon", "ol'", "ol"]);
/** Sounds a song makes that no dictionary lists, and the repeated syllables of a sing-along ("lalala", "nanana", "doo doo"). */
export const VOCAL = /^(?:(?:o+h+|a+h+|e+h+|u+h+|m{2,}|h+m+|w+o+h?o*|y+e+a+h*|yay|hey|hoo+ray|ha+|he+|ho+|oo+|ee+|ah+|ding|dong|tra|sh+)|(?:la|na|da|do|doo|ba|ha|ho|hey|oh|ooh|dum|dee|dah|pa|rum|pum|tum|boom|bam|bop|fa|sha|woo|yo|yay|mm|hm|ee|oo|ah|ay|ey|di|dum|bom|ti|tee|tu)+)$/;

/** Whether a word is on the children's vocabulary: the lists, an inflection or contraction of a listed word, or a vocal sound. The blocklist wins over all of it. */
export function inVocabulary(raw: string): boolean {
  const word = raw.toLowerCase().replace(/[’]/g, "'");
  if (isBlockedWord(word)) return false;
  if (/^\d+(?:st|nd|rd|th|s)?$/.test(word) || VOCAL.test(word) || VOCABULARY.has(word) || WHOLE_CONTRACTIONS.has(word)) return true;
  const possessive = stemOf(word);
  if (possessive !== word) return VOCABULARY.has(possessive) || VOCAL.test(possessive);
  const contraction = CONTRACTION_SUFFIX.exec(word);
  if (contraction) return VOCABULARY.has(contraction[1]!) || (word.endsWith("n't") && VOCABULARY.has(`${contraction[1]}n`));
  // "singin'" and "runnin'" lose the g.
  if (/in$/.test(word) && VOCABULARY.has(`${word}g`)) return true;
  return false;
}

/** For tests and reports: how many words each list holds. */
export function vocabularySize(): number { return VOCABULARY.size; }
