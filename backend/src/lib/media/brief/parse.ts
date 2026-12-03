import type { BriefSurface } from "./schema";

export interface ParseCast { id: string; name: string }

export const EDIT_TARGETS = ["light", "color", "object", "background", "sharpness", "framing", "style", "timing", "person", "pace"] as const;
export type EditTarget = (typeof EDIT_TARGETS)[number];

export interface ParseResult {
  verbatim: { words: string; quotes: string[]; names: string[]; exclusions: string[]; language: string };
  speech: "none" | "words_given" | "voices_no_words";
  aspect: string | null;
  seconds: number | null;
  count: number | null;
  castMatches: ParseCast[];
  editTarget: EditTarget | null;
  script: string | null;
  deliveryHint: string | null;
}

type QuotePair = { open: string; close: string; single?: boolean };
const QUOTE_PAIRS: QuotePair[] = [
  { open: "\"", close: "\"" }, { open: "“", close: "”" }, { open: "„", close: "“" },
  { open: "«", close: "»" }, { open: "「", close: "」" }, { open: "『", close: "』" },
  { open: "‘", close: "’", single: true }, { open: "'", close: "'", single: true },
];
const OPENING_CONTEXT = /[\s([{]$/u;
const CLOSING_CONTEXT = /[\s.,!?;:)\]}]/u;

export function extractQuotes(text: string): string[] {
  const quotes: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let opening: { index: number; pair: QuotePair } | null = null;
    for (let index = cursor; index < text.length && !opening; index++) {
      for (const pair of QUOTE_PAIRS) {
        if (text.startsWith(pair.open, index) && (!pair.single || index === 0 || OPENING_CONTEXT.test(text.slice(0, index)))) {
          opening = { index, pair };
          break;
        }
      }
    }
    if (!opening) break;
    const contentStart = opening.index + opening.pair.open.length;
    let close = -1;
    for (let index = contentStart; index < text.length; index++) {
      if (!text.startsWith(opening.pair.close, index)) continue;
      const contentLength = index - contentStart;
      const after = text[index + opening.pair.close.length];
      if (opening.pair.single && (contentLength < 2 || (after !== undefined && !CLOSING_CONTEXT.test(after)))) continue;
      close = index;
      break;
    }
    if (close < 0) { cursor = contentStart; continue; }
    quotes.push(text.slice(contentStart, close));
    cursor = close + opening.pair.close.length;
  }
  return quotes;
}

function quotedMask(text: string): boolean[] {
  const mask = Array<boolean>(text.length).fill(false);
  let cursor = 0;
  while (cursor < text.length) {
    let opening: { index: number; pair: QuotePair } | null = null;
    for (let index = cursor; index < text.length && !opening; index++) {
      for (const pair of QUOTE_PAIRS) {
        if (text.startsWith(pair.open, index) && (!pair.single || index === 0 || OPENING_CONTEXT.test(text.slice(0, index)))) {
          opening = { index, pair }; break;
        }
      }
    }
    if (!opening) break;
    const start = opening.index + opening.pair.open.length;
    let close = -1;
    for (let index = start; index < text.length; index++) {
      if (!text.startsWith(opening.pair.close, index)) continue;
      const after = text[index + opening.pair.close.length];
      if (opening.pair.single && (index - start < 2 || (after !== undefined && !CLOSING_CONTEXT.test(after)))) continue;
      close = index; break;
    }
    if (close < 0) { cursor = start; continue; }
    for (let index = opening.index; index < close + opening.pair.close.length; index++) mask[index] = true;
    cursor = close + opening.pair.close.length;
  }
  return mask;
}

const STOPWORDS: Record<string, Set<string>> = {
  en: new Set("the a an and or but with without in on at to of for from is are was were be this that it you he she they we as by".split(" ")),
  es: new Set("el la los las un una unos unas y o pero con sin en de del al para por es son está están que se su".split(" ")),
  fr: new Set("le la les un une des et ou mais avec sans dans de du au pour par est sont que".split(" ")),
  de: new Set("der die das ein eine und oder aber mit ohne in von zu den dem ist sind".split(" ")),
  pt: new Set("o a os as um uma uns umas e ou mas com sem de do da em no na para por é são".split(" ")),
  it: new Set("il lo la i gli le un una e o ma con senza di del della in per è sono che".split(" ")),
};

export function detectLanguage(text: string): string {
  if (/[\p{Script=Han}]/u.test(text)) return "zh";
  if (/[\p{Script=Cyrillic}]/u.test(text)) return "ru";
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return "ja";
  if (/[\p{Script=Hangul}]/u.test(text)) return "ko";
  if (/[\p{Script=Arabic}]/u.test(text)) return "ar";
  const mask = quotedMask(text);
  const outside = [...text.matchAll(/./gu)].map(match => mask.slice(match.index ?? 0, (match.index ?? 0) + match[0].length).some(Boolean) ? " " : match[0]).join("").toLocaleLowerCase("und");
  const words = outside.match(/[\p{L}]+/gu) ?? [];
  const scores = Object.entries(STOPWORDS).map(([language, stopwords]) => [language, words.filter(word => stopwords.has(word)).length] as const).sort((a, b) => b[1] - a[1]);
  const [winner, score] = scores[0] ?? ["en", 0];
  const second = scores[1]?.[1] ?? 0;
  if (score >= 2 && score - second >= 1) return winner;
  if (/\b(?:dice|mientras|abre|ventana|mamá|sofá|playa)\b/iu.test(outside)) return "es";
  return "en";
}

const DAY_MONTH_LANGUAGE = new Set("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december english spanish chinese russian japanese korean arabic french german portuguese italian".split(" "));
const SENTENCE_START_WORDS = new Set("says said looks walks runs stands sits smiles laughs turns opens dice mira camina abre".split(" "));

function namesAndCast(text: string, cast: readonly ParseCast[], mask: boolean[]): { names: string[]; castMatches: ParseCast[] } {
  const found: { name: string; index: number; cast: ParseCast | null }[] = [];
  for (const person of cast) {
    if (!person.name) continue;
    const escaped = person.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "giu");
    for (const match of text.matchAll(re)) {
      const index = match.index ?? 0;
      if (!mask.slice(index, index + match[0].length).some(Boolean)) found.push({ name: match[0], index, cast: person });
    }
  }
  const castRanges = found.map(item => ({ start: item.index, end: item.index + item.name.length }));
  const wordRe = /\p{Lu}\p{L}{1,}/gu;
  for (const match of text.matchAll(wordRe)) {
    const index = match.index ?? 0;
    if (mask.slice(index, index + match[0].length).some(Boolean)) continue;
    if (castRanges.some(range => index >= range.start && index < range.end)) continue;
    const before = text.slice(0, index);
    const afterSentenceStop = /[.!?]["”’»」』]?\s*$/u.test(before);
    const firstInSentence = index === 0 || afterSentenceStop || (/^\s*$/u.test(before) && index > 0);
    if (firstInSentence && index > 0 && mask.slice(0, index).some(Boolean)) continue;
    if (firstInSentence && /["“”„«»「」『』‘’']/u.test(before)) continue;
    if (firstInSentence) {
      const rest = text.slice(index + match[0].length);
      const next = rest.match(/^\s+([\p{L}]+)/u)?.[1]?.toLocaleLowerCase("und");
      const nextNext = next && /^(?:and|y)$/u.test(next) ? rest.match(/^\s+[\p{L}]+\s+([\p{Lu}][\p{L}]+)/u)?.[1] : undefined;
      const continuation = !afterSentenceStop && index > 0 && /\b(?:and|or|but|then|while|mientras)\s*$/iu.test(before);
      if (!((next && SENTENCE_START_WORDS.has(next)) || nextNext || continuation)) continue;
    }
    if (match[0] === "I" || DAY_MONTH_LANGUAGE.has(match[0].toLocaleLowerCase("und"))) continue;
    found.push({ name: match[0], index, cast: null });
  }
  found.sort((a, b) => a.index - b.index || (b.name.length - a.name.length));
  const names: string[] = [];
  const castMatches: ParseCast[] = [];
  const seenRanges = new Set<string>();
  for (const item of found) {
    const key = `${item.index}:${item.index + item.name.length}`;
    if (seenRanges.has(key)) continue;
    seenRanges.add(key); names.push(item.name);
    if (item.cast && !castMatches.some(existing => existing.id === item.cast?.id)) castMatches.push(item.cast);
  }
  return { names, castMatches };
}

function exclusions(text: string, mask: boolean[]): string[] {
  const values: string[] = [];
  const re = /\b(no|without|avoid|never|sin)\b/giu;
  for (const match of text.matchAll(re)) {
    const start = (match.index ?? 0) + match[0].length;
    if (mask.slice(match.index ?? 0, start).some(Boolean)) continue;
    let end = text.length;
    const tail = text.slice(start);
    const stop = /[,.;]|\s+(?:and|or|y|o|but|with)(?![\p{L}\p{N}_])/iu.exec(tail);
    if (stop && !mask.slice(start + (stop.index ?? 0), start + (stop.index ?? 0) + stop[0].length).some(Boolean)) end = start + (stop.index ?? 0);
    const phrase = text.slice(start, end).toLocaleLowerCase("und").trim().replace(/\s+/gu, " ");
    if (!phrase) continue;
    const parts = phrase.split(/\s+(?:or|and|y|o)\s+/u);
    const coordinatorStop = stop?.[0].trim().toLocaleLowerCase("und");
    if (stop && coordinatorStop && /^(?:or|and|y|o)$/u.test(coordinatorStop)) {
      const following = tail.slice((stop.index ?? 0) + stop[0].length).trim().split(/[\s,.;]+/u).slice(0, 4).join(" ").toLocaleLowerCase("und");
      if (following) parts.push(following);
    }
    for (const part of parts) {
      const value = part.trim().split(/\s+/u).slice(0, 4).join(" ");
      if (value && !values.includes(value)) values.push(value);
    }
  }
  return values;
}

const ASPECTS = ["9:16", "16:9", "1:1", "3:4", "4:3", "2:3", "3:2", "21:9"] as const;
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const EDIT_PATTERNS: readonly [EditTarget, RegExp][] = [
  ["person", /\b(?:put\s+me\s+in|swap|instead\s+of|replace\b.*\bwith)\b/iu],
  ["timing", /\b(?:cut|trim|shorter|start|end)\b/iu],
  ["object", /\b(?:take\s+off|remove|delete|add\s+a|hat|glasses)\b/iu],
  ["background", /\bbackground\b/iu],
  ["light", /\b(?:brighter|darker|lighter|lighting|exposure)\b/iu],
  ["color", /\b(?:warmer|colder|colou?r|saturat\w*)\b/iu],
  ["sharpness", /\b(?:sharper|blurry|clearer|focus)\b/iu],
  ["framing", /\b(?:crop|zoom|closer|framing)\b/iu],
  ["style", /\b(?:look\s+like|old\s+film|vintage|style)\b/iu],
  ["pace", /\b(?:faster|slower|speed\s+up)\b/iu],
];
const DELIVERY: Record<string, string> = { warmly: "warm", gently: "gentle", slowly: "slow", calmly: "calm", quietly: "quiet", loudly: "loud", excitedly: "excited" };

export function parseWords(input: { words: string; surface: BriefSurface; cast?: readonly ParseCast[] }): ParseResult {
  const { words, surface } = input;
  const quotes = extractQuotes(words);
  const mask = quotedMask(words);
  const maskedText = [...words].map((char, index) => mask[index] ? " " : char).join("");
  const { names, castMatches } = namesAndCast(words, input.cast ?? [], mask);
  let speech: ParseResult["speech"] = "none";
  if (surface !== "song" && surface !== "sound" && surface !== "image") {
    if (quotes.length) speech = "words_given";
    else if (/\b(?:argu|talk|speak|say|says|shout|yell|whisper|chat|conversation|discuss|debate|interview|dice|habla)\w*\b/iu.test(maskedText)) speech = "voices_no_words";
  }
  let aspect: string | null = null;
  const ratio = /(?:^|[^\p{L}\p{N}])((?:9:16|16:9|1:1|3:4|4:3|2:3|3:2|21:9))(?:$|[^\p{L}\p{N}])/u.exec(maskedText)?.[1];
  if (ratio) aspect = ratio;
  else if (/\b(?:vertical|portrait)\b/iu.test(maskedText)) aspect = "9:16";
  else if (/\b(?:landscape|widescreen)\b/iu.test(maskedText)) aspect = "16:9";
  else if (/\bsquare\b/iu.test(maskedText)) aspect = "1:1";
  const secondsMatch = /\b(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\b/iu.exec(maskedText);
  const countMatch = /\b(one|two|three|four|five|six|seven|eight|nine|ten|(?:[2-9]|10))\s+[\p{L}]/iu.exec(maskedText);
  const countWord = countMatch?.[1];
  const count = countWord ? (NUMBER_WORDS[countWord.toLocaleLowerCase("und")] ?? Number(countWord)) : null;
  const editTarget = surface === "edit" ? EDIT_PATTERNS.find(([, pattern]) => pattern.test(maskedText))?.[0] ?? null : null;
  let script: string | null = null;
  let deliveryHint: string | null = null;
  if (surface === "voiceover") {
    const instruction = /^\s*(?:please\s+)?(?:read|say|narrate|speak|voice)\b/iu.test(words);
    const colon = words.indexOf(":");
    script = instruction ? (colon >= 0 ? words.slice(colon + 1).trim() : null) : words;
    const delivery = /\b(warmly|gently|slowly|calmly|quietly|loudly|excitedly)\b/iu.exec(words)?.[1]?.toLocaleLowerCase("und");
    deliveryHint = delivery ? DELIVERY[delivery] ?? null : null;
  }
  return {
    verbatim: { words, quotes, names, exclusions: exclusions(words, mask), language: detectLanguage(words) },
    speech, aspect, seconds: secondsMatch ? Number(secondsMatch[1]) : null, count, castMatches, editTarget, script, deliveryHint,
  };
}
