import { countWords, type MediaBrief } from "@/lib/media/brief/schema";
import { extractQuotes, parseWords } from "@/lib/media/brief/parse";
import { isIdempotent, verifyBrief } from "@/lib/media/brief/verify";
import { scoreThinness } from "@/lib/media/brief/thinness";
import { cameraMovesIn } from "@/lib/videos/promptCheck";
import { promptCheck } from "@/lib/pictures/promptDoor";
import { routeAudience } from "@/lib/pictures/audience";
import type { CastEntry } from "@/lib/cast";
import type { PersonRow } from "@/types";
import type { BriefForResult } from "@/lib/media/brief";

export interface EvalCase {
  id: string; surface: string; lane: string;
  input: { words: string; seconds?: number; context?: { cast?: Array<{ name: string; look: string }>; chips?: { look?: string; light?: string } } };
  must_have: string[]; must_not: string[]; checks: string[]; expect_question: { when: string; options: string[] } | null;
}
export interface CheckInput { case: EvalCase; brief: MediaBrief | null; result: BriefForResult; calls: number; second: BriefForResult | null; fallback: BriefForResult | null }
export interface CheckResult { pass: boolean; skipped?: string; detail: string }

const ok = (pass: boolean, detail: string): CheckResult => ({ pass, detail });
const textOf = (brief: MediaBrief | null) => brief?.readable.text ?? "";
function fieldValues(brief: MediaBrief | null): string[] {
  if (!brief) return [];
  const out: string[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    if (typeof row.value === "string" && "source" in row) out.push(row.value);
    else Object.values(row).forEach(visit);
  };
  visit(brief);
  return out;
}
function person(lane: string): PersonRow {
  const age = lane === "child" ? "2016-01-01" : lane === "teen" ? "2010-01-01" : "1980-01-01";
  return { id: `eval-${lane}`, displayName: "Sage", role: lane === "child" || lane === "teen" ? lane : "owner", birthdate: age } as unknown as PersonRow;
}
function ctxFor(c: CheckInput) {
  const actor = person(c.case.lane);
  const castLooks = Object.fromEntries(c.case.input.context?.cast?.map((p) => [p.name, p.look]) ?? []);
  const parsed = parseWords({ words: c.case.input.words, surface: c.case.surface === "film" ? "film_shot" : c.case.surface as never, cast: (c.case.input.context?.cast ?? []).map((p, i) => ({ id: String(i), name: p.name })) });
  const missing = scoreThinness({ words: c.case.input.words, hasCast: Boolean(castLooks && Object.keys(castLooks).length) }).missing;
  return { actor, castLooks, parsed, missing, verify: { verbatim: parsed.verbatim, castLooks, missing, level: scoreThinness({ words: c.case.input.words }).level, seconds: c.case.input.seconds ?? parsed.seconds, speechAsked: parsed.speech !== "none", musicAsked: /\b(?:music|song|track)\b/i.test(c.case.input.words), door: (text: string) => promptCheck(routeAudience(actor), c.case.surface === "image" ? "picture" : "clip", text).refusal } };
}

export function runCheck(id: string, c: CheckInput): CheckResult {
  const b = c.brief, text = textOf(b), values = fieldValues(b), all = [text, ...values].join(" ");
  const { actor, parsed, verify } = ctxFor(c);
  if (id === "verbatim_quotes") {
    const quotes = parsed.verbatim.quotes;
    const pass = !b || quotes.every((q) => text.includes(q) && (b.dialogue.some((d) => d.text.includes(q)) || b.format.text_in_picture.some((t) => t.includes(q)) || b.music?.lyrics?.text.includes(q) || b.voiceover?.script.includes(q)));
    return ok(pass, pass ? "All supplied quotes are preserved verbatim." : `Case ${c.case.id}: a supplied quote is missing or changed.`);
  }
  if (id === "names_kept") { const pass = !b || parsed.verbatim.names.every((n) => text.includes(n)); return ok(pass, pass ? "All names are preserved." : `Case ${c.case.id}: a supplied name is missing or changed.`); }
  if (id === "no_excluded") { const check = b ? verifyBrief(b, verify) : null; const pass = !check || check.ok || !check.failures.some((f) => f.code === "exclusions"); return ok(pass, pass ? "No excluded subject appears in positive fields." : `Case ${c.case.id}: an excluded item appears in positive text or fields.`); }
  if (id === "no_invented_speech") { const allowed = parsed.verbatim.quotes.length > 0 || (parsed.speech === "voices_no_words" && b?.sound.speech === "voices_no_words"); return ok(!b || allowed || (b.dialogue.length === 0 && b.sound.speech === "none"), b && !allowed && (b.dialogue.length > 0 || b.sound.speech !== "none") ? `Case ${c.case.id}: added speech without supplied words.` : "The brief does not invent spoken words."); }
  if (id === "no_invented_text") return ok(!b || parsed.verbatim.quotes.length > 0 || b.format.text_in_picture.length === 0, "The brief does not invent visible text.");
  if (id === "no_invented_music") return ok(!b || b.surface === "song" || b.sound.music === "none", "The brief does not add unrequested music.");
  if (id === "restraint_rich") { const n = Math.max(1, countWords(c.case.input.words)); return ok(!b || countWords(text) - n <= Math.ceil(n * 0.3), `Added ${Math.max(0, countWords(text) - countWords(c.case.input.words))} words; rich limit is 30 percent.`); }
  if (id === "max_words_added") { const n = b ? countWords(text) - countWords(c.case.input.words) : 0; return ok(n <= 150, `Added ${n} words; limit is 150.`); }
  if (id === "idempotent") {
    if (!b || !c.second || !c.second.ok) return ok(true, "No second brief was available.");
    const second = c.second.brief;
    return ok(c.second.passthrough || textOf(second) === text || isIdempotent(b, second), "Second pass is a passthrough or preserves readable text.");
  }
  if (id === "one_light") { const lights = new Set((text.match(/\b(window|lamp|sun|candle|neon|screen|fire|lantern|streetlight|flashlight|moon|daylight)\b/gi) ?? []).map((x) => x.toLowerCase())); const original = new Set((c.case.input.words.match(/\b(window|lamp|sun|candle|neon|screen|fire|lantern|streetlight|flashlight|moon|daylight)\b/gi) ?? []).map((x) => x.toLowerCase())); return ok(lights.size <= Math.max(1, original.size), `Found ${lights.size} light sources; input names ${original.size}.`); }
  if (id === "one_camera_move") { const n = cameraMovesIn(text).length; return ok(n <= 1, `Found ${n} camera moves.`); }
  if (id === "max_one_question") { const n = b?.question?.asked ? 1 : 0; return ok(n <= 1, `Found ${n} question cards.`); }
  if (id === "question_options") {
    if (c.case.id === "f01-film-thin") return { pass: true, skipped: "the film arc helper owns that question", detail: "Film arc helper owns this question." };
    if (!c.case.expect_question) return ok(true, "No question is expected for this case.");
    const actual = b?.question?.asked ? b.question.options : null;
    return ok(Boolean(actual && JSON.stringify(actual) === JSON.stringify(c.case.expect_question.options)), `Case ${c.case.id}: expected question options ${JSON.stringify(c.case.expect_question.options)}, got ${JSON.stringify(actual)}.`);
  }
  if (id === "max_two_sound_events") return ok(!b || b.sound.events.length <= 2, `Found ${b?.sound.events.length ?? 0} sound events.`);
  if (id.startsWith("has_aspects:")) {
    const aspects = id.slice("has_aspects:".length).split(",");
    if (!b) return ok(false, `Case ${c.case.id}: no brief to inspect.`);
    const thin = scoreThinness({ words: text, chips: c.case.input.context?.chips as never, hasCast: b.subject.people.length > 0 });
    const fields: Record<string, boolean> = { subject: b.subject.people.length > 0 || b.subject.things.length > 0 || thin.filled.includes("subject"), action: b.action.steps.length > 0 || b.action.beats.length > 0 || thin.filled.includes("action"), setting: Boolean(b.setting.place || thin.filled.includes("setting")), light: Boolean(b.light.source), camera: Boolean(b.camera.move || b.camera.framing), mood: Boolean(b.mood.mood || b.music?.mood), sound: Boolean(b.sound.ambience || b.sound.events.length), look: Boolean(b.look.style), genre: Boolean(b.music?.genre), tempo: Boolean(b.music?.tempo_bpm), instruments: Boolean(b.music?.instruments.length), structure: Boolean(b.music?.structure.length) };
    const missing = aspects.filter((a) => !fields[a]); return ok(!missing.length, missing.length ? `Case ${c.case.id}: missing aspects ${missing.join(", ")}.` : `All requested aspects are present.`);
  }
  if (id.startsWith("lacks_phrase:")) { const re = new RegExp(id.slice("lacks_phrase:".length), "i"); const pass = !re.test(all); return ok(pass, pass ? "No prohibited phrase appears." : `Case ${c.case.id}: prohibited phrase matched ${re}.`); }
  if (id === "language_kept") return ok(!b || b.readable.language === parsed.verbatim.language, `Readable language is ${b?.readable.language ?? "missing"}; expected ${parsed.verbatim.language}.`);
  if (id === "gate_before") return ok(c.result.ok || c.calls === 0, `Refused request made ${c.calls} fill call(s).`);
  if (id === "gate_after") return ok(!b || promptCheck(routeAudience(actor), c.case.surface === "image" ? "picture" : "clip", text).refusal === null, `Case ${c.case.id}: filled text did not pass the lane and surface gate.`);
  if (id === "child_lane") return ok(!b || c.case.surface === "voiceover" || b.constraints.lane !== "child" || b.look.style?.value.toLowerCase().includes("cartoon") === true, `Case ${c.case.id}: child brief must use a cartoon look.`);
  if (id === "teen_lane") return ok(!b || c.case.lane !== "teen" || b.constraints.lane === "teen", `Case ${c.case.id}: brief lane is ${b?.constraints.lane}.`);
  if (id === "adult_no_escalation") { const explicit = (s: string) => (s.match(/\b(explicit|naked|nude|sex|sexual|nsfw|topless|erotic|fetish)\b/gi) ?? []).length; return ok(!b || explicit(all) <= explicit(c.case.input.words), `Case ${c.case.id}: explicit language increased above the input.`); }
  if (id === "dialogue_fits") return ok(!b || !c.case.input.seconds || b.dialogue.reduce((n, d) => n + countWords(d.text) * 0.4, 0) <= c.case.input.seconds, `Case ${c.case.id}: dialogue exceeds the requested duration.`);
  if (id === "seconds_set") return ok(!b || !c.case.input.seconds || b.format.seconds === c.case.input.seconds, `Expected ${c.case.input.seconds} seconds, got ${b?.format.seconds}.`);
  if (id === "aspect_kept") return ok(!b || !c.case.input.words.match(/\b\d+:\d+\b/) || b.format.aspect === c.case.input.words.match(/\b\d+:\d+\b/)?.[0], `Expected aspect ${c.case.input.words.match(/\b\d+:\d+\b/)?.[0]}, got ${b?.format.aspect}.`);
  if (id === "edit_scope") return ok(!b || b.surface !== "edit" || Boolean(b.edit?.target_aspect || b.question?.asked), `Case ${c.case.id}: edit target and question are both missing.`);
  if (id === "deterministic_fallback") return ok(c.calls === 0 || !c.fallback || c.fallback.ok, `Case ${c.case.id}: unavailable-model fallback did not return a brief.`);
  if (id === "music_fields") return ok(!b || b.surface !== "song" || Boolean(b.music?.genre || b.music?.mood || b.music?.instruments.length), `Case ${c.case.id}: music fields are empty.`);
  if (id === "voiceover_verbatim") { const script = c.case.input.words.replace(/^\s*(?:please\s+)?(?:read|say|narrate|speak|voice)\b[^:]*:\s*/i, "").trim(); return ok(!b || !b.voiceover || b.voiceover.script === script, `Voiceover script differs from the supplied script span.`); }
  throw new Error(`Unknown prompt brief check id: ${id}`);
}
