// MUSIC-LYRICS-02: one strict-schema call writes the whole song sheet (title, caption, lyrics, language, tempo, key). The line target
// follows the song's length so a full song keeps its bridge and last chorus; a failure is a typed error the page can show, never null.
// Rule 6a: the idea, the title and the words are a person's words; nothing here logs them.
import { complete, type LlmMessage } from "@/lib/llm";
import { visibleText } from "@/lib/wellFormed";
import { MUSIC_REFUSAL_LINE, refuseMusicPrompt } from "./policy";
import { clicheHits, rhymeTail } from "./lyricProfile";
import { scoreDraft, type LyricProfile } from "./lyricProfile";
import { buildReferenceProfile, genreKeyFor, ReferenceStore, type ReferenceDeps, type ReferenceProfile } from "./lyricReferences";
import { getHouseholdSettingValue } from "@/lib/settings";
import { dataDir } from "@/lib/paths";
import { HOME_USER_AGENT } from "@/lib/outbound";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lookupLyrics } from "@/lib/media/lyricsLookup";
import { makeDir } from "@/lib/classFolders";

export interface WrittenSong { title: string; caption: string; lyrics: string; instrumental: boolean; language: string; bpm?: number; key?: string }
export interface WriteSongInput { idea: string; seconds: number; language?: string; title?: string; lyrics?: string; bpm?: number; key?: string; instrumental?: boolean; allowReferences?: boolean; referenceDeps?: ReferenceDeps }

export function referenceGuidance(profile: LyricProfile): string {
  const sections = Object.entries(profile.sections).filter(([name, section]) => /verse|chorus/i.test(name) && section.lines > 0);
  const verse = sections.filter(([name]) => /verse/i.test(name)).reduce((sum, [, section]) => sum + section.lines, 0);
  const chorus = sections.filter(([name]) => /chorus/i.test(name)).reduce((sum, [, section]) => sum + section.lines, 0);
  const syllables = sections.length ? Math.round(sections.reduce((sum, [, section]) => sum + section.syllMean, 0) / sections.length) : 0;
  const rhymeDensity = sections.length ? sections.reduce((sum, [, section]) => sum + section.rhymeDensity, 0) / sections.length : 0;
  const rhyme = rhymeDensity >= 0.6 ? "most lines rhyme in pairs" : rhymeDensity >= 0.3 ? "some lines rhyme" : "light rhyme";
  return `Use about ${verse} verse lines and ${chorus} chorus lines, with about ${syllables} syllables per line; ${rhyme}.`;
}

export function realReferenceDeps(): ReferenceDeps {
  return {
    fetchJson: async (url) => { const response = await fetch(url, { headers: { "user-agent": HOME_USER_AGENT }, signal: AbortSignal.timeout(10_000) }); if (!response.ok) throw new Error("reference fetch failed"); return response.json(); },
    lookup: lookupLyrics,
    sleep: (ms) => Bun.sleep(ms),
    now: Date.now,
  };
}

const referenceStores = new Map<string, ReferenceStore>();
function referenceStoreFor(directory: string): ReferenceStore {
  const existing = referenceStores.get(directory);
  if (existing) return existing;
  const store = new ReferenceStore({
    read: () => { const path = join(directory, "lyric-references.json"); return existsSync(path) ? readFileSync(path, "utf8") : null; },
    write: (text) => { makeDir(directory, { recursive: true }); writeFileSync(join(directory, "lyric-references.json"), text, "utf8"); },
  });
  referenceStores.set(directory, store);
  return store;
}
/** Best-effort language for typed lyrics. Script wins; Latin text needs a clear stop-word vote. */
export function guessLyricsLanguage(lyrics: string): string {
  const scripts: Array<[RegExp, string]> = [[/[\u3040-\u30ff]/u, "ja"], [/\p{Script=Hangul}/u, "ko"], [/\p{Script=Han}/u, "zh"], [/\p{Script=Cyrillic}/u, "ru"], [/\p{Script=Arabic}/u, "ar"], [/\p{Script=Hebrew}/u, "he"], [/\p{Script=Devanagari}/u, "hi"], [/\p{Script=Thai}/u, "th"]];
  for (const [pattern, code] of scripts) if (pattern.test(lyrics)) return code;
  const words = lyrics.toLocaleLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  const vocab: Record<string, Set<string>> = {
    en: new Set("the and you that with for this are was your my is in to of we it".split(" ")),
    es: new Set("el la los las y de que en un una es por para con mi tu me".split(" ")),
    fr: new Set("le la les des et de que un une est dans pour avec je tu".split(" ")),
    de: new Set("der die das und ist ein eine ich du nicht mit auf den".split(" ")),
    pt: new Set("o a os as e de que um uma é para com não eu meu".split(" ")),
    it: new Set("il lo la gli le e di che un una è per con non io".split(" ")),
  };
  const scores = Object.entries(vocab).map(([code, set]) => [code, words.filter((word) => set.has(word)).length] as const).sort((a, b) => b[1] - a[1]);
  return scores[0]![1] >= 2 && scores[0]![1] > scores[1]![1] ? scores[0]![0] : "unknown";
}
/** Apply the writer's result identically for Create and chat. */
export function applyWrittenSong<T extends { description: string; lyrics?: string; instrumental?: boolean; title?: string; language?: string; bpm?: number; key?: string }>(value: T, song: WrittenSong, idea = value.description): { value: T; asked?: string } {
  const next = { ...value, instrumental: song.instrumental || value.instrumental, lyrics: song.instrumental ? value.lyrics : song.lyrics,
    title: value.title || song.title || undefined, language: value.language || (song.language !== "unknown" ? song.language : undefined),
    bpm: value.bpm ?? song.bpm, key: value.key ?? song.key, description: song.caption || value.description };
  return { value: next, ...(song.caption && song.caption.trim() !== idea.trim() ? { asked: idea } : {}) };
}
export type WriteSongResult = { ok: true; song: WrittenSong } | { ok: false; code: "model_unavailable" | "bad_output" | "refused"; line: string };

export const SONG_MODEL_LINE = "The writing model did not answer, so no song was made. Try again in a minute.";
export const SONG_BAD_OUTPUT_LINE = "The writing model could not write usable words this time, so no song was made. Try again, or type your own words.";

const SONG_SCHEMA = {
  name: "song",
  strict: true,
  schema: {
    type: "object", additionalProperties: false,
    required: ["title", "caption", "lyrics", "instrumental", "language", "bpm", "key"],
    properties: { title: { type: "string" }, caption: { type: "string" }, lyrics: { type: "string" }, instrumental: { type: "boolean" }, language: { type: "string" }, bpm: { type: "integer" }, key: { type: "string" } },
  },
} as const;

const TAGS = ["Intro", "Verse", "Pre-Chorus", "Chorus", "Bridge", "Outro"] as const;
const QUICK_TAGS = ["Verse", "Chorus"] as const;
const KEY_RE = /^[A-G][#b]?\s?(major|minor|maj|min|m)?$/i;
const ANY_LANGUAGE = "the same language as the idea";
const QUICK_SECONDS = 60;

/** Sung lines for a song this long: the tool's own rate is 6 s a line plus 10 s (sections.ts sungSecondsFor). */
export function lineTarget(seconds: number): number { return Math.max(4, Math.round((seconds - 10) / 6)); }
const range = (n: number) => ({ lo: Math.ceil(n * 0.8), hi: Math.floor(n * 1.2) });

export function splitIdea(idea: string): { topic: string; style: string } {
  const marker = /\s+style\s*:/ig;
  let match: RegExpExecArray | null, last: RegExpExecArray | null = null;
  while ((match = marker.exec(idea))) last = match;
  if (!last) return { topic: idea.trim(), style: "" };
  return { topic: idea.slice(0, last.index).trim(), style: idea.slice(last.index + last[0].length).trim() };
}

const MUSIC_WORDS = /\b(?:riff|guitar|drum|bass|chord|melody|beat|rhythm|palm|mute|amp|solo|scream|growl|string|verse|chorus)\b/i;
const lyricRows = (lyrics: string) => lyrics.split(/\r?\n/).map((row) => row.trim()).filter((row) => row && !isTag(row));
export function plainFailure(lyrics: string, topic: string): string | null {
  const lines = lyricRows(lyrics);
  const lyricText = lines.join("\n");
  if (MUSIC_WORDS.test(lyricText) && !MUSIC_WORDS.test(topic)) return "Your last answer wrote about instruments; keep the lyrics about the person's idea, not music itself.";
  const wordCount = (lyricText.match(/[a-z]+(?:'[a-z]+)?/gi) ?? []).length;
  if (wordCount && clicheHits(lyricText) > 1.5) return "Your last answer used too many stock phrases; use fresh, plain words.";
  const simileLines = lines.filter((line) => /\blike\s+a\b|\bas\s+if\b|\bas\s+\w+\s+as\b/i.test(line)).length;
  if (lines.length && simileLines / lines.length > 0.1) return "Your last answer used too many similes; say what happens in plain words.";
  const sections: string[][] = [];
  let section: string[] = [];
  for (const raw of lyrics.split(/\r?\n/)) {
    if (isTag(raw.trim())) { if (section.length) sections.push(section); section = []; }
    else if (raw.trim()) section.push(raw.trim());
  }
  if (section.length) sections.push(section);
  for (const sectionLines of sections) if (sectionLines.length >= 4) {
    const tails = sectionLines.map((line) => rhymeTail((line.match(/[a-z]+(?:'[a-z]+)?/gi) ?? []).at(-1) ?? ""));
    const paired = tails.filter((tail, index) => tail && tails.some((other, otherIndex) => otherIndex !== index && other === tail)).length;
    if (paired < Math.ceil(sectionLines.length / 2)) return "Your last answer forced or missed the rhymes; use simple rhymes or near rhymes, or reorder the line.";
  }
  return null;
}

const NAME_TO_CODE = (() => {
  const map = new Map<string, string>();
  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    for (const code of ["en", "es", "fr", "de", "it", "pt", "nl", "sv", "da", "no", "fi", "pl", "cs", "sk", "sl", "hr", "sr", "bg", "ro", "hu", "el", "tr", "ru", "uk", "he", "ar", "fa", "ur", "hi", "bn", "ta", "te", "th", "vi", "id", "ms", "tl", "ja", "ko", "zh", "ca", "eu", "gl", "is", "ga", "cy", "af", "sw", "et", "lv", "lt"]) {
      const name = names.of(code); if (name) map.set(name.toLowerCase(), code);
    }
  } catch { /* Intl names unavailable: only codes are understood. */ }
  return map;
})();

/** A code (`es`, `pt-BR`), `unknown`, or an English language name becomes a code the music tool accepts; anything else is `unknown`. */
export function languageCode(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (/^unknown$/i.test(text)) return "unknown";
  const match = /^([a-z]{2,3})(?:[-_]([a-z]{4}|[a-z]{2}))?$/i.exec(text);
  if (match) return `${match[1]!.toLowerCase()}${match[2] ? `-${match[2].length === 2 ? match[2].toUpperCase() : match[2][0]!.toUpperCase() + match[2].slice(1).toLowerCase()}` : ""}`;
  return NAME_TO_CODE.get(text.toLowerCase()) ?? "unknown";
}
export function languageName(code: string | undefined): string {
  if (!code || code === "unknown") return ANY_LANGUAGE;
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; } catch { return code; }
}

export function songPrompt(input: WriteSongInput, n: number, language: string, failure?: string, lastAnswer?: string, guidance?: string): LlmMessage[] {
  const { topic, style } = splitIdea(input.idea);
  const genre = style.split(",")[0]!.trim().split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
  const system = "You write one original song for a family music app and reply with JSON only. Write the lyrics and the title in {language}. "
    + "The caption is always in English: 12 to 50 comma-separated descriptors in this order: vocal language, genre, lead vocal or instrumental, instruments and textures, mood and melody, then the tempo as a number followed by BPM, last. "
    + "A caption is a list of descriptors, never an instruction to a model. "
    + "Lyrics use only these section tags, each on its own line, with a blank line between sections: [Intro], [Verse], [Pre-Chorus], [Chorus], [Bridge], [Outro]. "
    + "Use [Verse] and [Chorus] only for a song of 60 seconds or less. "
    + "Write {n} sung lines in all, about two to three sung words per second, with verses of four to eight lines, a chorus that repeats word for word, and similar syllable counts within a section. "
    + "Do not write stage directions, chords, singer names or text in parentheses. Use a duet only when the idea asks for one. Never use real artists' names, lyrics or melodies. "
    + "The title is two to five words in the lyric language. "
    + "Talk like a person in a conversation. Use everyday words a 12-year-old knows and say what happens. Use at most one figure of speech in the whole song. Do not make objects act like people or pair abstract nouns. Make rhymes natural and simple; when a rhyme would force an odd phrase, use a near rhyme or reorder the line. Verses say what happens; the chorus says the feeling in plain words. Never write about music itself (riffs, guitars, drums, songs, singing or beats) unless the idea is about music. "
    + "If the idea asks for no singing, set instrumental to true and lyrics to the single tag [Instrumental]. "
    + "If the person gave words, tempo, key or title, keep them exactly and fill only what is missing. "
    + "Set language to the lyric language's two-letter ISO 639-1 code, for example en or es. "
    + "Before answering, check the tag set, the line count, the language and that the caption ends with the BPM."
    + (guidance ? ` ${guidance}` : "");
  const user = { idea: topic, ...(genre ? { genre } : {}), language, seconds: input.seconds, lines: n,
    ...(input.instrumental ? { instrumental: true } : {}),
    ...(input.lyrics?.trim() ? { lyrics: input.lyrics } : {}), ...(input.title?.trim() ? { title: input.title.trim() } : {}),
    ...(input.bpm !== undefined ? { bpm: input.bpm } : {}), ...(input.key?.trim() ? { key: input.key.trim() } : {}) };
  const messages: LlmMessage[] = [
    { role: "system", content: system.replace("{language}", language).replace("{n}", String(n)).replace("{seconds}", String(input.seconds)) },
    { role: "user", content: JSON.stringify(user) },
  ];
  if (failure) messages.push({ role: "assistant", content: lastAnswer ?? "" }, { role: "user", content: `${failure} Fix that and answer again with the same JSON shape.` });
  return messages;
}

const unfence = (text: string): string => {
  const clean = visibleText(text).trim();
  const fenced = /^```[a-z]*\s*([\s\S]*?)\s*```$/i.exec(clean);
  if (fenced) return fenced[1]!;
  const open = clean.indexOf("{"), close = clean.lastIndexOf("}");
  return clean.startsWith("{") || open < 0 || close < open ? clean : clean.slice(open, close + 1);
};

/** Tolerates code fences, lyrics as an array of lines and numeric strings. Null when it is not a song at all. */
export function parseDraft(text: string): WrittenSong | null {
  let raw: Record<string, unknown>;
  try { const value = JSON.parse(unfence(text)) as unknown; if (!value || typeof value !== "object" || Array.isArray(value)) return null; raw = value as Record<string, unknown>; } catch { return null; }
  const instrumental = raw.instrumental === true || raw.instrumental === "true";
  const lyrics = (Array.isArray(raw.lyrics) ? raw.lyrics.map((row) => String(row ?? "")).join("\n") : typeof raw.lyrics === "string" ? raw.lyrics : "").replace(/\r\n?/g, "\n").trim();
  if (!lyrics && !instrumental) return null;
  const number = Number(typeof raw.bpm === "string" ? raw.bpm.trim() : raw.bpm);
  const bpm = raw.bpm !== null && raw.bpm !== "" && raw.bpm !== undefined && Number.isFinite(number) ? Math.min(300, Math.max(20, Math.round(number))) : undefined;
  const key = typeof raw.key === "string" && KEY_RE.test(raw.key.trim()) ? raw.key.trim() : undefined;
  return { title: String(raw.title ?? "").trim().slice(0, 60), caption: String(raw.caption ?? "").trim().slice(0, 1000), lyrics: instrumental ? "[Instrumental]" : lyrics,
    instrumental, language: languageCode(raw.language), ...(bpm !== undefined ? { bpm } : {}), ...(key ? { key } : {}) };
}

const isTag = (row: string) => /^\[[^\]]*\]$/.test(row.trim());
const sungLines = (lyrics: string) => lyrics.split("\n").map((row) => row.trim()).filter((row) => row && !isTag(row));
const ENGLISH_WORDS = new Set(["the", "and", "you"]);

/** Why these lyrics cannot be used, in a sentence the model can act on; null when they are fine. */
function lyricsFailure(lyrics: string, input: WriteSongInput, n: number): string | null {
  const quick = input.seconds <= QUICK_SECONDS;
  const allowed: readonly string[] = quick ? QUICK_TAGS : TAGS;
  const rows = lyrics.split("\n").map((row) => row.trim()).filter(Boolean);
  let chorus = false;
  for (const row of rows) {
    if (isTag(row)) {
      const tag = TAGS.find((t) => `[${t.toLowerCase()}]` === row.toLowerCase());
      if (!tag) return `Your last answer used the tag ${row}; use only [Intro], [Verse], [Pre-Chorus], [Chorus], [Bridge] and [Outro].`;
      if (!allowed.includes(tag)) return `Your last answer used the tag ${row}; a song of 60 seconds or less uses only [Verse] and [Chorus].`;
      if (tag === "Chorus") chorus = true;
    } else if (/\([^)]*\)|^\*.*\*$|\*[^*\s][^*]*\*|^(?:intro|verse|pre-chorus|chorus|bridge|outro)\s*\d*\s*:/i.test(row)) {
      return `Your last answer had a stage direction or label in the lyrics ("${row.slice(0, 40)}"); write sung lines only, with no parentheses, asterisks or "Verse 1:" labels.`;
    }
  }
  if (!chorus) return "Your last answer had no [Chorus]; add one.";
  const count = sungLines(lyrics).length; const { lo, hi } = range(n);
  if (count < lo || count > hi) return `Your last answer had ${count} lines; write ${n}.`;
  if (lyrics.length > 3500) return "Your last answer was too long; shorten the lines.";
  const code = (input.language ?? "").trim();
  if (code && code !== "unknown") {
    const base = code.split("-")[0]!.toLowerCase();
    const letters = lyrics.match(/\p{L}/gu) ?? [];
    if (base === "en") {
      if (letters.length && letters.filter((ch) => /[A-Za-z]/.test(ch)).length / letters.length < 0.6) return "Your last answer was not English; write the lyrics and the title in English.";
    } else {
      const words = lyrics.toLowerCase().match(/[a-z']+/g) ?? [];
      const asciiOnly = letters.every((ch) => /[A-Za-z]/.test(ch));
      if (asciiOnly && words.length >= 4 && words.filter((w) => ENGLISH_WORDS.has(w)).length / words.length >= 0.06) {
        const name = languageName(code);
        return `Your last answer was not ${name}; write the lyrics and the title in ${name}.`;
      }
    }
  }
  return null;
}

/** Keep whole lines from the top up to `n` sung lines, never cutting a line, and drop a section tag left without lines. */
function trimTo(lyrics: string, n: number): string {
  const out: string[] = []; let sung = 0;
  for (const row of lyrics.split("\n")) {
    if (!isTag(row) && row.trim()) { if (sung >= n) break; sung++; }
    out.push(row);
  }
  while (out.length && (!out.at(-1)!.trim() || isTag(out.at(-1)!))) out.pop();
  return out.join("\n");
}

/** The caption's last descriptor is the tempo; keep it equal to the tempo the song will use. */
function withTempo(caption: string, bpm: number | undefined): { caption: string; bpm: number | undefined } {
  const tail = /[,\s]*(\d{2,3})\s*BPM\s*$/i.exec(caption);
  const tempo = bpm ?? (tail ? Math.min(300, Math.max(20, Number(tail[1]))) : undefined);
  if (tempo === undefined) return { caption, bpm };
  if (tail && Number(tail[1]) === tempo) return { caption, bpm: tempo };
  const stem = (tail ? caption.slice(0, tail.index) : caption).replace(/[,\s]+$/, "");
  const suffix = `${stem ? ", " : ""}${tempo} BPM`;
  return { caption: `${stem.slice(0, 1000 - suffix.length)}${suffix}`, bpm: tempo };
}

export async function writeSong(input: WriteSongInput): Promise<WriteSongResult> {
  const n = lineTarget(input.seconds);
  const given = input.lyrics?.trim() || "";
  const language = languageName(input.language);
  let reference: ReferenceProfile | null = null;
  try {
    if (input.allowReferences === true && getHouseholdSettingValue("music.lyric_references_online") === true) {
      const { topic, style } = splitIdea(input.idea);
      const genre = genreKeyFor(`${topic} ${style}`);
      if (genre) {
        const deps = input.referenceDeps ?? realReferenceDeps();
        const store = referenceStoreFor(dataDir);
        reference = store.get(genre, deps.now());
        if (!reference) {
          reference = await buildReferenceProfile(genre, deps);
          if (reference) store.put(genre, reference, deps.now());
        }
      }
    }
  } catch { reference = null; }
  const guidance = reference ? referenceGuidance(reference.profile) : undefined;
  let failure: string | undefined, lastText = "", last: WrittenSong | null = null;
  const finish = (draft: WrittenSong): WriteSongResult => {
    const instrumental = !!input.instrumental || draft.instrumental;
    const tempo = withTempo(draft.caption, input.bpm ?? draft.bpm);
    const given_language = (input.language ?? "").trim();
    const song: WrittenSong = { title: input.title?.trim().slice(0, 200) || draft.title, caption: tempo.caption, lyrics: instrumental ? "[Instrumental]" : given || draft.lyrics, instrumental,
      language: given_language ? given_language : draft.language, ...(tempo.bpm !== undefined ? { bpm: tempo.bpm } : {}),
      ...((input.key?.trim() || draft.key) ? { key: input.key?.trim() || draft.key } : {}) };
    return { ok: true, song };
  };
  let plainOnlyFailure = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const retry = attempt > 0;
    let result;
    try { result = await complete("chat", songPrompt(input, n, language, retry ? failure : undefined, lastText, guidance), { temperature: 0.9, response_format: { type: "json_schema", json_schema: SONG_SCHEMA } }); }
    catch { return { ok: false, code: "model_unavailable", line: SONG_MODEL_LINE }; }
    if (!result.ok) return { ok: false, code: "model_unavailable", line: SONG_MODEL_LINE };
    lastText = result.value.text;
    const draft = parseDraft(lastText);
    last = draft;
    if (refuseMusicPrompt([visibleText(lastText), draft?.title, draft?.caption, draft?.lyrics].join("\n"))) return { ok: false, code: "refused", line: MUSIC_REFUSAL_LINE.minor_sexual };
    if (!draft) { failure = "Your last answer was not the JSON object asked for."; continue; }
    if (input.instrumental || draft.instrumental || given) return finish(draft);
    const validityFailure = lyricsFailure(draft.lyrics, input, n);
    if (validityFailure && attempt >= 1) { failure = validityFailure; break; }
    failure = validityFailure ?? plainFailure(draft.lyrics, splitIdea(input.idea).topic) ?? undefined;
    if (!failure && reference) {
      const score = scoreDraft(draft.lyrics, [reference.profile]).overall;
      if (score < 0.45 && attempt < 2) failure = `Your last answer's line lengths and rhymes were far from this style; match about ${Math.round(Object.values(reference.profile.sections).filter((section) => section.lines > 0).reduce((sum, section) => sum + section.syllMean, 0) / Math.max(1, Object.values(reference.profile.sections).filter((section) => section.lines > 0).length))} syllables per line.`;
    }
    plainOnlyFailure = !validityFailure && !!failure;
    if (!failure) return finish(draft);
    if (validityFailure) plainOnlyFailure = false;
  }
  if (last && !last.instrumental && failure && !lyricsFailure(last.lyrics, input, n)) return finish(last);
  if (last && plainOnlyFailure && !last.instrumental && !lyricsFailure(last.lyrics, input, n)) return finish(last);
  // Both answers failed. A too-long answer may still be trimmed at a line boundary, and only when its tags and language are valid.
  if (last && !last.instrumental) {
    const trimmed = trimTo(last.lyrics, n);
    if (trimmed && trimmed !== last.lyrics && !lyricsFailure(trimmed, input, n)) return finish({ ...last, lyrics: trimmed });
  }
  return { ok: false, code: "bad_output", line: SONG_BAD_OUTPUT_LINE };
}


/** For callers that want only the words; null for any failure. New code calls `writeSong` and shows its line. */
export async function writeSongLyrics(input: { description: string; seconds: number; language?: string; title?: string }): Promise<string | null> {
  const written = await writeSong({ idea: input.description, seconds: input.seconds, language: input.language, title: input.title });
  return written.ok ? written.song.lyrics : null;
}
