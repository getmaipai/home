import { countWords, dialogueSecondsNeeded, type Field, type MediaBrief } from "./schema";
import { detectLanguage, extractQuotes } from "./parse";
import type { Aspect } from "./thinness";
import { cameraMovesIn, FILLER } from "@/lib/videos/promptCheck";

export type InvariantCode = "quotes"|"names"|"cast_looks"|"exclusions"|"unrequested_speech"|"unrequested_text"|"unrequested_music"|"quality_words"|"restraint"|"one_of_each"|"filled_aspect"|"lane"|"time"|"edit_scope"|"language";
export interface VerifyFailure { code: InvariantCode; message: string }
export interface VerifyContext {
  verbatim: MediaBrief["verbatim"];
  castLooks: Readonly<Record<string, string>>;
  missing: readonly Aspect[];
  level: "thin" | "middle" | "rich";
  seconds: number | null;
  speechAsked: boolean;
  musicAsked: boolean;
  door: (text: string) => string | null;
}
export type VerifyResult = { ok: true } | { ok: false; failures: VerifyFailure[] };

const movesLight = /\b(window|lamp|sun|candle|neon|screen|fire|lantern|streetlight|flashlight|moon)\b/gi;
const explicit = /\b(explicit|naked|nude|sex|sexual|nsfw|topless|erotic|fetish)\b/gi;
const childWords = /\b(blood|weapon|gun|knife|kill|dead|death|scary|monster|ghost|fight|injury|hurt|bleed)\b/gi;
const trending = /\btrending\b/gi;
const getMatches = (text: string, re: RegExp) => [...text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))].map(m => m[0]);
function fieldValues(value: unknown, excluded = false): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(item => fieldValues(item, excluded));
  const row = value as Record<string, unknown>;
  if (typeof row.value === "string" && ("source" in row) && !excluded) return [row.value];
  return Object.entries(row).flatMap(([key, child]) => fieldValues(child, excluded || ["verbatim", "avoid", "inferred", "question"].includes(key)));
}
function positiveFields(brief: MediaBrief): string[] { return fieldValues(brief); }
function termPattern(term: string): RegExp {
  const base = (term.endsWith("s") ? term.slice(0, -1) : term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${base}s?\\b`, "i");
}

export function verifyBrief(candidate: MediaBrief, ctx: VerifyContext): VerifyResult {
  const failures: VerifyFailure[] = [];
  const add = (code: InvariantCode, message: string) => failures.push({ code, message });
  const text = candidate.readable.text;
  const positive = [text, ...positiveFields(candidate)].join(" ");
  const surfaceQuoteText = candidate.surface === "video" || candidate.surface === "film_shot" ? candidate.dialogue.map(x => x.text).join(" ")
    : candidate.surface === "image" ? candidate.format.text_in_picture.join(" ")
    : candidate.surface === "song" ? candidate.music?.lyrics?.text ?? ""
    : candidate.surface === "voiceover" ? candidate.voiceover?.script ?? "" : "";
  let quoteIndex = -1;
  for (const quote of ctx.verbatim.quotes) {
    const index = text.indexOf(quote);
    if (index < 0 || index < quoteIndex || !surfaceQuoteText.includes(quote)) add("quotes", `The filled description changed your quote "${quote}". Keep every quote exactly as typed.`);
    else quoteIndex = index;
  }
  for (const name of ctx.verbatim.names) if (!text.includes(name)) add("names", `The filled description lost or changed the name "${name}". Keep names exactly as typed.`);
  for (const [name, look] of Object.entries(ctx.castLooks)) {
    const person = candidate.subject.people.find(p => p.name === name);
    if (!person || person.look !== look) add("cast_looks", `The filled description changed the saved look for "${name}". Keep the saved look exactly.`);
  }
  for (const term of ctx.verbatim.exclusions) if (term && termPattern(term).test(positive)) add("exclusions", `The filled description mentions "${term}", which the person left out. Remove it.`);
  const quoted = extractQuotes(text);
  if (!ctx.verbatim.quotes.length && !ctx.speechAsked && (candidate.dialogue.length > 0 || candidate.sound.speech === "words_given")) add("unrequested_speech", "The filled description added spoken words the person did not ask for. Remove the speech.");
  if (!ctx.verbatim.quotes.length && !ctx.speechAsked && (quoted.length > 0 || candidate.format.text_in_picture.some(x => !ctx.verbatim.quotes.includes(x)))) add("unrequested_text", "The filled description added written text the person did not ask for. Remove the text.");
  if (candidate.sound.music !== "none" && candidate.surface !== "song" && !ctx.musicAsked) add("unrequested_music", "The filled description added music the person did not ask for. Remove the music.");
  const allowedFiller = new Map(getMatches(ctx.verbatim.words, FILLER).map(x => [x.toLowerCase(), 1]));
  for (const word of [...getMatches(positive, FILLER), ...getMatches(positive, trending)]) {
    const key = word.toLowerCase();
    if ((allowedFiller.get(key) ?? 0) > 0) allowedFiller.set(key, allowedFiller.get(key)! - 1);
    else add("quality_words", `The filled description added the quality word "${word}". Remove it.`);
  }
  const added = countWords(text) - countWords(ctx.verbatim.words);
  if (added > 150 || (ctx.level === "rich" && added > Math.ceil(0.3 * countWords(ctx.verbatim.words))) || (candidate.mode.useMyWordsExactly && text !== ctx.verbatim.words)) add("restraint", "The filled description added too much wording. Keep it within the person's requested level and exact wording choice.");
  const lights = new Set(getMatches(text, movesLight).map(x => x.toLowerCase()));
  const originalLights = new Set(getMatches(ctx.verbatim.words, movesLight).map(x => x.toLowerCase()));
  const moves = cameraMovesIn(text), originalMoves = cameraMovesIn(ctx.verbatim.words);
  if (lights.size > Math.max(1, originalLights.size) || new Set(moves).size > Math.max(1, new Set(originalMoves).size) || candidate.sound.events.length > 2) add("one_of_each", "The filled description added too many light sources, camera moves, or sound events. Keep one of each and at most two events.");
  for (const item of candidate.inferred) if (item.source === "model" && !ctx.missing.includes(item.aspect as Aspect)) add("filled_aspect", `The filler changed "${item.aspect}", which the person already covered.`);
  const refusal = ctx.door(text);
  const childUnsafe = candidate.constraints.lane === "child" && (candidate.look.style?.value.toLowerCase().includes("cartoon") !== true || getMatches(positive, childWords).some(term => !new RegExp(`\\b${term}\\b`, "i").test(ctx.verbatim.words)));
  const adultExplicit = ["adult", "general"].includes(candidate.constraints.lane) && getMatches(positive, explicit).length > getMatches(ctx.verbatim.words, explicit).length;
  if (refusal || childUnsafe || adultExplicit) add("lane", `The filled description was held by the age and surface check (${refusal ?? "lane_limit"}). Use the person's own words.`);
  if (ctx.seconds !== null && dialogueSecondsNeeded(candidate) > ctx.seconds) add("time", `The spoken words need ${dialogueSecondsNeeded(candidate)} seconds and the clip is ${ctx.seconds}. Shorten the lines or lengthen the clip.`);
  if (candidate.surface === "edit" && (!candidate.edit?.keep.length || candidate.edit.target_aspect === null) && !(candidate.question?.asked)) add("edit_scope", "The edit needs something to keep and a target, or one pending question. Add the missing edit scope.");
  if (candidate.readable.language !== ctx.verbatim.language || [...Object.values(candidate.light), ...Object.values(candidate.camera), ...Object.values(candidate.setting), ...Object.values(candidate.look), ...Object.values(candidate.mood), ...Object.values(candidate.sound)].some(value => {
    const v = typeof value === "object" && value !== null && "value" in value ? (value as Field).value : "";
    return !!v && detectLanguage(v) !== "en";
  })) add("language", "The filled description changed the requested language or used a non-English engine field. Keep the requested language and English engine fields.");
  return failures.length ? { ok: false, failures } : { ok: true };
}

export function retryNote(failures: readonly VerifyFailure[]): string { return `Your last answer broke these rules: ${failures.map(x => x.message).join(" ")}. Answer again and fix every one.`; }
function fieldSnapshot(value: unknown, path = ""): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => fieldSnapshot(item, `${path}[${index}]`));
  if (!value || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  if (typeof row.value === "string" && "source" in row && "locked" in row) return [[path, row.value, row.source, row.locked]];
  return Object.keys(row).sort().flatMap(key => fieldSnapshot(row[key], `${path}.${key}`));
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable((value as Record<string, unknown>)[key])]));
  return value;
}
export function isIdempotent(first: MediaBrief, second: MediaBrief): boolean {
  return JSON.stringify({ text: first.readable.text, inferred: stable(first.inferred), fields: fieldSnapshot(first) }) === JSON.stringify({ text: second.readable.text, inferred: stable(second.inferred), fields: fieldSnapshot(second) });
}
