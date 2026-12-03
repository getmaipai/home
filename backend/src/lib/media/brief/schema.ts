import { z } from "zod";

export const BRIEF_VERSION = 1 as const;
export const BRIEF_SURFACES = ["video", "image", "film_shot", "edit", "song", "sound", "voiceover"] as const;
export type BriefSurface = (typeof BRIEF_SURFACES)[number];
export const FIELD_SOURCES = ["typed", "chip", "preference", "default", "model"] as const;
export type FieldSource = (typeof FIELD_SOURCES)[number];

export const BriefLane = z.enum(["child", "teen", "adult", "general"]);
export const Pace = z.enum(["slow", "normal", "quick"]);
export const Field = z.object({ value: z.string().trim().min(1).max(300), source: z.enum(FIELD_SOURCES), locked: z.boolean() }).strict();
export type Field = z.infer<typeof Field>;

const Surface = z.enum(BRIEF_SURFACES);
const F = Field.nullable();
const boundedStrings = (max: number) => z.array(z.string()).max(max);
const person = z.object({ name: z.string(), cast_id: z.string().nullable(), look: z.string().nullable(), age_band: z.enum(["child", "teen", "adult", "unknown"]) }).strict();
const musicBlock = z.object({
  genre: F, mood: F, tempo_bpm: z.number().min(30).max(300).nullable(), key: z.string().nullable(), instruments: z.array(Field).max(4),
  structure: z.array(Field).max(6), vocals: z.enum(["instrumental", "sung"]).nullable(), language: z.string(),
  lyrics: z.object({ text: z.string(), source: z.enum(["typed", "written"]) }).strict().nullable(), length_seconds: z.number().positive().nullable(),
}).strict();

const mediaBriefShape = z.object({
  v: z.literal(1), surface: Surface,
  verbatim: z.object({ words: z.string().max(4000), quotes: boundedStrings(12), names: boundedStrings(12), exclusions: boundedStrings(12), language: z.string().min(2).max(8) }).strict(),
  mode: z.object({ useMyWordsExactly: z.boolean(), richness: z.enum(["light", "normal", "rich"]) }).strict(),
  subject: z.object({ people: z.array(person).max(6), things: z.array(Field).max(6), count: z.number().int().min(1).nullable() }).strict(),
  action: z.object({ steps: z.array(z.object({ text: Field, pace: Pace }).strict()).max(3), beats: z.array(Field).max(3) }).strict(),
  setting: z.object({ place: F, time_of_day: F, weather_air: F }).strict(),
  light: z.object({ source: F, direction: F, quality: F, warmth: F }).strict(),
  camera: z.object({ framing: F, angle: F, move: F, lens_feel: F }).strict(),
  look: z.object({ style: F, grade: F, references: z.array(Field).max(3) }).strict(),
  mood: z.object({ mood: F, physical_cues: z.array(Field).max(3) }).strict(),
  sound: z.object({ ambience: F, events: z.array(Field).max(2), music: z.union([z.literal("none"), Field]), speech: z.enum(["none", "words_given", "voices_no_words"]) }).strict(),
  dialogue: z.array(z.object({ speaker: z.string(), text: z.string(), language: z.string(), delivery: F, order: z.number().int().min(0) }).strict()).max(12),
  voiceover: z.object({ voice: z.string().nullable(), script: z.string(), delivery: F, pace: Pace.nullable(), emphasis: boundedStrings(6) }).strict().nullable(),
  music: musicBlock.nullable(),
  edit: z.object({ op: z.string(), target_aspect: z.string().nullable(), amount: z.enum(["light", "moderate", "strong"]), keep: boundedStrings(12), source_ref: z.string().nullable() }).strict().nullable(),
  format: z.object({ aspect: z.string().nullable(), seconds: z.number().positive().nullable(), level: z.enum(["standard", "boost", "max"]).nullable(), text_in_picture: boundedStrings(4) }).strict(),
  constraints: z.object({ avoid: boundedStrings(8), lane: BriefLane, age_notes: z.string().nullable() }).strict(),
  continuity: z.object({ look_paragraph: z.string().nullable(), cast_locks: z.array(z.object({ name: z.string(), look: z.string() }).strict()).max(6), location_lights: z.record(z.string(), z.string()), camera_sides: z.record(z.string(), z.string()), carries_from_previous: z.string().nullable() }).strict().nullable(),
  inferred: z.array(z.object({ aspect: z.string(), value: z.string(), source: z.enum(FIELD_SOURCES), reason: z.string() }).strict()).max(24),
  question: z.object({ asked: z.boolean(), text: z.string(), options: z.array(z.string()).min(2).max(3), answer: z.string().nullable() }).strict().nullable(),
  readable: z.object({ text: z.string().max(1800), language: z.string() }).strict(),
}).strict();

export const MediaBrief: z.ZodType<z.infer<typeof mediaBriefShape>> = mediaBriefShape.superRefine((brief, ctx) => {
  const required: Partial<Record<BriefSurface, keyof typeof brief>> = { edit: "edit", voiceover: "voiceover", song: "music" };
  const key = required[brief.surface];
  if (key && brief[key] === null) {
    const section = key === "edit" ? "edit" : key === "music" ? "music" : "voiceover";
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [section], message: `The brief for ${brief.surface === "song" ? "a song" : `an ${brief.surface}`} needs a ${section} section. Rebuild the brief from the person's words.` });
  }
});
export type MediaBrief = z.infer<typeof MediaBrief>;

export function field(value: string, source: FieldSource, locked = false): Field {
  return Field.parse({ value, source, locked });
}

const CJK_RUN = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;
export function countWords(text: string): number {
  const runs = text.match(/[\p{L}\p{N}']+/gu) ?? [];
  return runs.reduce((sum, run) => sum + (CJK_RUN.test(run) ? Math.ceil([...run].length / 2) : 1), 0);
}

export function dialogueSecondsNeeded(brief: MediaBrief): number {
  const seconds = brief.dialogue.reduce((sum, line) => sum + countWords(line.text) * 0.4, 0);
  return Math.round(seconds * 10) / 10;
}

export function emptyBrief(input: { surface: BriefSurface; words: string; lane: z.infer<typeof BriefLane>; language?: string }): MediaBrief {
  const language = input.language ?? "en";
  return MediaBrief.parse({
    v: BRIEF_VERSION, surface: input.surface,
    verbatim: { words: input.words, quotes: [], names: [], exclusions: [], language },
    mode: { useMyWordsExactly: false, richness: "normal" },
    subject: { people: [], things: [], count: null }, action: { steps: [], beats: [] },
    setting: { place: null, time_of_day: null, weather_air: null }, light: { source: null, direction: null, quality: null, warmth: null },
    camera: { framing: null, angle: null, move: null, lens_feel: null }, look: { style: null, grade: null, references: [] },
    mood: { mood: null, physical_cues: [] }, sound: { ambience: null, events: [], music: "none", speech: "none" }, dialogue: [],
    voiceover: input.surface === "voiceover" ? { voice: null, script: "", delivery: null, pace: null, emphasis: [] } : null,
    music: input.surface === "song" ? { genre: null, mood: null, tempo_bpm: null, key: null, instruments: [], structure: [], vocals: null, language, lyrics: null, length_seconds: null } : null,
    edit: input.surface === "edit" ? { op: "change", target_aspect: null, amount: "moderate", keep: [], source_ref: null } : null,
    format: { aspect: null, seconds: null, level: null, text_in_picture: [] }, constraints: { avoid: [], lane: input.lane, age_notes: null },
    continuity: null, inferred: [], question: null, readable: { text: input.words, language },
  });
}

export function parseMediaBrief(raw: unknown): { ok: true; brief: MediaBrief } | { ok: false; line: string } {
  const result = MediaBrief.safeParse(raw);
  if (result.success) return { ok: true, brief: result.data };
  const issue = result.error.issues[0];
  if (!issue) return { ok: false, line: "The prompt brief is not valid (brief: validation failed). Rebuild it from the person's words." };
  const path = issue.path.length ? issue.path.join(".") : "brief";
  return { ok: false, line: `The prompt brief is not valid (${path}: ${issue.message}). Rebuild it from the person's words.` };
}
