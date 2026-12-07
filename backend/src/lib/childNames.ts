// Note 18.7 (fourth review round): the detector below could not be made complete (a famous name that is also an ordinary word, typed in lowercase or at the
// start of a line, passed as a word), so for a child it is now an ALLOWLIST. A word is kept only when it is on the children's vocabulary
// (`childVocabulary.ts`: common English words and hand-written kids' words, no names), the household's own pet and place names or the curated characters; the
// blocklist of famous names is consulted first. Every other token, in the title, lyrics and caption, becomes a plain phrase ("my friend"). The same function
// reads the writer's output and the sung transcript (`outsideChildVocabulary`). The text below describes the name rules that still run on top of that.
// Note 18.7 (third review round): a child's song contains no proper names at all. A detector that recognizes every real person kept failing (a famous single
// name the pronouncing dictionary lists passes as an ordinary word; an invented "Benny the Bunny" is held as a first name), so for a CHILD the possibility is
// removed instead: after the kid-friendly rewrite, every name-like token in the title, lyrics and caption is replaced by a fixed generic phrase, and only then
// do the existing checks run on the result (`checkWords`, the strict real-person line). What is replaced, deterministically and in any case:
//   - a capitalized word in the middle of a line (and a word the child capitalized in the request, or the rewrite capitalizes elsewhere, wherever it stands),
//   - a capitalized sentence-initial or title word that is not common English or that the tagger reads as a person,
//   - a household person's name, a lowercase word the tagger reads as a person, a word that is not English at all, spelled-out letters and an initial and a name.
// Kept: the curated allowlist (`childSongWords.ts`: "Old MacDonald", "Humpty Dumpty", "teddy bear"), days, months, holidays and family words, common nouns typed with
// a capital ("the Bunny"), a household pet or place, vocal sounds. "Mia" becomes "my friend"; "a friend named Mia" becomes "a friend"; "Benny the Bunny" becomes
// "the bunny". What this cannot do, said plainly: a famous name that is also an ordinary dictionary word, typed with no capital and not at the start of a line or
// in a title, in words that never carried a capital anywhere ("trump" alone), is read as the word it also is.
import nlp from "compromise";
import { ORDINARY_NAME_WORDS, CAP_OK, allowedSpans, isChildNoun } from "@/lib/childSongWords";
import { VOCAL, blockedPhraseSpans, inVocabulary, isAdultWord, isBlockedWord } from "@/lib/childVocabulary";
import { householdNamesFor, namedInAnyCase, ordinaryWords, plain, PERSON_TAGS, spelledOk, titleCased } from "@/lib/realPersonLine";
import type { PersonRow } from "@/types";

export type StripFields = { description?: string; lyrics?: string; title?: string };
export type Stripped = StripFields & {
  /** How many names (runs of name-like tokens) were replaced. */
  replaced: number;
  /** Too much of the text is not English for a replacement to leave a song (another language), or it carried an adult word: the caller makes the gentle song instead. */
  unplaceable: boolean;
};

const TOKEN = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;
const SPELLED = /(?<![\p{L}\p{N}])\p{L}(?:[\s.\-·]+\p{L})+(?![\p{L}\p{N}'’])/gu;
const INITIAL_AND_NAME = /(?<![\p{L}\p{N}])\p{L}\.\s*\p{L}{2,}/gu;
const PLACE_TAGS = ["Place", "City", "Country", "Region"];
const HANDLE = /@[\p{L}\p{N}_.]+/gu;

type Kind = "name" | "place" | "org" | "miss" | "lower";
type Item = { start: number; end: number; kind: Kind; possessive: boolean };
const RELATION_NOUNS = new Set("friend friends buddy buddies pal pals cousin cousins sister sisters brother brothers dog cat puppy kitten pet bunny rabbit hamster fish bird horse teacher neighbor baby doll".split(" "));
const DETERMINERS = new Set("my our your his her their the a an".split(" "));

/** A common noun a child's song is about that is also on the vocabulary (a capitalized "the Bunny" is that noun, not a name). */
const childNoun = (lower: string) => isChildNoun(lower) && inVocabulary(lower);
const norm = (token: string) => token.toLowerCase().replace(/’/g, "'");
const personTagged = (tags: readonly string[]) => tags.some((tag) => PERSON_TAGS.includes(tag));

/** The capitalized words a request carries that are neither the start of a sentence nor common nouns or calendar words: the child's own capitals are names. */
export function capitalWordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const line of plain(text).split(/[\r\n]+/)) {
    if (titleCased(line)) continue;
    for (const match of line.matchAll(TOKEN)) {
      const token = match[0];
      if (token.length < 2 || !/^\p{Lu}/u.test(token) || /^[\s"'“‘(\[]*$/.test(line.slice(0, match.index)) || /[.!?]["')”’]*\s+$/.test(line.slice(0, match.index))) continue;
      const bare = norm(token).replace(/'s$/, "");
      if (!CAP_OK.has(bare) && !isChildNoun(bare)) out.add(bare);
    }
  }
  return out;
}

type Context = { words: Record<string, string>; peopleAny: Set<string>; peopleCapOnly: Set<string>; other: Set<string>; named: Set<string>; stats: { names: number; misses: number; total: number; adult: number } };

function classify(token: string, start: number, text: string, titleMode: boolean, personTerms: Set<string>, ctx: Context): Kind | "keep" {
  const lower = norm(token);
  const bare = lower.replace(/'s$/, "");
  // The blocklist of famous names comes first: a name that is also an ordinary word ("trump", "bush", "ninja", "pope") is a name here.
  if (isBlockedWord(bare)) return "name";
  // An adult word (sexual, violent, drug, hate, profane, or held by the child band's filters) is never kept, even in a household pet's name or after a capital.
  if (isAdultWord(bare)) { ctx.stats.adult += 1; return "miss"; }
  // "I'm", "I'll", "I'd" and "I've" are the pronoun, capital or not.
  if (/^i'(?:m|ll|d|ve)$/.test(lower)) return "keep";
  if (CAP_OK.has(bare) || /^\d+$/.test(token) || (bare === "eve" && /(?:christmas|halloween|easter|year['\u2019]?s|new\s+year)\s+$/i.test(text.slice(0, start)))) return "keep";
  const capital = token.length > 1 && /^\p{Lu}/u.test(token);
  if (ctx.peopleAny.has(bare) || (capital && ctx.peopleCapOnly.has(bare))) return "name";
  if (ctx.other.has(bare)) return "keep";
  if (ctx.named.has(bare)) return "name";
  const before = text.slice(0, start);
  const initial = /^[\s"'“‘(]*$/.test(before) || /[.!?]["')”’]*\s+$/.test(before);
  const casing = (): Kind => {
    const tags = (nlp(token[0]!.toUpperCase() + token.slice(1).toLowerCase()).json()[0]?.terms?.[0]?.tags ?? []) as string[];
    return PLACE_TAGS.some((t) => tags.includes(t)) && !personTagged(tags) ? "place" : tags.includes("Organization") ? "org" : "name";
  };
  if (capital && !initial && !titleMode) return childNoun(bare) ? "lower" : casing();
  if (capital) {
    if (childNoun(bare)) return "keep";
    // A short first name ("Kim", "Sue", "Jo") is "ordinary" to a dictionary of short words, so the tagger reads the word alone as well.
    if (personTerms.has(bare) || (bare.length <= 3 && personTagged((nlp(token).json()[0]?.terms?.[0]?.tags ?? []) as string[]))) return "name";
    return inVocabulary(bare) || VOCAL.test(bare) ? "keep" : "miss";
  }
  if (personTerms.has(bare) && !ORDINARY_NAME_WORDS.has(bare) && !childNoun(bare)) return "name";
  if (/\d/.test(token) && /\p{L}/u.test(token) && !/^\d+(?:st|nd|rd|th|s)$/i.test(token)) return "miss";
  return inVocabulary(bare) || VOCAL.test(bare) ? "keep" : "miss";
}

/** One stretch of words (a line, or the text beside a [Section] tag) with every name-like token replaced. */
function stripSegment(raw: string, ctx: Context): string {
  const text = plain(raw);
  if (!text.trim()) return text;
  const titleMode = titleCased(text);
  const allowed = allowedSpans(text);
  const inAllowed = (at: number) => allowed.some((span) => at >= span.start && at < span.end);
  const personTerms = new Set<string>();
  for (const sentence of nlp(text.toLowerCase()).json() as Array<{ terms: Array<{ text: string; tags: string[] }> }>) {
    for (const term of sentence.terms) if (personTagged(term.tags)) for (const w of term.text.toLowerCase().match(TOKEN) ?? []) { personTerms.add(norm(w)); personTerms.add(norm(w).replace(/'s$/, "")); }
  }
  const items: Item[] = [];
  const covered: Array<[number, number]> = [];
  const claim = (start: number, end: number, kind: Kind) => { items.push({ start, end, kind, possessive: false }); covered.push([start, end]); };
  // Spelled-out letters ("t r u m p", "B-I-D-E-N") and an initial and a name ("T. Swift"): a name, except the alphabet, vowels and the classic "b-i-n-g-o".
  const spelledKept: Array<[number, number]> = [];
  for (const match of text.matchAll(SPELLED)) {
    const letters = (match[0].match(/\p{L}/gu) ?? []).join("").toLowerCase();
    if (!spelledOk(letters, ctx.words) && !inAllowed(match.index!)) claim(match.index!, match.index! + match[0].length, "name");
    else spelledKept.push([match.index!, match.index! + match[0].length]);
  }
  // A handle ("@sunny_day") and a famous two-word name ("bill gates") are names whatever words they are made of.
  for (const match of text.matchAll(HANDLE)) if (!covered.some(([s, e]) => match.index! < e && match.index! + match[0].length > s)) claim(match.index!, match.index! + match[0].length, "name");
  for (const span of blockedPhraseSpans(text)) if (!inAllowed(span.start) && !covered.some(([s, e]) => span.start < e && span.end > s)) claim(span.start, span.end, "name");
  for (const match of text.matchAll(INITIAL_AND_NAME)) if (!inAllowed(match.index!) && !covered.some(([s, e]) => match.index! < e && match.index! + match[0].length > s)) claim(match.index!, match.index! + match[0].length, "name");
  for (const match of text.matchAll(TOKEN)) {
    const at = match.index!;
    if (inAllowed(at) || covered.some(([s, e]) => at >= s && at < e)) continue;
    // Spelled vowels, the alphabet and "b i n g o" were judged as a whole above.
    if (spelledKept.some(([s, e]) => at >= s && at < e)) { ctx.stats.total += 1; continue; }
    const kind = classify(match[0], at, text, titleMode, personTerms, ctx);
    if (kind === "keep") { ctx.stats.total += 1; continue; }
    ctx.stats.total += 1;
    items.push({ start: at, end: at + match[0].length, kind, possessive: /['’]s$/i.test(match[0]) });
    if (kind === "miss") ctx.stats.misses += 1;
  }
  items.sort((a, b) => a.start - b.start);
  // Runs: adjacent name-like tokens ("Taylor Swift") are one name.
  type Run = { start: number; end: number; kinds: Kind[]; possessive: boolean; plural?: boolean };
  const runs: Array<Run | Item> = [];
  for (const item of items) {
    if (item.kind === "lower") { runs.push(item); continue; }
    const last = runs[runs.length - 1] as Run | undefined;
    const gap = last && "kinds" in last ? text.slice(last.end, item.start) : "";
    // "Taylor Swift" is one name; "Mia and Leo", "Mia, Leo" are names, more than one.
    if (last && "kinds" in last && /^[\s.\-]*$/.test(gap)) { last.end = item.end; last.kinds.push(item.kind); last.possessive = item.possessive; }
    else if (last && "kinds" in last && /^\s*(?:,\s*(?:and|&)?|and|&)\s+$/i.test(gap)) { last.end = item.end; last.kinds.push(item.kind); last.possessive = item.possessive; last.plural = true; }
    else runs.push({ start: item.start, end: item.end, kinds: [item.kind], possessive: item.possessive });
  }
  const tokens = [...text.matchAll(TOKEN)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, lower: norm(m[0]) }));
  const edits: Array<{ start: number; end: number; with: string }> = [];
  let replacedNames = 0;
  for (const run of runs) {
    if (!("kinds" in run)) { edits.push({ start: run.start, end: run.end, with: text.slice(run.start, run.end).toLowerCase() }); continue; }
    replacedNames += 1;
    let { start, end } = run;
    const previous = tokens.filter((t) => t.end <= start).pop();
    const next = tokens.filter((t) => t.start >= end);
    const afterThe = next[0]?.lower === "the" && /^\s+$/.test(text.slice(end, next[0].start)) && next[1] !== undefined && /^\s+$/.test(text.slice(next[0].end, next[1].start)) && isChildNoun(next[1].lower);
    if (previous && ["named", "called"].includes(previous.lower) && /^\s+$/.test(text.slice(previous.end, start))) {
      // "a friend named Mia" is "a friend".
      start = previous.start; while (start > 0 && /\s/.test(text[start - 1]!)) start -= 1;
      edits.push({ start, end, with: "" }); continue;
    }
    const beforePrevious = previous ? tokens.filter((t) => t.end <= previous.start).pop() : undefined;
    if (previous && beforePrevious && RELATION_NOUNS.has(previous.lower) && DETERMINERS.has(beforePrevious.lower) && /^\s+$/.test(text.slice(previous.end, start))) {
      // "my friend Mia" is "my friend" (and "my friend Mia's dog" is "my friend's dog").
      edits.push({ start: previous.end, end, with: run.possessive ? "'s" : "" }); continue;
    }
    if (afterThe) {
      // "Benny the Bunny" is "the bunny".
      edits.push({ start, end: next[0]!.start, with: "" }); continue;
    }
    const kind = run.kinds.every((k) => k === "place") ? "place" : run.kinds.includes("org") && !run.kinds.includes("name") ? "org" : "name";
    let phrase = kind === "place" ? "a faraway place" : kind === "org" ? "the shop" : run.plural ? "my friends" : "my friend";
    if (run.possessive) phrase += "'s";
    // "a Mia" and "the Mia" read as one phrase with the article gone.
    if (previous && ["a", "an", "the"].includes(previous.lower) && text.slice(previous.end, start) === " " && kind === "name") start = previous.start;
    const sentenceStart = /^[\s"'“‘(]*$/.test(text.slice(0, start)) || /[.!?]["')”’]*\s+$/.test(text.slice(0, start));
    edits.push({ start, end, with: sentenceStart ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase });
  }
  ctx.stats.names += replacedNames;
  let out = ""; let at = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) { if (edit.start < at) continue; out += text.slice(at, edit.start) + edit.with; at = edit.end; }
  out += text.slice(at);
  if (edits.length === 0) return text;
  out = out.replace(/\b(my friend)(?:\s+(?:and|&)\s+my friend)+/gi, (m) => (m[0] === "M" ? "My friends" : "my friends")).replace(/ {2,}/g, " ");
  const first = out.search(/\p{L}/u);
  if (first >= 0 && /^\p{Lu}/u.test(text.slice(text.search(/\p{L}/u))) && /^\p{Ll}/u.test(out.slice(first))) out = out.slice(0, first) + out[first]!.toUpperCase() + out.slice(first + 1);
  return out;
}

function stripText(text: string, ctx: Context): string {
  // The words inside a [Section] tag are read too ("[Chorus sung by Mia]"): the tag goes to the Stack with the lyrics.
  return text.split("\n").map((line) => line.split(/(\[[^\]\n]*\])/).map((part, i) => (i % 2 === 1 ? `[${stripSegment(part.slice(1, -1), ctx)}]` : stripSegment(part, ctx))).join("")).join("\n");
}

const TITLE_SMALL = new Set("a an the of and in on at to for my me is are with by from or but we you i it our your us".split(" "));
const TITLE_OK = new Set("song songs tune tunes lullaby story adventure time day party dance fun little big happy gentle friendly sleepy trip walk ride journey show parade game camping".split(" "));
/** The words a replaced name leaves in a title: they are not title words of their own. */
const GENERIC_REPLACEMENT = new Set(["friend", "place", "shop", "faraway"]);
const REPLACEMENT_PHRASE = /(?<![\p{L}\p{N}])(?:my friends?|a faraway place|the shop)(?![\p{L}\p{N}])/giu;
const replacementsIn = (text: string) => (text.match(REPLACEMENT_PHRASE) ?? []).length;
const singular = (word: string) => word.toLowerCase().replace(/[\u2019']s$/, "").replace(/s$/, "");
const stem = (word: string) => word.toLowerCase().replace(/['\u2019]s$/, "").replace(/ies$/, "y").replace(/([^s])s$/, "$1").replace(/e$/, "").replace(/ing$/, "");
/**
 * A title is cosmetic and capitalized in every word, so capitalization cannot tell a name there. It keeps only words the song's own stripped description and lyrics
 * carry (or plain title words); a title with any other word is the fixed gentle title, so a name only a title carried never reaches the Stack.
 */
export function titleFromBody(title: string, body: Array<string | undefined>, fallback = "A Happy Little Song", original?: string): string {
  // A title the strip made of replacement phrases ("My my friend day of my friend") is not a title: the child's own words are kept, the replacements are not.
  if (original !== undefined && replacementsIn(title) > replacementsIn(original)) return fallback;
  const seen = new Set((body.join("\n").match(TOKEN) ?? []).map((w) => stem(w)));
  const unknown = (title.match(TOKEN) ?? []).filter((w) => !TITLE_SMALL.has(w.toLowerCase()) && !TITLE_OK.has(w.toLowerCase()) && !(childNoun(singular(w)) && !GENERIC_REPLACEMENT.has(singular(w))) && !seen.has(stem(w)) && !allowedSpans(title).some((span) => title.slice(span.start, span.end).toLowerCase().includes(w.toLowerCase())));
  return unknown.length > 0 ? fallback : title;
}

/**
 * The child's rewritten words with every name-like token replaced by a fixed generic phrase (see the top of this file). `original` is the child's own request: a word
 * it capitalizes in the middle of a sentence is a name wherever the rewrite carries it. Never throws; the caller treats an exception as a hold.
 */
export async function stripNamesForChild(input: { actor: PersonRow; fields: StripFields; original?: string }): Promise<Stripped> {
  const words = await ordinaryWords();
  const { knownPeople, knownOther } = householdNamesFor(input.actor);
  const peopleAny = new Set<string>(); const peopleCapOnly = new Set<string>();
  for (const name of knownPeople) for (const w of name.toLowerCase().match(TOKEN) ?? []) (namedInAnyCase(name) ? peopleAny : peopleCapOnly).add(norm(w));
  const other = new Set<string>(); for (const name of knownOther) for (const w of name.toLowerCase().match(TOKEN) ?? []) if (!peopleAny.has(norm(w)) && !peopleCapOnly.has(norm(w))) other.add(norm(w));
  const ctx: Context = { words, peopleAny, peopleCapOnly, other, named: capitalWordsOf(input.original ?? ""), stats: { names: 0, misses: 0, total: 0, adult: 0 } };
  // A word capitalized in the middle of a line anywhere in the rewrite is a name in every line (a name that starts a lyric line is capitalized there anyway).
  for (const field of [input.fields.description, input.fields.lyrics, input.fields.title]) if (typeof field === "string") for (const w of capitalWordsOf(field)) if (!ctx.other.has(w)) ctx.named.add(w);
  const out: Stripped = { replaced: 0, unplaceable: false };
  const run = (text: string): string => {
    // The first pass is the one that counts names and unknown words; a later pass only settles what a replacement changed.
    const counted = ctx.stats; let current = text;
    for (let pass = 0; pass < 3; pass += 1) {
      if (pass === 1) ctx.stats = { names: 0, misses: 0, total: 0, adult: 0 };
      const next = stripText(current, ctx); if (next === current) break; current = next;
    }
    ctx.stats = counted;
    return current;
  };
  if (typeof input.fields.description === "string") out.description = run(input.fields.description);
  if (typeof input.fields.lyrics === "string") out.lyrics = run(input.fields.lyrics);
  if (typeof input.fields.title === "string") out.title = titleFromBody(run(input.fields.title), [out.description, out.lyrics], undefined, input.fields.title);
  out.replaced = ctx.stats.names;
  const { misses, total, adult } = ctx.stats;
  // A rewrite that carries an adult word is held, as the floors held it before the adult words left the vocabulary: the caller makes the gentle song. The words are replaced all the same.
  out.unplaceable = adult > 0 || (misses >= 4 && misses / Math.max(total, 1) >= 0.4) || (misses >= 2 && misses / Math.max(total, 1) >= 0.6);
  return out;
}

/** What may sit between spelled-out letters on ONE line (a line break ends the run: "you and I" then "A little bunny" is not a spelled word). */
const SINGLE_RUN_SEPARATOR = /^[ \t.,\-\u00b7]*$/;
/**
 * Whether a child's text (the stored title, lyrics and caption, the writer's words, or the sung transcript) has any word outside the allowlist: a word on the
 * blocklist of famous names, a handle, a famous two-word name, a word that is not on the children's vocabulary, spelled-out letters that spell a word. Case is
 * ignored (a transcript capitalizes by its own rules). Not counted: the curated characters and songs (`childSongWords.ts`), the household's own pet and place
 * names, numbers, vocal sounds, spelled vowels, the alphabet and "b i n g o". A household person's name is outside. Never throws: a check that cannot run holds.
 */
export async function outsideChildVocabulary(actor: PersonRow, rawText: string): Promise<boolean> {
  try {
    const words = await ordinaryWords();
    const household = new Set<string>();
    for (const name of householdNamesFor(actor).knownOther) for (const w of name.toLowerCase().match(TOKEN) ?? []) household.add(norm(w));
    const text = plain(rawText);
    if (/@[\p{L}\p{N}_]/u.test(text)) return true;
    let masked = ""; let at = 0;
    for (const span of allowedSpans(text)) { masked += text.slice(at, span.start) + " ".repeat(span.end - span.start); at = span.end; }
    masked += text.slice(at);
    if (blockedPhraseSpans(text).length > 0) return true;
    const tokens = [...masked.matchAll(TOKEN)].map((m) => ({ word: norm(m[0]), start: m.index!, end: m.index! + m[0].length }));
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (/^\p{L}$/u.test(token.word)) {
        // A run of single letters is spelled out ("e i e i o", "a b c"); a lone letter is only "a", "i" or "o".
        let end = i;
        while (end + 1 < tokens.length && /^\p{L}$/u.test(tokens[end + 1]!.word) && SINGLE_RUN_SEPARATOR.test(masked.slice(tokens[end]!.end, tokens[end + 1]!.start))) end += 1;
        if (end === i) { if (!["a", "i", "o"].includes(token.word)) return true; continue; }
        if (!spelledOk(tokens.slice(i, end + 1).map((t) => t.word).join(""), words)) return true;
        i = end; continue;
      }
      const bare = token.word.replace(/'s$/, "");
      if (isBlockedWord(bare) || isAdultWord(bare)) return true;
      if (household.has(bare) || /^\d+$/.test(bare)) continue;
      if (!inVocabulary(token.word) && !VOCAL.test(bare)) return true;
    }
    return false;
  } catch { return true; }
}
