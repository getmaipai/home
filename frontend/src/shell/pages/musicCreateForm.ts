// MP-U1 and MP-05: the logic of the Music composer, with nothing drawn here. The composer (MusicComposer.tsx), its mode data
// (musicComposerMode.ts) and the chat tool (`generate_music`) take the same fields: description, words, title, instrumental, vocal
// language, tier, takes, seed, length, tempo and key. The sound maker's fields live here too (`soundBody`).
import { i18n } from "@lingui/core";
import type { DraftSheet, FileEditBody, MakeSongBody, MakeSoundBody, SongPlan } from "@/lib/musicApi";

export type { DraftSheet };

export type Takes = 1 | 2 | 3;
export type Tier = "standard" | "boost" | "max";
export interface CreateForm {
  /** What the song is about and how it sounds: the composer's field. */
  idea: string;
  lyrics: string; title: string; instrumental: boolean;
  /** A language code, or "" to let the model choose. */
  language: string;
  tier: Tier;
  takes: Takes;
  /** The seed as typed; empty means a fresh one. */
  seed: string;
  length: "quick" | "full" | "";
  /** 0 means Auto. */
  bpm: number;
  /** "" means Auto. */
  key: string;
  styleId: string | null; bandId: string | null;
  /** Style chips picked (the built-in starters and the person's own words). */
  tags: string[];
}

export const EMPTY_FORM: CreateForm = { idea: "", lyrics: "", title: "", instrumental: false, language: "", tier: "standard", takes: 1, seed: "", length: "", bpm: 0, key: "", styleId: null, bandId: null, tags: [] };
export const MAX_TAGS = 8;
export const SEED_MAX = 2_147_483_646;
export const BPM_MIN = 40;
export const BPM_MAX = 240;

/** The structure tags the lyrics box offers; each one goes in at the cursor on a line of its own. */
export const STRUCTURE_TAGS = ["Intro", "Verse", "Chorus", "Bridge", "Outro"] as const;

/** A short starter list for the style presets. Home's own data: the person's saved styles and bands come first. */
export const STARTER_STYLE_CHIPS = ["Dreamy indie pop", "Lo-fi beats", "Cinematic score", "Upbeat funk", "Acoustic folk", "Synthwave", "Jazz ballad", "Epic orchestral",
  "Bedroom pop", "Soul", "Bossa nova", "Classic rock", "Ambient", "Hip hop", "Reggae", "Country"] as const;

export const LANGUAGES: Array<{ id: string; label: () => string }> = [
  { id: "", label: () => i18n._({ id: "Auto", message: "Auto" }) },
  { id: "en", label: () => i18n._({ id: "English", message: "English" }) }, { id: "es", label: () => i18n._({ id: "Spanish", message: "Spanish" }) },
  { id: "fr", label: () => i18n._({ id: "French", message: "French" }) }, { id: "de", label: () => i18n._({ id: "German", message: "German" }) },
  { id: "it", label: () => i18n._({ id: "Italian", message: "Italian" }) }, { id: "pt", label: () => i18n._({ id: "Portuguese", message: "Portuguese" }) },
  { id: "ja", label: () => i18n._({ id: "Japanese", message: "Japanese" }) }, { id: "ko", label: () => i18n._({ id: "Korean", message: "Korean" }) },
  { id: "zh", label: () => i18n._({ id: "Chinese", message: "Chinese" }) }, { id: "ru", label: () => i18n._({ id: "Russian", message: "Russian" }) },
];

const ROOTS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
/** The keys the tool accepts (`^[A-G][#b]?\s?(major|minor)`): twelve roots in major and minor. */
export const KEYS: string[] = ROOTS.flatMap((root) => [`${root} major`, `${root} minor`]);

/** Put `[Tag]` into `text` at the cursor (or over the selection), on a line of its own. Returns the new text and where the cursor goes. */
export function insertStructureTag(text: string, start: number, end: number, tag: string): { text: string; caret: number } {
  const before = text.slice(0, start), after = text.slice(end);
  const lead = before.length === 0 || before.endsWith("\n") ? "" : "\n";
  const trail = after.startsWith("\n") ? "" : "\n";
  return { text: `${before}${lead}[${tag}]${trail}${after}`, caret: before.length + lead.length + tag.length + 2 + trail.length };
}

/** Pick a chip, or put it back. The list never grows past eight. */
export function toggleTag(tags: string[], name: string): string[] {
  if (tags.includes(name)) return tags.filter((one) => one !== name);
  return tags.length < MAX_TAGS ? [...tags, name] : tags;
}

const isStarter = (name: string) => (STARTER_STYLE_CHIPS as readonly string[]).includes(name);
/** The Starter preset: one built-in style at a time. It replaces the starter picked before and leaves the person's own chips alone; "" takes it out. */
export function setStarter(tags: string[], name: string): string[] {
  const own = tags.filter((one) => !isStarter(one));
  return name ? [...own, name].slice(-MAX_TAGS) : own;
}
/** The built-in style on show in the Starter preset, or "". */
export function starterOf(tags: string[]): string { return tags.find(isStarter) ?? ""; }

/** What the song is described by: the idea with the picked style chips after it. */
export function describeSong(form: Pick<CreateForm, "idea" | "tags">): string {
  const base = form.idea.trim();
  return form.tags.length ? `${base ? `${base} ` : ""}Style: ${form.tags.join(", ")}.` : base;
}

/** The seed as a number when it is a whole number from 1 up; null when empty or not usable. */
export function parseSeed(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= 1 && value <= SEED_MAX ? value : null;
}

/** The label of the primary button: it says how many songs it makes. */
export function createLabel(takes: Takes): string {
  return i18n._({ id: "{count, plural, one {Make a song} other {Make # songs}}", message: "{count, plural, one {Make a song} other {Make # songs}}", values: { count: takes } });
}
export function soundLabel(takes: number): string {
  return i18n._({ id: "{count, plural, one {Make a sound} other {Make # sounds}}", message: "{count, plural, one {Make a sound} other {Make # sounds}}", values: { count: takes } });
}

export interface CreateState { engineMissing: boolean; statusPending: boolean; making: boolean; adult: boolean; blocked: string }
/** Why the primary button is off, in a plain line, or "" when it is on. The order is the order a person can fix them. */
export function createBlocker(form: CreateForm, state: CreateState, lines: { adult: string; engine: string }, noun: "song" | "sound" = "song"): string {
  if (!state.adult) return lines.adult;
  if (state.blocked) return state.blocked;
  if (state.engineMissing) return lines.engine;
  if (state.statusPending) return noun === "song" ? i18n._({ id: "Checking that this computer can make songs.", message: "Checking that this computer can make songs." }) : i18n._({ id: "Checking that this computer can make sounds.", message: "Checking that this computer can make sounds." });
  if (state.making) return noun === "song" ? i18n._({ id: "Your song is being started.", message: "Your song is being started." }) : i18n._({ id: "Your sound is being started.", message: "Your sound is being started." });
  if (noun === "sound") return form.idea.trim().length < 3 ? i18n._({ id: "Describe the sound in at least 3 characters to start.", message: "Describe the sound in at least 3 characters to start." }) : "";
  if (describeSong(form).length < 3) return i18n._({ id: "Say what the song is about to start.", message: "Say what the song is about to start." });
  if (form.seed.trim() !== "" && parseSeed(form.seed) === null) return i18n._({ id: "The seed is a whole number from 1 up, or leave it empty.", message: "The seed is a whole number from 1 up, or leave it empty." });
  return "";
}

/** The body the composer sends: only what the person filled in; nothing is sent for an empty optional field or for Standard. */
export function createBody(form: CreateForm): MakeSongBody {
  const seed = parseSeed(form.seed);
  return {
    idea: describeSong(form),
    ...(!form.instrumental && form.lyrics.trim() ? { lyrics: form.lyrics } : {}),
    ...(form.instrumental ? { instrumental: true } : {}),
    ...(form.title.trim() ? { title: form.title.trim() } : {}),
    ...(form.language ? { language: form.language } : {}),
    ...(form.length ? { length: form.length } : {}),
    ...(form.bpm > 0 ? { bpm: Math.round(form.bpm) } : {}),
    ...(form.key ? { key: form.key } : {}),
    ...(form.takes > 1 ? { takes: form.takes } : {}),
    ...(seed !== null ? { seed } : {}),
    ...(form.tier !== "standard" ? { tier: form.tier } : {}),
    ...(form.styleId ? { song_style: form.styleId } : {}),
    ...(form.bandId ? { band: form.bandId } : {}),
  };
}

export interface SoundForm { seconds: string; loop: boolean; stick: "words" | "surprise" }
export const EMPTY_SOUND: SoundForm = { seconds: "3", loop: false, stick: "words" };
export const SOUND_SECONDS = ["3", "5", "10", "20", "30", "60"] as const;
/** The body for a sound: the composer's words plus the sound chips; takes ride only above one. */
export function soundBody(description: string, sound: SoundForm, takes: number): MakeSoundBody {
  const seconds = Number(sound.seconds);
  return { description: description.trim(), ...(sound.seconds.trim() && Number.isFinite(seconds) && seconds > 0 ? { seconds } : {}), loop: sound.loop, stick_to_words: sound.stick === "words", ...(takes > 1 ? { takes } : {}) };
}

/** "Make another like this": the form filled from a made song, with its seed, so the same seed with changed words keeps the feel. */
export function formLikeSong(card: { title: string | null; description: string | null; lyrics: string | null; seed?: number | null }): CreateForm {
  return { ...EMPTY_FORM, idea: card.description ?? "", lyrics: card.lyrics ?? "", title: card.title ?? "", seed: card.seed ? String(card.seed) : "" };
}

/** What a brought song can become (the Change chip). Restyle is the composer's own words; the others need no words. */
export type EditChange = "restyle" | "parts" | "stems" | "voice_swap";
export const EDIT_CHANGES: readonly EditChange[] = ["restyle", "parts", "stems", "voice_swap"];

/** The request for a brought song. `style` is the words the person typed (and the picked style chips); `voice` a household voice id. */
export function editBody(fileId: string, change: EditChange, style: string, voice: string): FileEditBody {
  return { file_id: fileId, change, ...(change === "voice_swap" ? { voice } : {}), ...(change === "restyle" ? { style: style.trim() } : {}), ...(change === "parts" ? { parts: { drop: ["vocals"] } } : {}) };
}
/** Why the button is off for a brought song, or "". Restyle needs a few words; a voice swap needs a household voice. */
export function editBlocker(change: EditChange, style: string, voice: string): string {
  if (change === "restyle" && style.trim().length < 3) return i18n._({ id: "Say how the song should sound instead, in at least 3 characters.", message: "Say how the song should sound instead, in at least 3 characters." });
  if (change === "voice_swap" && !voice) return i18n._({ id: "Choose a voice to sing it.", message: "Choose a voice to sing it." });
  return "";
}

/** A band, an album or a style starts from its name; the editor opens on it for the rest. */
export type RecordKind = "band" | "album" | "song_style";
export function recordBlocker(kind: RecordKind, name: string): string {
  if (name.trim()) return "";
  return kind === "band" ? i18n._({ id: "Name your band to start.", message: "Name your band to start." }) : kind === "album" ? i18n._({ id: "Name your album to start.", message: "Name your album to start." }) : i18n._({ id: "Name your style to start.", message: "Name your style to start." });
}

// MUSIC-CREATE-PREVIEW: Home writes the song sheet into the fields before anything is made, and the person can undo it.
export interface DraftState { form: CreateForm; tags: string[] }
const MAKE_KEY = /^([A-G])([#b]?)\s?(major|maj|minor|min|m)?$/i;
/** A key Home wrote ("G major", "Gm", "Eb min") as one the Key box offers; null when the box has no such key. */
function shownKey(raw: string | null): string | null {
  const match = raw ? MAKE_KEY.exec(raw.trim()) : null;
  if (!match) return null;
  const mode = match[3]?.toLowerCase();
  const key = `${match[1]!.toUpperCase()}${match[2] ?? ""} ${mode === "m" || mode === "min" || mode === "minor" ? "minor" : "major"}`;
  return KEYS.includes(key) ? key : null;
}
/** The caption's descriptors as style chips: trimmed, without repeats, at most eight. */
function captionTags(caption: string): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  for (const piece of caption.split(",")) {
    const name = piece.trim(); const id = name.toLowerCase();
    if (name && !seen.has(id)) { seen.add(id); out.push(name); }
  }
  return out.slice(0, MAX_TAGS);
}
/** The fields a draft fills, with what they held: `next` is what to show, `previous` is what Undo puts back. Home's own fields stay as they were when the draft has nothing for them. */
export function applyDraft(form: CreateForm, tags: string[], draft: DraftSheet): { next: DraftState; previous: DraftState } {
  const language = draft.language.split("-")[0]!.toLowerCase();
  const key = shownKey(draft.key);
  const caption = captionTags(draft.caption);
  const next: CreateForm = {
    ...form, instrumental: draft.instrumental,
    ...(!draft.instrumental && draft.lyrics.trim() ? { lyrics: draft.lyrics } : {}),
    ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
    ...(draft.bpm !== null && Number.isFinite(draft.bpm) ? { bpm: Math.min(BPM_MAX, Math.max(BPM_MIN, Math.round(draft.bpm))) } : {}),
    ...(key ? { key } : {}),
    ...(LANGUAGES.some((one) => one.id && one.id === language) ? { language } : {}),
  };
  return { next: { form: next, tags: caption.length ? caption : tags }, previous: { form, tags } };
}
const DRAFT_FIELDS = ["lyrics", "title", "bpm", "key", "language", "instrumental"] as const;
/** Put the earlier fields back, except any the person changed after the draft: their own change always wins. */
export function undoDraft(current: DraftState, applied: { next: DraftState; previous: DraftState }): DraftState {
  const form: CreateForm = { ...current.form };
  for (const field of DRAFT_FIELDS) if (current.form[field] === applied.next.form[field]) (form as unknown as Record<string, unknown>)[field] = applied.previous.form[field];
  const sameTags = current.tags.length === applied.next.tags.length && current.tags.every((name, index) => name === applied.next.tags[index]);
  return { form, tags: sameTags ? applied.previous.tags : current.tags };
}
/** A fresh word for Surprise me: the hub picks one of its own song ideas from it. */
export function surpriseSeed(): string { return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`; }

export type StyleTipId = "language" | "tempo" | "length" | "artist" | "instruction" | "negative" | "instruments" | "voice";
const LANGUAGE_WORD = /\b(english|spanish|french|german|italian|portuguese|dutch|swedish|danish|norwegian|finnish|polish|czech|greek|turkish|russian|ukrainian|hebrew|arabic|persian|hindi|bengali|tamil|thai|vietnamese|indonesian|malay|tagalog|japanese|korean|chinese|mandarin|cantonese|catalan|latin|irish|welsh|swahili)\b/i;
const TEMPO_WORD = /\b\d{2,3}\s*bpm\b/i;
const ARTIST_WORD = /\b(?:in the style of|sounds? like|similar to|inspired by|reminiscent of|feat\.?|ft\.?)\s+\S|\b(?:like|by)\s+[A-Z][\p{L}']+/u;
const INSTRUCTION_WORD = /(?:^|[,.;]\s*)(?:please|make|write|create|generate|compose|give me|i want|i need|can you|could you|would you)\b/i;
const NEGATIVE_WORD = /\b(?:no|not|without|never|don'?t|avoid|except)\s+\p{L}+/iu;
const INSTRUMENT_WORD = /\b(?:guitar|piano|keys|keyboard|synth|synthesizer|organ|bass|drums?|percussion|strings?|violin|cello|viola|harp|flute|clarinet|saxophone|sax|trumpet|trombone|horns?|brass|banjo|mandolin|ukulele|accordion|harmonica|fiddle|marimba|xylophone|bells|pads?|beat|808|orchestra|band)\b/i;
const VOICE_WORD = /\b(?:vocals?|voice|vocalist|singer|sung|sing|female|male|choir|choral|duet|harmonies|harmony|rap|rapper|spoken|a cappella|acapella|instrumental)\b/i;
/** Advice on the style chips, in Home's own words. Never an error and never read by `createBlocker`. No chips means no advice. A tempo on the slider counts. */
export function lintStyle(tags: string[], language: string, bpm: number): Array<{ id: StyleTipId; text: string }> {
  const text = tags.map((name) => name.trim()).filter(Boolean).join(", ");
  if (!text) return [];
  const tips: Array<{ id: StyleTipId; text: string }> = [];
  const known = LANGUAGES.find((one) => one.id && one.id === language);
  const example = known ? known.label() : i18n._({ id: "Spanish", message: "Spanish" });
  if (!LANGUAGE_WORD.test(text) && !(known && text.toLowerCase().includes(known.label().toLowerCase()))) tips.push({ id: "language", text: i18n._({ id: "Start with the language, such as {language}.", message: "Start with the language, such as {language}.", values: { language: example } }) });
  if (bpm <= 0 && !TEMPO_WORD.test(text)) tips.push({ id: "tempo", text: i18n._({ id: "Add a tempo, such as 90 BPM.", message: "Add a tempo, such as 90 BPM." }) });
  const count = text.split(/[,\n]/).map((piece) => piece.trim()).filter(Boolean).length;
  if (count < 3) tips.push({ id: "length", text: i18n._({ id: "Add a few more descriptors, such as the mood or the genre.", message: "Add a few more descriptors, such as the mood or the genre." }) });
  else if (count > 12) tips.push({ id: "length", text: i18n._({ id: "Trim the list to about 8 descriptors.", message: "Trim the list to about 8 descriptors." }) });
  if (ARTIST_WORD.test(text)) tips.push({ id: "artist", text: i18n._({ id: "Describe the sound instead of naming an artist.", message: "Describe the sound instead of naming an artist." }) });
  if (INSTRUCTION_WORD.test(text)) tips.push({ id: "instruction", text: i18n._({ id: "Write a list of sound words, not a request.", message: "Write a list of sound words, not a request." }) });
  if (NEGATIVE_WORD.test(text)) tips.push({ id: "negative", text: i18n._({ id: "Say what you want to hear, not what to leave out.", message: "Say what you want to hear, not what to leave out." }) });
  if (!INSTRUMENT_WORD.test(text)) tips.push({ id: "instruments", text: i18n._({ id: "Name one or two instruments, such as piano or acoustic guitar.", message: "Name one or two instruments, such as piano or acoustic guitar." }) });
  if (!VOICE_WORD.test(text)) tips.push({ id: "voice", text: i18n._({ id: "Say who sings, such as female vocal or male vocal.", message: "Say who sings, such as female vocal or male vocal." }) });
  return tips;
}

/** "Fits in 2:40." and, when the words are longer than the song can be, how many lines will be cut. */
export function formatFit(plan: Pick<SongPlan, "seconds" | "cut_lines" | "cut">): string {
  const whole = Math.max(0, Math.round(plan.seconds));
  const time = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
  const fit = i18n._({ id: "Fits in {time}.", message: "Fits in {time}.", values: { time } });
  if (!plan.cut || plan.cut_lines <= 0) return fit;
  return `${fit} ${i18n._({ id: "{count, plural, one {# line will be cut.} other {# lines will be cut.}}", message: "{count, plural, one {# line will be cut.} other {# lines will be cut.}}", values: { count: plan.cut_lines } })}`;
}
