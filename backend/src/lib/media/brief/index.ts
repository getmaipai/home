import type { PersonRow } from "@/types";
import type { CastEntry } from "@/lib/cast";
import { routeAudience } from "@/lib/pictures/audience";
import { promptCheck } from "@/lib/pictures/promptDoor";
import { promptRefusalLineFor } from "@/lib/pictures/ageCheck";
import { laneOf } from "@/lib/pictures/lane";
import { autoDetails } from "@/lib/media/detailAuto";
import { fillBrief, type FillDeps } from "./fill";
import { countWords, emptyBrief, parseMediaBrief, MediaBrief, type BriefSurface, type MediaBrief as MediaBriefType } from "./schema";
import { parseWords } from "./parse";
import { scoreThinness } from "./thinness";
import { applyDefaults } from "./defaults";
import { attributeDialogue } from "./defaults";
import { verifyBrief } from "./verify";
import { askFor } from "./ask";
import { resolveChips } from "./chips";
import { applyAudioDefaults } from "./audio";
import { buildEditBrief } from "./edit";
import { effectivePrefs, personPrefsStore, toDefaultPrefs } from "./prefs";

export interface BriefForInput { surface: BriefSurface | "film"; words: string; chosen: CastEntry[]; chips?: Record<string, string | number>; seconds?: number; previous?: string; another?: boolean; useMyWordsExactly?: boolean; answer?: string; media?: "picture" | "video" }
export interface BriefForDeps { run?: FillDeps["run"] }
export type BriefForResult = { ok: true; brief: MediaBriefType; note: string | null; passthrough: boolean } | { ok: false; status: 422; code: string; line: string };
export { __setFillRunnerForTests } from "./fill";

/** True for short prompts or prompts missing an explicit camera, lighting, or style cue. */
export function thinPrompt(words: string): boolean {
  const { wordCount, missing } = scoreThinness({ words });
  return countWords(words) < 12 || ["camera", "light", "style"].some((aspect) => missing.includes(aspect as typeof missing[number]));
}

/** Enrich a checked make prompt without letting a failed or slow writer fail the make. */
export async function briefForMake(input: { actor: PersonRow; surface: "video" | "image"; words: string; seconds?: number; chips?: Record<string, string | number>; chosen?: CastEntry[] }): Promise<MediaBriefType | null> {
  if (!thinPrompt(input.words.trim())) return null;
  try {
    const result = await Promise.race([
      briefFor(input.actor, { surface: input.surface, words: input.words, seconds: input.seconds, chips: input.chips, chosen: input.chosen ?? [] }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_500)),
    ]);
    if (result && result.ok && !result.brief.question) {
      return result.brief;
    }
    return null;
  } catch {
    return null;
  }
}

export async function briefFor(actor: PersonRow, input: BriefForInput, deps: BriefForDeps = {}): Promise<BriefForResult> {
  const audience = routeAudience(actor), gateSurface = input.surface === "image" || (input.surface === "edit" && input.media !== "video") ? "picture" : "clip";
  const door = (text: string) => promptCheck(audience, gateSurface, text).refusal;
  const refusal = input.words.trim() ? door(input.words) : null;
  if (refusal) return { ok: false, status: 422, code: refusal, line: promptRefusalLineFor(refusal, gateSurface === "picture" ? "picture" : "video", actor, audience.band, input.words, "That can't be made here. Change the words and try again.") };
  const cast = input.chosen.filter((entry) => entry.subject_kind !== "place").map((entry) => ({ id: entry.id, name: entry.name }));
  if (input.surface === "edit") {
    const edit = buildEditBrief({ words: input.words, media: input.media ?? "picture", chosen: cast, answer: input.answer, lane: laneOf({ actor, band: audience.band }) === "adult" ? "general" : laneOf({ actor, band: audience.band }) });
    return { ok: true, brief: edit.brief, note: edit.reading, passthrough: true };
  }
  const effectiveSurface = input.surface === "film" ? "film_shot" : input.surface;
  const parsed = parseWords({ words: input.words, surface: effectiveSurface, cast });
  const lane = laneOf({ actor, band: audience.band });
  const prefs = effectivePrefs(personPrefsStore.read(actor), lane);
  const brief = emptyBrief({ surface: effectiveSurface, words: input.words, lane: lane === "adult" ? "general" : lane, language: parsed.verbatim.language });
  brief.verbatim = parsed.verbatim;
  brief.sound.speech = parsed.speech;
  brief.format.aspect = parsed.aspect;
  brief.format.seconds = input.seconds === undefined ? parsed.seconds : Math.min(120, input.seconds);
  brief.constraints.avoid = parsed.verbatim.exclusions;
  brief.mode.useMyWordsExactly = input.useMyWordsExactly ?? prefs.useMyWordsExactly;
  brief.mode.richness = prefs.richness;
  brief.subject.people = input.chosen.filter((entry) => entry.subject_kind !== "place").map((entry) => ({ name: entry.name, cast_id: entry.id, look: entry.locked_description || entry.look.description, age_band: entry.minor ? "child" : entry.kind === "member" ? "adult" : "unknown" }));
  const place = input.chosen.find((entry) => entry.subject_kind === "place");
  if (place) brief.setting.place = { value: `${place.name}: ${place.locked_description || place.look.description}`, source: "typed", locked: true };
  if (["song", "sound", "voiceover"].includes(effectiveSurface)) {
    const audio = applyAudioDefaults(brief, { seconds: brief.format.seconds, parse: parsed, lane: brief.constraints.lane });
    if (effectiveSurface === "song") {
      const pendingQuestion = askFor(parsed, "song", brief.format.seconds ?? undefined, input.chosen.length);
      audio.question = pendingQuestion ? { ...pendingQuestion, answer: input.answer ?? null } : null;
    }
    return { ok: true, brief: MediaBrief.parse(audio), note: null, passthrough: false };
  }
  const passthrough = false;
  const chips = resolveChips(input.chips ?? {});
  const thin = scoreThinness({ words: input.words, chips: chips.words, hasCast: brief.subject.people.length > 0 });
  brief.mode.richness = prefs.richness;
  if (input.useMyWordsExactly && !input.chips && input.chosen.length === 0) {
    return { ok: true, brief: MediaBrief.parse({ ...brief, readable: { ...brief.readable, text: input.words } }), note: null, passthrough: true };
  }
  if (thin.level === "rich" && prefs.richness !== "rich") {
    return { ok: true, brief: MediaBrief.parse({ ...brief, readable: { ...brief.readable, text: input.words } }), note: null, passthrough: true };
  }
  if (!input.words.trim()) return { ok: true, brief, note: null, passthrough: true };
  const details = autoDetails({ actor, words: input.words, chosen: chips.fragmentIds }).map(({ group, label, prompt }) => ({ group, label, prompt }));
  const withDefaults = applyDefaults(brief, { thin, chips: chips.words, cast: brief.subject.people.map((person) => ({ id: person.cast_id ?? "", name: person.name, look: person.look ?? "", age_band: person.age_band })), details, prefs: toDefaultPrefs(prefs) });
  const attributed = attributeDialogue(withDefaults);
  const pendingQuestion = askFor(parsed, effectiveSurface, brief.format.seconds ?? undefined, input.chosen.length);
  const question = input.answer && pendingQuestion ? { ...pendingQuestion, asked: false as const, answer: input.answer } : input.answer ? null : pendingQuestion;
  if (question) attributed.question = question;
  const ctx = { verbatim: attributed.verbatim, castLooks: Object.fromEntries(attributed.subject.people.filter((person) => person.look).map((person) => [person.name, person.look!])), missing: thin.missing, level: thin.level === "rich" && prefs.richness === "rich" ? "middle" as const : thin.level, seconds: attributed.format.seconds, speechAsked: parsed.speech !== "none", musicAsked: /\b(?:music|song|track)\b/i.test(input.words), door };
  if (pendingQuestion && !input.answer) return { ok: true, brief: attributed, note: null, passthrough: false };
  if (attributed.surface === "song" || attributed.surface === "edit" || attributed.surface === "voiceover") return { ok: true, brief: attributed, note: null, passthrough: true };
  if (prefs.richness === "light" && thin.level === "middle") return { ok: true, brief: attributed, note: null, passthrough: false };
  const filled = await fillBrief({ brief: attributed, ctx, deadlineMs: 8000, another: input.another }, { run: deps.run });
  const checked = parseMediaBrief(filled.brief);
  const finalBrief = checked.ok ? checked.brief : attributed;
  return { ok: true, brief: finalBrief, note: filled.note, passthrough: filled.used === "none" && !thin.missing.length };
}

export function argsWithBrief(args: Record<string, unknown>): { args: Record<string, unknown>; used: boolean; brief: MediaBriefType | null } {
  const clean = { ...args }; const raw = clean.brief; const verbatim = clean.verbatim === true; delete clean.brief; delete clean.verbatim;
  if (verbatim || !raw || typeof raw !== "object") return { args: clean, used: false, brief: null };
  try {
    const parsed = parseMediaBrief(raw);
    if (!parsed.ok || !parsed.brief.readable.text.trim()) return { args: clean, used: false, brief: null };
    const brief = parsed.brief;
    const hasField = (value: unknown): boolean => Array.isArray(value) ? value.some(hasField) : Boolean(value && typeof value === "object" && ("value" in value || Object.values(value as Record<string, unknown>).some(hasField)));
    const missing = (["subject", "action", "setting", "light", "camera", "mood", "sound", "style"] as const).filter((aspect) => !hasField(({ subject: { people: brief.subject.people, things: brief.subject.things }, action: brief.action, setting: brief.setting, light: brief.light, camera: brief.camera, mood: brief.mood, sound: brief.sound, style: brief.look.style })[aspect]));
    const ctx = { verbatim: brief.verbatim, castLooks: Object.fromEntries(brief.subject.people.filter((p) => p.look).map((p) => [p.name, p.look!])), missing, level: "middle" as const, seconds: brief.format.seconds, speechAsked: brief.sound.speech !== "none", musicAsked: brief.sound.music !== "none", door: () => null };
    if (!verifyBrief(brief, ctx).ok) return { args: clean, used: false, brief: null };
    return { args: { ...clean, prompt: typeof clean.prompt === "string" ? clean.prompt : brief.verbatim.words, original_prompt: brief.verbatim.words, parsed_brief: brief }, used: true, brief };
  } catch { return { args: clean, used: false, brief: null }; }
}
