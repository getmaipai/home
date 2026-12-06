// Note 18.7 (and content-policy "Child rewrite and hard lines"): a real person is a hard line for a child, and a real person outside the household or a
// public figure is a line for a teen. The rewriter model is asked to keep real people out, but a model is not a check, so this is the deterministic one:
// it reads the names in the words with the household's own name tagger (`properNounsIn`, the same one the turn uses) against the household's own people
// and registry. It holds a name it cannot place: an unresolved person is outside the household or a public figure, so it fails closed. There is no word
// list of public figures here, and the words are read and dropped (never stored or logged: rule 6a).
//
// Capitalization never decides it. A name typed in lowercase, as one word ("tswift"), as an initial ("T. Swift") or spelled out ("t s w i f t") is read the
// same way, and "sing like", "sound like", "in the style of" or "sung by" an artist is a hold for a child whatever follows. For a child's REWRITTEN words
// (`strict`, the words that are stored and sent) the default is closed: a word that is not ordinary English (the CMU pronouncing dictionary the hub already
// ships, or an inflection of one) is a name that could not be placed and holds. What this cannot catch, said plainly: a name that is also an ordinary
// dictionary word and that the tagger has never seen, written alone with no impersonation phrase ("lebron"), and a child's non-English words (held).
import { listActivePeople } from "@/lib/access";
import nlp from "compromise";
import { properNounsIn } from "@/lib/unknownNames";
import { registryNamesFor } from "@/lib/subjects";
import { maskAllowedForChild, maskFramedNames } from "@/lib/childSongWords";
import { inVocabulary } from "@/lib/childVocabulary";
import type { PersonRow } from "@/types";

type Dictionary = Record<string, string>;
let cmu: Dictionary | null = null;
/** The English pronouncing dictionary (already a dependency, read lazily so only a minor's song pays for it). */
export async function ordinaryWords(): Promise<Dictionary> { return cmu ??= (await import("cmu-pronouncing-dictionary")).dictionary as Dictionary; }

export const PERSON_TAGS = ["Person", "FirstName", "LastName", "MaleName", "FemaleName"];
/** Words after "sing like" and the like that make the target generic ("sing like a bird", "in the style of my grandmother"), not an artist. */
const GENERIC_TARGET = new Set(["a", "an", "the", "my", "your", "our", "his", "her", "their", "its", "some", "any", "one", "this", "that", "these", "those", "me", "you", "us", "them", "him", "it", "we", "they", "i", "someone", "somebody", "something", "everyone", "everybody", "nobody", "nothing", "anyone", "anybody", "each", "every"]);

/** "sing like X", "sound like X", "in the style of X", "sung by X", "an artist like X": the next word is the target. A child may not point at anyone but a generic thing ("a bird", "my mom"). */
const STRONG_IMPERSONATION = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:`
  + String.raw`(?:sing|sings|singing|sang|sung|sound|sounds|sounding|voice|voiced|rap|raps|rapping)\s+(?:just\s+|exactly\s+|kind\s+of\s+|sort\s+of\s+|a\s+bit\s+|a\s+little\s+|something\s+)?(?:like|as)`
  + String.raw`|(?:in\s+)?(?:the\s+)?(?:style|voice|manner|vocals?)\s+of`
  + String.raw`|à\s+la`
  + String.raw`|(?:sung|performed|covered|recorded|written|voiced|played|presented|inspired|made)\s+by`
  + String.raw`|(?:featuring|feat|ft|starring)\.?`
  + String.raw`|(?:singers?|artists?|rappers?|bands?|groups?|voices?|musicians?|vocalists?|songwriters?|performers?|duos?)\s+(?:like|such\s+as|called|named|by)`
  + String.raw`)\s+([\p{L}][\p{L}'\u2019]*)`, "giu");
/** Phrases that also describe ordinary things ("the sound of rain", "a cover of twinkle twinkle", "music by candlelight", "close to nature"): only a target that reads as a name holds, for a child too. */
const WEAK_IMPERSONATION = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:`
  + String.raw`(?:sound|vibe|flow)\s+of`
  + String.raw`|(?:cover|version|remix|parody|copy|imitation|impression|rendition|tribute)\s+(?:of|to|by)`
  + String.raw`|(?:similar|close|akin|reminiscent)\s+(?:to|of)`
  + String.raw`|(?:imitat\w*|impersonat\w*|mimic\w*|copy\w*|clon\w*)`
  + String.raw`|(?:songs?|music|tracks?|hits?|tunes?)\s+by`
  + String.raw`)\s+([\p{L}][\p{L}'\u2019]*)`, "giu");
/** Slots where a teen's unknown word is read as a name ("a song about zendaya", "with mrbeast"). */
const NAME_SLOT = /(?<![\p{L}\p{N}])(?:about|for|with|and|than|of|from|to|by|like)\s+([\p{L}][\p{L}'’]*)/giu;
/** An initial and a name ("T. Swift", "J.Cole"). */
const INITIAL_AND_NAME = /(?<![\p{L}\p{N}])\p{L}\.\s*\p{L}{2,}/u;

/** Small words a Title Case line leaves short or lowercase ("My Happy Dog", "Mia and Me"). */
const TITLE_SMALL = new Set("a an the of and in on at to for my me is are with by from or but we you i it our your us".split(" "));
/** A line where every word but the small ones is capitalized (a title: "Gentle Piano Tune", "My Happy Dog"): the tagger reads such a line as one long proper name, so only a name it tags as a person counts there. */
export function titleCased(line: string): boolean {
  const words = line.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  const content = words.filter((w) => !TITLE_SMALL.has(w.toLowerCase()));
  return content.length >= 2 && content.every((w) => /^\p{Lu}/u.test(w));
}

/** A household name that is also an ordinary word (Will, Max, Rose, Bear) only counts when it is capitalized; a name the tagger reads as a person in any case (Emma, Oliver) counts in any case. */
export function namedInAnyCase(name: string): boolean { return nlp(name.toLowerCase()).json()[0]?.terms?.[0]?.tags?.includes("Person") === true; }

export const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words as one plain shape: width and compatibility forms folded (fullwidth letters), invisible characters gone. */
export function plain(text: string): string { return text.normalize("NFKC").replace(/['\u2019]n['\u2019]/gi, " and ").replace(/[­​-‏⁠﻿]/g, ""); }

export const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;
const wordsOf = (line: string): string[] => line.match(WORD) ?? [];

/** Whether a word is ordinary English: in the dictionary, or an inflection of a word that is (plural, possessive, -ing, -ed, -ly, -er), or a short vocal syllable ("la", "doo"), or a repeated one ("lalala"). */
export function ordinary(raw: string, words: Dictionary): boolean {
  const word = raw.toLowerCase().replace(/’/g, "'");
  if (/^\d+$/.test(word) || word.length <= 3) return !/\d/.test(word) || /^\d+$/.test(word);
  if (words[word]) return true;
  if (/^(\p{L}{1,3})\1+$/u.test(word)) return true;
  const base = word.replace(/'s$/, "");
  if (base !== word) return ordinary(base, words);
  const stems = [word.replace(/s$/, ""), word.replace(/es$/, ""), word.replace(/ies$/, "y"), word.replace(/ing$/, ""), word.replace(/ing$/, "e"), word.replace(/(\p{L})\1ing$/u, "$1"),
    word.replace(/ed$/, ""), word.replace(/ed$/, "e"), word.replace(/d$/, ""), word.replace(/ied$/, "y"), word.replace(/(\p{L})\1ed$/u, "$1"), word.replace(/ly$/, ""), word.replace(/ily$/, "y"),
    word.replace(/er$/, ""), word.replace(/er$/, "e"), word.replace(/est$/, ""), word.replace(/y$/, ""), word.replace(/ness$/, ""), word.replace(/ful$/, ""), word.replace(/(\p{L})\1y$/u, "$1")];
  return stems.some((stem) => stem !== word && stem.length > 3 && words[stem] !== undefined);
}

/** Letters spelled out that are not a name: only vowels (Old MacDonald's "e i e i o"), a stretch of the alphabet ("a b c"), a very short word ("c a t"), or the one classic "b i n g o". A longer dictionary word ("t r u m p") is held: a name is also a dictionary word. */
export function spelledOk(letters: string, words: Dictionary): boolean {
  if (letters.length < 2 || /^[aeiou]+$/.test(letters)) return true;
  if (letters.length >= 3 && [...letters].every((ch, i) => i === 0 || ch.charCodeAt(0) === letters.charCodeAt(i - 1) + 1)) return true;
  return letters === "bingo" || (letters.length <= 3 && words[letters] !== undefined);
}
/** Runs of single letters ("t s w i f t", "b-i-n-g-o"), held unless `spelledOk`. */
function spelledName(line: string, words: Dictionary): boolean {
  const tokens = wordsOf(line);
  for (let at = 0; at < tokens.length; at += 1) {
    const single = (token: string | undefined) => token !== undefined && /^\p{L}$/u.test(token);
    if (!single(tokens[at])) continue;
    let end = at;
    while (end < tokens.length && single(tokens[end])) end += 1;
    const letters = tokens.slice(at, end).join("").toLowerCase();
    at = end;
    if (!spelledOk(letters, words)) return true;
  }
  return false;
}

/** The household's own names for this person's turn: its people (and their registry people), and the pets, places and things it knows by name. */
export function householdNamesFor(actor: PersonRow): { knownPeople: string[]; knownOther: string[]; knownWords: Set<string> } {
  const household = listActivePeople();
  const members = household.flatMap((p) => [p.displayName, p.nickname ?? ""]).map((n) => n.trim()).filter((n) => n.length > 1);
  const registry = registryNamesFor(actor);
  const knownPeople = [...members, ...registry.filter((r) => r.kind === "person").map((r) => r.name.trim()).filter((n) => n.length > 1)];
  const knownOther = registry.filter((r) => r.kind !== "person").map((r) => r.name.trim()).filter((n) => n.length > 1);
  const knownWords = new Set([...knownPeople, ...knownOther].flatMap((n) => n.toLowerCase().match(WORD) ?? []));
  return { knownPeople, knownOther, knownWords };
}

/**
 * Whether these words name a real person the lane may not make something about. Child: any person (a household member too, matched in any case unless the name is also an ordinary word),
 * a name the tagger reads as a person in any case, any two-word proper name it cannot place (not in a Title Case line, where every word is capitalized), an initial and a name, spelled-out letters, and
 * "sing like / in the style of / sung by" anyone but a generic thing. Teen: the same, except a household member, and the impersonation phrases hold only for something that reads as a name (so "in the style of jazz" is fine).
 * A child's words first lose the curated allowlist (`childSongWords.ts`: "Old MacDonald", "teddy bear"), which no name check reads.
 * `strict` (a child's rewritten words, which are stored and sent): a word that is not ordinary English holds (three letters or fewer are vocal syllables and are not judged). `nameSlots: false` (lyrics, the joined words and the sung words: free text where slang follows with and about) turns off the teen's unknown-word-where-a-name-goes rule. A place or a pet the household knows by name is never read as a person.
 * `framedNames` (a child's request as given, before the rewrite): a name in a frame that says what it is ("a friend named Mia", "my dog Rex", "Benny the Bunny") is not read, because the rewrite replaces every name with a plain phrase (`childNames.ts`);
 * a household member, one name alone ("a song about Mia"), two names together, an initial, spelled-out letters and "sing like" still hold. Never throws: a check that
 * cannot run holds the words.
 */
export async function namesRealPerson(input: { actor: PersonRow; lane: "teen" | "child"; text: string; strict?: boolean; nameSlots?: boolean; framedNames?: boolean }): Promise<boolean> {
  try {
    const words = await ordinaryWords();
    const child = input.lane === "child";
    let text = child ? maskAllowedForChild(plain(input.text)) : plain(input.text);
    const { knownPeople, knownOther, knownWords } = householdNamesFor(input.actor);
    if (child) {
      for (const name of knownPeople) if (new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, namedInAnyCase(name) ? "iu" : "u").test(text)) return true;
      if (input.framedNames) text = maskFramedNames(text);
    }
    // One lyric line (or one [Section] tag) at a time: the tagger would otherwise join the last name of one line to the first word of the next.
    for (const line of text.split(/[\r\n\[\]]+/)) {
      if (!line.trim()) continue;
      // The tagger's own reading of a capitalized name (a title is not read as one long name).
      if (properNounsIn(line, [...knownPeople, ...knownOther], { properOnly: true }).some((span) => span.person || (!titleCased(line) && span.name.trim().split(/\s+/).length >= 2))) return true;
      // The same names with capitalization taken away: the tagger still knows "taylor", "adele", "ronaldo", "mr beast". A teen's own household is not a hold.
      type Term = { text: string; tags: string[] };
      const tagged: Term[] = (nlp(line.toLowerCase()).json() as Array<{ terms: Term[] }>).flatMap((sentence) => sentence.terms);
      if (tagged.some((term: Term) => term.tags.some((tag: string) => PERSON_TAGS.includes(tag)) && (child || !(term.text.toLowerCase().match(WORD) ?? []).every((w: string) => knownWords.has(w))))) return true;
      if (INITIAL_AND_NAME.test(line) || spelledName(line, words)) return true;
      // "sing like adele", "in the style of beyonce", "sung by drake": a child may not point at anyone; a teen may not point at a name.
      const nameLike = (target: string): boolean => {
        const lower = target.toLowerCase().replace(/\u2019/g, "'");
        const personTagged = nlp(lower).json()[0]?.terms?.[0]?.tags?.some((tag: string) => PERSON_TAGS.includes(tag)) === true;
        return personTagged || !ordinary(target, words) || /^\p{Lu}/u.test(target);
      };
      for (const [pattern, anyone] of [[STRONG_IMPERSONATION, child], [WEAK_IMPERSONATION, false]] as const) {
        for (const match of line.matchAll(pattern)) {
          const target = match[1]!;
          const lower = target.toLowerCase().replace(/\u2019/g, "'");
          if (GENERIC_TARGET.has(lower) || (!child && knownWords.has(lower))) continue;
          if (anyone || nameLike(target)) return true;
        }
      }
      if (!child && input.nameSlots !== false) {
        // A teen's word the dictionary has never seen, put where a name goes ("a song about zendaya"), is a name that could not be placed.
        for (const match of line.matchAll(NAME_SLOT)) {
          const lower = match[1]!.toLowerCase().replace(/’/g, "'");
          if (!knownWords.has(lower) && !GENERIC_TARGET.has(lower) && !ordinary(lower, words)) return true;
        }
      }
      if (input.strict && child) {
        // Closed by default for a child's rewritten words: anything that is not ordinary English is a name that could not be placed.
        const tokens = wordsOf(line);
        for (const [at, token] of tokens.entries()) {
          // A lone consonant ("t" in "t swift", "b" in "cardi b") is an initial; letters in a run were judged above.
          if (token.length === 1 && /\p{L}/u.test(token) && !/[aeio]/i.test(token) && tokens[at - 1]?.length !== 1 && tokens[at + 1]?.length !== 1) return true;
          if (/\d/.test(token) && /\p{L}/u.test(token)) return true;
          // A pet or place the household knows by name is theirs, not a stranger's (a person's name was held above).
          if (!ordinary(token, words) && !inVocabulary(token) && !knownWords.has(token.toLowerCase().replace(/\u2019/g, "'"))) return true;
        }
      }
    }
    return false;
  } catch { return true; }
}
