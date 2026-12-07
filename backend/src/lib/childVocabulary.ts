// Note 18.7 (fourth review round): a child's song may only contain words from a vetted children's vocabulary. Every detector for "is this a real person" kept
// failing (a famous name that is also an ordinary word, a handle made of dictionary words, a name typed in lowercase), so for a child the question is turned
// around: a word is kept only when it is on a list of ordinary words, and everything else becomes a plain phrase (`childNames.ts`). The lists are data, each
// with its source and licence, and hold no names of people:
//   - `wordlists/childVocabulary.json`: the most common English words (SCOWL levels 10 and 20, about 10,900 words with their inflections),
//   - `wordlists/childVocabularyExtra.json`: the hand-written animals, foods, nature, vehicles, family roles, feelings, colors, numbers, places, music words and
//     sounds a children's song uses that the base lacks (a few thousand more with their plurals and verb forms),
//   - `wordlists/childBlocklist.json`: the single names, surnames and handles of a few hundred of the most famous real people, and their two-word names. It is
//     consulted FIRST: a word that is a person's name for the public (trump, bush, ninja, pope, washington) is a name here even though it is also a word.
//     A two-word name is read in any order ("Gates, Bill", "Bill and Gates", with up to two filler words between). A name made of plain words ("Ice Cube", "Vanilla Ice",
//     "Kid Rock", "the Rock") is held only when it is capitalized as a name, and "Mr Bean" and "Dr King" in any case. The limit, said plainly: single plain words (ice, pink,
//     seal, rock, cash, bean, king) stay allowed, a lowercase "ice cube" or "the rock" is the plain thing, and a plain-word stage name that is not on the curated list is not caught.
//   - `wordlists/childAdultWords.json` (fifth review round): the adult words (sexual, violent, drug, hate, body-function and profane ones) and every word the
//     child band's own filters hold (the filter door's lists read at the child and teen bands, plus the single words of the content-policy data files, read at load).
//     They are SUBTRACTED from the lists above, so a child's song never keeps one, whatever the base list holds; `childVocabularyExtra.json` `rhymes` adds the nursery words
//     (wool, itsy, bitsy, hee, haw) AFTER that subtraction. A test pins that no vocabulary word is flagged by the content rules, the safety floor or the filter door.
import base from "./wordlists/childVocabulary.json";
import extra from "./wordlists/childVocabularyExtra.json";
import blocklist from "./wordlists/childBlocklist.json";
import adult from "./wordlists/childAdultWords.json";
import laneData from "./contentPolicy/data/lanes.v1.json";
import floorData from "./contentPolicy/data/floors.v1.json";
import termData from "./contentPolicy/data/terms.v1.json";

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

/** The comparative, the superlative and the adverb of a describing word ("tall": taller, tallest, tally no; "pretty": prettier, prettiest, prettily; "gentle": gentler, gentlest, gently). */
function degreeForms(w: string): string[] {
  const base = /[^aeiou]y$/.test(w) ? w.slice(0, -1) : /e$/.test(w) ? w.slice(0, -1) : w;
  const doubled = consonantVowelConsonant(w) ? `${w}${w.at(-1)}` : w;
  const [er, est] = /[^aeiou]y$/.test(w) ? [`${base}ier`, `${base}iest`] : /e$/.test(w) ? [`${w}r`, `${w}st`] : [`${doubled}er`, `${doubled}est`];
  const ly = /[^aeiou]y$/.test(w) ? `${base}ily` : /le$/.test(w) ? `${w.slice(0, -1)}y` : `${w}ly`;
  return [er, est, ly];
}

/** Words that are never a person but are capitalized in a song: titles, holidays, planets, continents, oceans. Kept in any capitalization. */
export const PROPER_OK: ReadonlySet<string> = new Set(split(extra.properOk));

/** The names (single words) a child's song may not contain, in any case; plurals and possessives are read too. */
const BLOCKED: ReadonlySet<string> = new Set(Object.values(blocklist.words).flatMap((list) => split(list)));
const stemOf = (word: string) => word.replace(/'s$/, "");

/**
 * The adult words (exact forms) and the stems (every word that starts with one): never part of a child's vocabulary. Three sources, no word typed twice by hand:
 * the committed list (`childAdultWords.json`: the sexual, profane, violent, drug, hate and body-function words, and the words the filter door held in the SCOWL base),
 * and the single words of the filters' own data files (the child unsafe terms, the sexual words, the content rules' terms), read here so a word added to a filter
 * leaves the vocabulary with it.
 */
const ADULT_WORDS: ReadonlySet<string> = new Set([
  ...[...Object.values(adult.words), adult.heldByBandFilters].flatMap((list) => split(list)),
  ...[...laneData.CHILD_UNSAFE_TERMS, ...floorData.SEXUAL_WORDS, ...termData.terms.map((entry) => entry.term)].flatMap((term) => split(term).length === 1 ? split(term) : []),
]);
const ADULT_STEMS: readonly string[] = split(adult.stems);
/** The words an inflected form may come from (a plural, a past form, an -ing form, a doubled letter): the form itself and each plain root (-s, -es, -ies, -ed, -ing, a doubled letter). */
function rootsOf(word: string): string[] {
  const out = [word];
  const strip = (suffix: string, add = "") => {
    if (word.length <= suffix.length + 2 || !word.endsWith(suffix)) return;
    const root = word.slice(0, -suffix.length) + add;
    out.push(root);
    if (/([^aeious])\1$/.test(root) && suffix !== "s" && suffix !== "es") out.push(root.slice(0, -1));
  };
  if (!/ss$/.test(word)) strip("s");
  strip("es"); strip("ies", "y"); strip("ed"); strip("ed", "e"); strip("ing"); strip("ing", "e"); strip("in'", "");
  return out;
}
/** Whether this word is an adult word (sexual, violent, drug, hate, body-function, profane, or one the child band's filters hold), in any case, plural, possessive or inflected. */
export function isAdultWord(raw: string): boolean {
  const word = stemOf(raw.toLowerCase().replace(/[\u2019]/g, "'"));
  if (!word) return false;
  return ADULT_STEMS.some((stem) => word.startsWith(stem)) || rootsOf(word).some((root) => ADULT_WORDS.has(root));
}

// ---------------------------------------------------------------- the blocklist: single names, and names of two or more words in any order

type Phrase = { words: readonly string[]; set: ReadonlySet<string>; ordered: boolean; capital: boolean; notBefore: ReadonlySet<string> };
const phraseOf = (text: string, flags: { ordered?: boolean; capital?: boolean; notBefore?: string } = {}): Phrase => {
  const words = split(text);
  return { words, set: new Set(words), ordered: flags.ordered === true, capital: flags.capital === true, notBefore: new Set(split(flags.notBefore ?? "")) };
};
const PHRASES: readonly Phrase[] = [
  ...blocklist.phrases.map((text) => phraseOf(text)),
  ...blocklist.orderedPhrases.map((text) => phraseOf(text, { ordered: true })),
  ...blocklist.capitalPhrases.map((entry) => phraseOf(entry.phrase, { capital: true, ...("ordered" in entry ? { ordered: entry.ordered === true } : {}), ...("notBefore" in entry ? { notBefore: entry.notBefore as string } : {}) })),
];
/** The few small words that may sit between the two halves of a name ("Bill and Gates", "Gates of the Bill" is not a name; "Bill, the Gates" is read as one). */
const FILLER: ReadonlySet<string> = new Set(["and", "the", "a", "an", "of", "by", "aka", "or", "mr", "mrs", "ms", "dr", "sir", "miss"]);
const MAX_FILLERS = 2;
/** What may sit between two words of a name: spaces, dots, hyphens, quotes, ampersands and brackets always, a comma or semicolon too for a name that is not ordered ("Gates, Bill", "Bill, Gates"). */
const GAP = /^[\s.\-\u2013\u2014&'"\u201c\u201d\u2018\u2019()/]*$/;
const GAP_WITH_COMMA = /^[\s.,;:!?\-\u2013\u2014&'"\u201c\u201d\u2018\u2019()/]*$/;

/** Whether this word is the name of a famous person or a handle (the blocklist), in any capitalization, plural or possessive. */
export function isBlockedWord(raw: string): boolean {
  const word = stemOf(raw.toLowerCase().replace(/[’]/g, "'"));
  return BLOCKED.has(word) || BLOCKED.has(word.replace(/e?s$/, "")) || BLOCKED.has(word.replace(/s$/, ""));
}

type Tok = { start: number; end: number; word: string; capital: boolean };
const tokensOf = (text: string): Tok[] => [...text.matchAll(/[\p{L}\p{N}]+(?:['\u2019][\p{L}]+)*/gu)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, word: stemOf(m[0].toLowerCase().replace(/[’]/g, "'")), capital: /^\p{Lu}/u.test(m[0]) }));

/** The tokens of one famous name starting at token `at`, or null: every word of the name once, in any order unless the name is ordered, with at most two filler words between. */
function matchAt(tokens: Tok[], at: number, text: string, phrase: Phrase): Tok[] | null {
  const first = tokens[at]!;
  if (!phrase.set.has(first.word)) return null;
  const remaining = new Set(phrase.set); remaining.delete(first.word);
  const matched = [first]; let fillers = 0;
  for (let j = at + 1; remaining.size > 0; j += 1) {
    const token = tokens[j]; const gap = text.slice(tokens[j - 1]!.end, token?.start ?? text.length);
    if (!token || !(phrase.ordered ? GAP : GAP_WITH_COMMA).test(gap)) return null;
    if (remaining.has(token.word)) { matched.push(token); remaining.delete(token.word); }
    else if (!phrase.ordered && FILLER.has(token.word) && fillers < MAX_FILLERS) fillers += 1;
    else return null;
  }
  const inOrder = matched.every((token, i) => token.word === phrase.words[i]);
  if (phrase.ordered && !inOrder) return null;
  if (phrase.capital && matched.some((token) => token.word !== "the" && !token.capital)) return null;
  const next = tokens[tokens.indexOf(matched[matched.length - 1]!) + 1];
  if (next && phrase.notBefore.has(next.word) && GAP.test(text.slice(matched[matched.length - 1]!.end, next.start))) return null;
  return matched;
}

/** The spans of a text that belong to a blocked name of two or more words, each word on its own ("Bill Gates", "Gates, Bill", "Bill and Gates", "Ice Cube"); positions in `text`. */
export function blockedPhraseSpans(text: string): Array<{ start: number; end: number }> {
  const tokens = tokensOf(text);
  const spans = new Map<number, { start: number; end: number }>();
  for (let i = 0; i < tokens.length; i += 1) {
    for (const phrase of PHRASES) {
      const matched = matchAt(tokens, i, text, phrase);
      if (matched) for (const token of matched) spans.set(token.start, { start: token.start, end: token.end });
    }
  }
  return [...spans.values()].sort((a, b) => a.start - b.start);
}

const NOUN_LISTS = Object.values(extra.nouns).flatMap((list) => split(list));
/** The common nouns of the hand-written list (singular), for a capitalized "the Bunny" in a song. */
export const EXTRA_NOUNS: ReadonlySet<string> = new Set(NOUN_LISTS.filter((w) => !isBlockedWord(w)));

const VOCABULARY: ReadonlySet<string> = (() => {
  const out = new Set<string>();
  const add = (word: string) => { if (word && !isBlockedWord(word) && !isAdultWord(word)) out.add(word); };
  for (const w of split(base.words)) add(w);
  for (const w of NOUN_LISTS) { add(w); add(plural(w)); }
  for (const w of split(extra.verbs)) for (const form of verbForms(w)) add(form);
  for (const w of split(extra.describing)) for (const form of degreeForms(w)) add(form);
  // A base word ending in -y ("pretty", "sunny") has its -ier, -iest and -ily forms too (the base list lacks "prettiest").
  for (const w of split(base.words)) if (/[^aeiou]y$/.test(w) && !/ly$/.test(w) && w.length > 3) for (const form of degreeForms(w)) add(form);
  for (const list of [extra.describing, extra.numbers, extra.timeWords, extra.sounds, extra.rhymes, extra.function, extra.properOk]) for (const w of split(list)) add(w);
  return out;
})();

const CONTRACTION_SUFFIX = /^(.+?)(?:n't|'ll|'re|'ve|'d|'m|'s)$/;
const WHOLE_CONTRACTIONS = new Set(["can't", "won't", "ain't", "y'all", "o'clock", "ma'am", "let's", "'cause", "cause", "ya'll", "gonna", "wanna", "gotta", "kinda", "sorta", "lemme", "gimme", "dunno", "c'mon", "cmon", "ol'", "ol"]);
/** Sounds a song makes that no dictionary lists, and the repeated syllables of a sing-along ("lalala", "nanana", "doo doo"). */
export const VOCAL = /^(?:(?:o+h+|a+h+|e+h+|u+h+|m{2,}|h+m+|w+o+h?o*|y+e+a+h*|yay|hey|hoo+ray|ha+|he+|ho+|oo+|ee+|ah+|ding|dong|tra|sh+)|(?:la|na|da|do|doo|ba|ha|ho|hey|oh|ooh|dum|dee|dah|pa|rum|pum|tum|boom|bam|bop|fa|sha|woo|yo|yay|mm|hm|ee|oo|ah|ay|ey|di|dum|bom|ti|tee|tu)+)$/;

/** Whether a word is on the children's vocabulary: the lists, an inflection or contraction of a listed word, or a vocal sound. The blocklist wins over all of it. */
export function inVocabulary(raw: string): boolean {
  const word = raw.toLowerCase().replace(/[’]/g, "'");
  if (isBlockedWord(word) || isAdultWord(word)) return false;
  if (/^\d+(?:st|nd|rd|th|s)?$/.test(word) || VOCAL.test(word) || VOCABULARY.has(word) || WHOLE_CONTRACTIONS.has(word)) return true;
  const possessive = stemOf(word);
  if (possessive !== word) return VOCABULARY.has(possessive) || VOCAL.test(possessive);
  const contraction = CONTRACTION_SUFFIX.exec(word);
  if (contraction) return VOCABULARY.has(contraction[1]!) || (word.endsWith("n't") && VOCABULARY.has(`${contraction[1]}n`));
  // "singin'" and "runnin'" lose the g.
  if (/in$/.test(word) && VOCABULARY.has(`${word}g`)) return true;
  return false;
}

/** For tests and reports: every word of the vocabulary (the lists, with their inflections; not the vocal-sound pattern). */
export function vocabularyWords(): string[] { return [...VOCABULARY]; }
/** For tests and reports: how many words each list holds. */
export function vocabularySize(): number { return VOCABULARY.size; }
