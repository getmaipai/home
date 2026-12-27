// IMGGEN-HOME-01: the `generate_image` tool inside a chat turn. The model decides when a person asked for a
// picture (rule 1); this file never reads wording to decide that. It runs only after the turn's gates passed
// (policy.ts, checked again at the policy node and here: age and surface gates outrank every rule, rule 0),
// starts a Stack job, and returns at once with a short line for the model to relay. The picture itself arrives
// on the card (frontend PictureToolRender) when the job finishes, so a slow render never holds the answer.
import { BACKGROUND_REMOVAL_OP } from "@/lib/mediaOps/ids";
import { requestProof, unlockedFor, unlabeledSourceMark } from "@/lib/adultLock";
import type { PersonRow } from "@/types";
import type { TurnState, ToolExecutionOutcome } from "@/lib/turnMachine/contract";
import { outcomeOf } from "@/lib/turnContext";
import { turnAgeBand } from "@/lib/turnMachine/speaker";
import { adaptersFor, matchAdapter } from "./adapters";
import { getLoraRecord } from "@/lib/loras/stackLibrary";
import { isAdultPictureStyle } from "@/lib/pictures/lock";
import { buildPromptPlan } from "@/lib/loras/promptPlan";
import { startPictureJob, plainFailure } from "./jobs";
import { promptRefusalLineFor } from "./ageCheck";
import { adapterAudiencesFor, adultStylesAllowed, householdPictureQuality, PICTURE_STARTED_CONFIRM_NOTE, pictureDenial, PICTURE_DENIAL_LINE, PROMPT_REFUSAL_LINE, type PictureAudience, type PictureDenial, type PromptRefusal } from "./policy";
import { promptCheck } from "./promptDoor";
import { rewriteForChild } from "./childRewrite";
import { MAX_REFERENCE_PICTURES, pictureEngineReferences, pictureEngineStatus, pictureEngineStatusPatient, pictureReferenceLimit } from "./ready";
import { allowedQuality, jobTier, tierArgument } from "@/lib/tiers";
import { chooseQuality, isPictureQuality, QUALITY_NOTE_LINE, REMOVED_MODEL_LINE, type QualityChoice } from "./quality";
import { listOfAudience, makePicture, pictureJobFor, StackPicturesError } from "./stack";
import { needsNoTextLine, wordsCanStart } from "./catalog";
import { resolveTemplate } from "@/lib/media/templates";
import { composePicturePrompt, PICTURE_PICK_KEYS, resolvePicks, type PictureFragmentPicks } from "@/lib/media/pictureFragments";
import { runMediaOp } from "@/lib/mediaOps/registry";
import { subjectsForNames } from "@/lib/mediaSubjects";

import { GENERATE_IMAGE_TOOL_ID, runEditPicture, latestPictureId } from "./editTool";
import { CHILD_LIMIT_LINE, CHILD_NEGATIVE_PROMPT, CHILD_NO_PHOTOS_LINE, forceCartoon, kidsDailyPictures, laneOf, picturesMadeToday, releaseKid, reserveKid } from "./lane";
import { lockedPictureStyleOutcome } from "./lock";
import { ImageEditError, isGeneratedPicture, LIBRARY_SOURCE, loadSource } from "@/lib/imageEdit";
import { prepareEditSource } from "./editSources";
import { carouselSize, planCarousel } from "./carouselPlan";
import { argsWithBrief, briefForMake, thinPrompt } from "@/lib/media/brief";
import { __setFillRunnerForTests } from "@/lib/media/brief/fill";
import { picturePromptOf } from "@/lib/media/brief/render";

const KID_MAX_COUNT = 2;
let templateMediaOpRunner = runMediaOp;
export { __setFillRunnerForTests as __setPictureBriefRunnerForTests };
export function __setTemplateMediaOpRunnerForTests(runner: typeof runMediaOp | null): void { templateMediaOpRunner = runner ?? runMediaOp; }
let loraRecordReader = getLoraRecord;
export function __setPictureToolLoraReaderForTests(reader: typeof getLoraRecord | null): void { loraRecordReader = reader ?? getLoraRecord; }
export { GENERATE_IMAGE_TOOL_ID };

export const PICTURE_SIZES: Record<string, string> = {
  square: "1024x1024",
  portrait: "896x1152",
  landscape: "1152x896",
  wide: "1344x768",
  tall: "768x1344",
  "3:2": "1152x768",
  "4:5": "896x1120",
  "21:9": "1344x576",
};

/** The audience a turn presents to the picture policy. */
export function audienceOf(state: Pick<TurnState, "actor" | "surface" | "speakerEvidence" | "deviceId" | "planBasis" | "plan">, spoken: boolean): PictureAudience {
  const surfaceClass = state.planBasis?.surfaceClass ?? "spoken";
  return {
    actor: state.actor,
    band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId),
    surface: state.surface,
    surfaceClass,
    spoken: spoken || surfaceClass !== "written",
  };
}

export type PictureCallRefusal = { kind: "denied"; why: PictureDenial; line: string } | { kind: "prompt"; why: PromptRefusal; line: string; /** A child's request held only for being scary or a pretend fight (CONTENT-POLICY-03): the tool rewrites it once before it gives the line. */ rewritable?: true } | { kind: "plan"; why: "style_plan"; line: string };

/** The refusal for this call, or null: the surface and age gate first, then the minor line on the prompt. */
export function refusalFor(audience: PictureAudience, args: Record<string, unknown>): PictureCallRefusal | null {
  const denial = pictureDenial(audience);
  if (denial) return { kind: "denied", why: denial, line: PICTURE_DENIAL_LINE[denial] };
  const prompt = typeof args.prompt === "string" ? args.prompt : "";
  const style = typeof args.style === "string" ? args.style : "";
  // CONTENT-POLICY-03: the request goes through the filter door; its verdict is today's typed refusal.
  const checked = promptCheck(audience, "picture", `${prompt} ${style}`);
  const refused = checked.refusal;
  if (refused) return { kind: "prompt", why: refused, line: promptRefusalLineFor(refused, "picture", audience.actor, audience.band, `${prompt} ${style}`, PROMPT_REFUSAL_LINE[refused]), ...(checked.softHold ? { rewritable: true as const } : {}) };
  return null;
}

function clampCount(value: unknown, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 1;
  return Math.max(1, Math.min(max, n));
}

export interface RunGenerateImageInput {
  state: Pick<TurnState, "actor" | "persona" | "surface" | "speakerEvidence" | "deviceId" | "planBasis" | "plan" | "conversationId" | "turnId" | "temporary" | "ephemeral">;
  args: Record<string, unknown>;
  callId: string;
  spoken: boolean;
  signal?: AbortSignal;
  /** CREATOR-16: set by the set runner on one scene of a set. `seed` is shared by every scene; `detached` keeps a later scene off the chat turn (its job is its own Library file, like an extra take). */
  scene?: { seed: number; detached: boolean };
  /** CREATOR-17 Next shot: the picture this new one follows. Its creation record becomes the new picture's parent (the same field Another take uses). */
  parentFileId?: string;
  styleStrength?: "less" | "normal" | "more";
}

function failed(callId: string, args: Record<string, unknown>, code: string, kind: "unavailable" | "errored" | "bad_arguments", detail?: string): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "failed", via: "tool_call", args, errorCode: code, failureKind: kind, durationMs: 0, ...(detail ? { detail } : {}) });
}

/** The line the model relays after a refusal (a policy refusal is not a failed tool: it keeps its own fixed reply). */
function refused(callId: string, args: Record<string, unknown>, refusal: PictureCallRefusal): ToolExecutionOutcome {
  return outcomeOf({
    callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0,
    result: { reply: { text: `No picture was made. Say this to the person in your own words and keep its meaning: ${refusal.line}` }, data: { refused: refusal.why }, actions: [] },
  });
}

const SET_PLAIN_REFUSAL = (callId: string, args: Record<string, unknown>, why: string, line: string): ToolExecutionOutcome => outcomeOf({
  callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0,
  result: { reply: { text: `No picture was made. Say this to the person in your own words and keep its meaning: ${line}` }, data: { refused: why }, actions: [] },
});

/** CREATOR-16: `set` (2 to 8) plans the theme into scenes that share one look, then makes each through the ordinary path below, so every picture meets the same
 *  gates. The same references and cast, one seed, one quality and style go to every scene; `words` only when given. A refusal on any scene stops the set. */
async function runPictureSet(input: RunGenerateImageInput, size: number): Promise<ToolExecutionOutcome> {
  const { state, callId } = input;
  const { set: _set, count: _count, ...rest } = input.args;
  const audience = audienceOf(state, input.spoken);
  const theme = typeof rest.prompt === "string" ? rest.prompt.trim() : "";
  if (theme.length < 3) return failed(callId, input.args, "bad_arguments", "bad_arguments");
  const refusal = refusalFor(audience, rest);
  if (refusal) return refused(callId, input.args, refusal);
  const count = laneOf(audience) === "child" ? Math.min(size, KID_MAX_COUNT) : size;
  const planned = await planCarousel({ theme, size: Math.max(2, count) });
  if (!planned.ok) return SET_PLAIN_REFUSAL(callId, input.args, "planner", planned.line);
  const scenes = planned.plan.prompts.slice(0, count);
  // Every scene is checked before the first one starts, so a refusal never leaves half a set behind.
  for (const scene of scenes) {
    const stop = refusalFor(audience, { ...rest, prompt: scene });
    if (stop) return refused(callId, input.args, stop);
  }
  const seed = Math.floor(Math.random() * 2_000_000_000);
  const ids: string[] = [];
  for (const [index, scene] of scenes.entries()) {
    const outcome = await runGenerateImage({ ...input, args: { ...rest, prompt: scene, count: 1 }, callId: `${callId}-${index + 1}`, scene: { seed, detached: index > 0 } });
    const data = outcome.result?.data as { pictureJobId?: string; pictureJobIds?: string[] } | undefined;
    const started = data?.pictureJobIds ?? (data?.pictureJobId ? [data.pictureJobId] : []);
    if (outcome.status !== "succeeded" || started.length === 0) {
      return outcome;
    }
    ids.push(...started);
  }
  return outcomeOf({
    callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args: input.args, durationMs: 0,
    result: {
      reply: { text: `Making a set of ${scenes.length} pictures. They appear below your reply when they are ready. You have not seen them: do not describe how they look. Tell the person in one short sentence that the set is on its way.` },
      data: { pictureJobId: ids[0]!, pictureJobIds: ids, set: scenes.length },
      actions: [],
    },
  });
}

export async function runGenerateImage(input: RunGenerateImageInput): Promise<ToolExecutionOutcome> {
  const { state, callId } = input;
  let normalizedBrief = argsWithBrief(input.args);
  let args = normalizedBrief.args;
  const setSize = input.scene ? null : carouselSize(args.set);
  if (setSize !== null && !(typeof args.change === "string" && args.change.trim() !== "")) return runPictureSet(input, setSize);
  const createPage = !state.conversationId && state.temporary !== true && state.ephemeral !== true;
  const audience = audienceOf(state, input.spoken);
  const normalized = { ...args };
  // USE-AS-REFERENCE: references kept per call = the engine's own count (1 to 6); read only when the call carries references.
  const refLimit = Array.isArray(args.references) ? pictureReferenceLimit(await pictureEngineStatusPatient()) : 1;
  let template: ReturnType<typeof resolveTemplate> = null;
  let promptOverride: string | null = null;
  if (typeof args.template === "string" && args.template) {
    template = resolveTemplate(state.actor as PersonRow, args.template);
    if (!template || template.kind !== "picture" || (template.audience === "adult-only" && (audience.band !== "adult" || !adultStylesAllowed()))) {
      return failed(callId, args, "bad_template", "bad_arguments");
    }
    const blanks = args.blanks && typeof args.blanks === "object" && !Array.isArray(args.blanks) ? args.blanks as Record<string, unknown> : {};
    const required = [...template.prompt.matchAll(/\{\{([a-z][a-z0-9_]*)\|[^|}]+\|[^}]*\}\}/g)].map((match) => match[1]!);
    const missing = required.find((name) => typeof blanks[name] !== "string" || !(blanks[name] as string).trim());
    if (missing) return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `Ask for ${missing.replaceAll("_", " ")} before making this picture.` }, actions: [] } });
    // CREATOR-14: a blank named cast_* is a cast slot. Its value is a cast id or name, not text: it joins the cast argument and reads "this person" in the prompt.
    const slotIds = [...new Set(required.filter((name) => name.startsWith("cast_")).map((name) => String(blanks[name]).trim()))];
    if (slotIds.length) {
      const earlier = Array.isArray(args.cast) ? args.cast : [];
      const merged = [...slotIds, ...earlier.filter((entry) => typeof entry !== "string" || !slotIds.includes(entry.trim()))].slice(0, 6);
      normalized.cast = merged;
      args = { ...args, cast: merged };
    }
    // A blank named photo_* is a picture slot: the person's own photo rides as the reference and the prompt calls it "the picture provided".
    if (required.some((name) => name.startsWith("photo_")) && !(Array.isArray(args.references) && args.references.length > 0)) return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "This template needs your own photo. Add one with the picture button, then make the picture." }, actions: [] } });
    promptOverride = template.prompt.replace(/\{\{([a-z][a-z0-9_]*)\|[^|}]+\|[^}]*\}\}/g, (_whole, name: string) => name.startsWith("cast_") ? "this person" : name.startsWith("photo_") ? "the picture provided" : String(blanks[name]).trim());
    normalized.prompt = promptOverride;
  }
  // CREATOR-13: the chosen look, light, angle and format are preset records; a name that is not one (or not this person's) is a bad argument.
  const picks: PictureFragmentPicks = {};
  const chosen = args.presets && typeof args.presets === "object" && !Array.isArray(args.presets) ? args.presets as Record<string, unknown> : {};
  for (const key of PICTURE_PICK_KEYS) if (typeof chosen[key] === "string" && chosen[key]) picks[key] = chosen[key] as string;
  let presetAspect: string | null = null;
  if (Object.keys(picks).length) {
    if (!resolvePicks(picks, state.actor as PersonRow)) return failed(callId, args, "bad_preset", "bad_arguments");
    const edit = (typeof args.change === "string" && args.change.trim() !== "") || (Array.isArray(args.references) && args.references.length > 0);
    const composed = composePicturePrompt(promptOverride ?? (typeof args.prompt === "string" ? args.prompt.trim() : ""), picks, { edit }, state.actor as PersonRow);
    promptOverride = composed.prompt;
    normalized.prompt = composed.prompt;
    presetAspect = composed.aspect;
  }
  delete normalized.presets;
  if (Array.isArray(args.references)) {
    const refs = (args.references as unknown[]).flatMap((entry) => {
      const id = typeof entry === "string" ? entry : entry && typeof entry === "object" && "id" in entry ? String((entry as { id: unknown }).id) : "";
      return id ? [id] : [];
    }).slice(0, refLimit);
    if (refs.length) normalized.reference = refs[0];
  }
  delete normalized.template;
  let refusal = refusalFor(audience, normalized);
  if (refusal?.kind === "prompt" && refusal.rewritable) {
    // CONTENT-POLICY-03: a child's request held only for being scary or a pretend fight is rewritten once, checked by the door again and made; the person is not told.
    const softened = await rewriteForChild({ text: `${typeof normalized.prompt === "string" ? normalized.prompt : ""} ${typeof normalized.style === "string" ? normalized.style : ""}`, audience, surface: "picture" });
    if (softened) {
      normalized.prompt = softened; normalized.style = ""; promptOverride = softened; args = { ...args, style: "" };
      refusal = refusalFor(audience, normalized);
    }
  }
  if (refusal) return refused(callId, args, refusal);
  let prompt = promptOverride ?? (typeof args.prompt === "string" ? args.prompt.trim() : "");
  let makeBrief = normalizedBrief.brief ?? (args.parsed_brief as typeof normalizedBrief.brief);
  if (!makeBrief && laneOf(audience) === "adult" && !promptOverride && thinPrompt(prompt) && (args.style === undefined || Object.keys(picks).length > 0) && Object.keys(picks).length === 0 && !args.references && args.template === undefined) {
    makeBrief = await briefForMake({ actor: state.actor as PersonRow, surface: "image", words: prompt });
    if (makeBrief) {
      normalizedBrief = argsWithBrief({ ...args, brief: makeBrief });
      args = normalizedBrief.args;
      prompt = makeBrief.verbatim.words.trim() || prompt;
      normalized.prompt = prompt;
    }
  }
  const chosenSubjects = Array.isArray(args.subjects) ? args.subjects.filter((name): name is string => typeof name === "string") : [];
  const namedSubjects = subjectsForNames(state.actor as PersonRow, chosenSubjects);
  // CREATOR-05: `cast` (ids from GET /api/cast) goes through resolveCast; a refused member starts nothing and says why in one plain line.
  const { castForTool, mergeSubjects, castIsAdultOnly } = await import("@/lib/cast"); // loaded here: cast.ts reaches the synth store, which must not load before the persona catalog
  const castChosen = await castForTool(state.actor as PersonRow, args, { band: audience.band, temporary: state.temporary === true || state.ephemeral === true });
  if (!castChosen.ok) return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No picture was made. Say this to the person in your own words and keep its meaning: ${castChosen.line}` }, data: { refused: "cast" }, actions: [] } });
  const resolvedSubjects = namedSubjects && mergeSubjects(namedSubjects, castChosen.subjects);
  if (!resolvedSubjects) return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "No picture was made. Say this to the person in your own words: I couldn't use that saved subject. Choose a subject from your available list." }, data: { refused: "unknown_subject" }, actions: [] } });

  // CREATOR-15: without a conversation, references are Library files. Resolve ownership and Adult lock in the Library reader,
  // then screen each source just like an edit source. Chat references keep their existing routing below.
  const libraryRefs: Array<{ id: string; bytes: Uint8Array; mediaType: string; imageSource: "generated" | "uploaded"; adultMark: { madeAudience: "adult-only" | "all-ages" | null; lock: "on" | "off" } }> = [];
  if (createPage && Array.isArray(args.references)) {
    const childLine = CHILD_NO_PHOTOS_LINE;
    for (const entry of args.references.slice(0, MAX_REFERENCE_PICTURES)) {
      const id = typeof entry === "string" ? entry : entry && typeof entry === "object" && "id" in entry ? String((entry as { id: unknown }).id) : "";
      if (!id) continue;
      let source;
      try { source = loadSource(state.actor as PersonRow, LIBRARY_SOURCE, id, true); }
      catch (error) {
        const line = error instanceof ImageEditError && error.code === "locked" ? error.message : error instanceof ImageEditError && error.code === "child_cartoons_only" ? childLine : "I can't find that picture.";
        return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No picture was made. Say this to the person in your own words and keep its meaning: ${line}` }, data: { refused: error instanceof ImageEditError && error.code === "locked" ? "locked" : "reference_gone" }, actions: [] } });
      }
      const generated = await isGeneratedPicture(state.actor as PersonRow, source);
      if (laneOf(audience) === "child" && !generated) return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No picture was made. Say this to the person in your own words and keep its meaning: ${childLine}` }, data: { refused: "child_cartoons_only" }, actions: [] } });
      const screened = await prepareEditSource({ audience, bytes: source.bytes, generated, text: typeof args.prompt === "string" ? args.prompt : "" });
      if (!screened.ok) return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No picture was made. Say this to the person in your own words and keep its meaning: ${screened.line}` }, data: { refused: screened.code }, actions: [] } });
      libraryRefs.push({ id, bytes: source.bytes, mediaType: source.mediaType, imageSource: screened.imageSource, adultMark: source.adultMark ?? unlabeledSourceMark(state.actor as PersonRow) });
    }
  }

  // IMGEDIT-01: `change` set means the person wants a picture they already have changed, not a new one.
  if (typeof normalized.change === "string" && normalized.change.trim() !== "") {
    const mapped = { ...normalized };
    if (resolvedSubjects.length) {
      mapped.prompt = [...resolvedSubjects.map(({ subject }) => subject.look), String(mapped.prompt ?? "")].filter(Boolean).join(". ");
      mapped.subjectIds = resolvedSubjects.map(({ subject }) => subject.id);
    }
    if (Array.isArray(normalized.references)) {
      const refs = (normalized.references as unknown[]).flatMap((entry) => {
        const id = typeof entry === "string" ? entry : entry && typeof entry === "object" && "id" in entry ? String((entry as { id: unknown }).id) : "";
        return id ? [id] : [];
      }).slice(0, refLimit);
      if (refs.length) mapped.reference = refs[0];
      if (refs.length > 1) mapped.references = refs.slice(1).map((id) => ({ kind: "picture", via: "chat", id, conversationId: state.conversationId }));
    }
    return runEditPicture({ state, args: mapped, callId, audience });
  }
  if (!createPage && Array.isArray(normalized.references) && normalized.references.length) {
    const sourceId = latestPictureId(state.actor as PersonRow, state.conversationId, state.temporary === true || state.ephemeral === true);
    if (!sourceId) return failed(callId, args, "no_picture", "bad_arguments");
    const references = (normalized.references as unknown[]).flatMap((entry) => {
      const id = typeof entry === "string" ? entry : entry && typeof entry === "object" && "id" in entry ? String((entry as { id: unknown }).id) : "";
      return id ? [{ kind: "picture" as const, via: "chat" as const, id, conversationId: state.conversationId }] : [];
    }).slice(0, refLimit);
    return runEditPicture({ state, args: { prompt, change: sourceId, references: references.map((ref) => ref.id) }, callId, audience });
  }

  if (prompt.length < 3) return failed(callId, args, "bad_arguments", "bad_arguments");
  const engine = await pictureEngineStatus();
  if (!engine || engine.state === "unsupported" || engine.state === "off" || engine.state === "not-installed" || engine.available === false) {
    return failed(callId, args, "no_engine", "unavailable", "no picture model is installed on the Stack");
  }
  if (args.words !== undefined && (!Array.isArray(args.words) || args.words.some((word) => typeof word !== "string"))) return failed(callId, args, "bad_arguments", "bad_arguments");
  const words = Array.isArray(args.words) ? (args.words as string[]).map((word) => word.trim()).filter((word) => word.length > 0) : [];
  if (words.length > 6 || words.some((word) => word.length > 80)) return failed(callId, args, "bad_arguments", "bad_arguments");
  const maxN = engine.limits?.max_n ?? 4;
  const wantedCount = typeof args.count === "number" && Number.isFinite(args.count) ? Math.max(1, Math.min(8, Math.round(args.count))) : 1;
  const totalCount = createPage ? (laneOf(audience) === "child" ? Math.min(wantedCount, KID_MAX_COUNT) : wantedCount) : clampCount(wantedCount, maxN);
  const count = clampCount(totalCount, maxN);
  const aspectSize: Record<string, string> = { "1:1":"square", "3:2":"3:2", "2:3":"portrait", "4:5":"4:5", "16:9":"wide", "9:16":"tall", "21:9":"21:9" };
  const chosenAspect = template?.aspect ?? presetAspect;
  const shapeKey = chosenAspect ? aspectSize[chosenAspect] ?? "square" : typeof args.size === "string" ? args.size : "square";
  const size = PICTURE_SIZES[shapeKey] ?? PICTURE_SIZES.square!;
  /** The generic job's shape for this size, when it has one (wide and tall are not shapes of the generic job). */
  const genericShape: "square" | "landscape" | "portrait" | null = shapeKey === "landscape" || shapeKey === "portrait" || shapeKey === "square" ? shapeKey : PICTURE_SIZES[shapeKey] ? null : "square";

  // Only an adapter this person may use right now can match; the model never sees the library.
  const available = await adaptersFor(adapterAudiencesFor(audience));
  const named = typeof args.style === "string" ? args.style.trim() : "";
  const lane = laneOf(audience);
  const kid = lane === "child";
  // A child never picks a style (the cartoon look is the style).
  const adapter = named && !kid ? matchAdapter(available, named) : null;
  const adapterRecord = adapter ? loraRecordReader(adapter.id) : null;
  // An adult-only style (the Stack's class or the record's) starts nothing without this request's live Adult unlock proof.
  // A name that matches no style is dropped as before, and gives a plain picture, so nothing adult can start from it.
  if (lane === "adult" && adapter && isAdultPictureStyle(adapter, adapterRecord) && !unlockedFor(state.actor as PersonRow, requestProof())) return lockedPictureStyleOutcome(callId, GENERATE_IMAGE_TOOL_ID);
  // The absolute line is checked again on what is actually sent, including the style phrases the plan adds.
  const foundRecord = adapter ? adapterRecord : null;
  const record = foundRecord?.media === "picture" ? foundRecord : null;
  const fallbackPrompt = adapter && !record && adapter.trigger_words.length > 0
    ? (() => { const missing = adapter.trigger_words.filter((word) => !prompt.toLowerCase().includes(word.toLowerCase())); return missing.length ? `${prompt.trim()}, ${missing.join(", ")}` : prompt; })()
    : prompt;
  const plan = record
    ? buildPromptPlan({ words: prompt, styles: [record], strength: input.styleStrength, negativePrompt: "none", media: "picture" })
    : null;
  const sentPrompt = plan?.ok ? plan.prompt : fallbackPrompt;
  const subjectPromptBase = [...resolvedSubjects.map(({ subject }) => subject.look), sentPrompt].join(". ");
  const subjectRefs = resolvedSubjects.flatMap(({ subject, references }) => references.map((ref) => ({ ...ref, kind: subject.kind })))
    .sort((a, b) => ({ place: 0, character: 1, prop: 2 }[a.kind] - { place: 0, character: 1, prop: 2 }[b.kind]))
    .slice(0, Math.max(1, 1 + pictureEngineReferences(engine)));
  const referenceCapacity = Math.min(MAX_REFERENCE_PICTURES, Math.max(1, 1 + pictureEngineReferences(engine)));
  const combinedRefs = [...libraryRefs.map((ref) => ({ ...ref, kind: "character" as const })), ...subjectRefs].slice(0, referenceCapacity);
  const usedLibraryRefs = libraryRefs.filter((ref) => combinedRefs.some((used) => used.id === ref.id));
  const droppedReferences = libraryRefs.length + subjectRefs.length > combinedRefs.length;
  const strictAudience = usedLibraryRefs.some((ref) => ref.adultMark.madeAudience !== "all-ages" || ref.adultMark.lock === "on") || subjectRefs.some((ref) => ref.audience === "adult-only") || castIsAdultOnly(castChosen) ? "adult-only" : (laneOf(audience) === "adult" && adultStylesAllowed() ? "adult-only" : "all-ages");
  const second = promptCheck(audience, "picture", `${subjectPromptBase} ${adapter?.name ?? ""}`).refusal;
  if (second) return refused(callId, args, { kind: "prompt", why: second, line: promptRefusalLineFor(second, "picture", audience.actor, audience.band, sentPrompt, PROMPT_REFUSAL_LINE[second]) });
  if (plan && !plan.ok) return refused(callId, args, { kind: "plan", why: "style_plan", line: plan.line });
  // KIDS-CREATE-01: a child gets a daily limit, the cartoon look forced, Quick only, one or two pictures, and no friction text.
  if (kid && picturesMadeToday(state.actor as PersonRow) + Math.min(count, KID_MAX_COUNT) > kidsDailyPictures()) return refused(callId, args, { kind: "prompt", why: "child_content", line: CHILD_LIMIT_LINE });
  // IMGGEN-QUALITY-01: Quick or Detailed. A style made for one maker decides; else what was asked for, else the household's setting.
  const tierAsked = tierArgument({ person: state.actor as PersonRow, category: "pictures", arg: args.tier, band: audience.band });
  const regularChoice: QualityChoice = kid ? { quality: "quick", note: null, announce: false } : chooseQuality({ requested: isPictureQuality(args.quality) ? allowedQuality(state.actor as PersonRow, "pictures", args.quality, audience.band) : tierAsked.quality, household: allowedQuality(state.actor as PersonRow, "pictures", householdPictureQuality(), audience.band), style: adapter });
  if (regularChoice.removed) return refused(callId, args, { kind: "plan", why: "style_plan", line: REMOVED_MODEL_LINE });
  // Only an adult whose household allows adult-only styles is ever sent as `adult`: a teen and a child are always `all-ages`.
  const sentAudience = lane === "adult" && adultStylesAllowed() && strictAudience === "adult-only" ? "adult" : "all-ages";
  // Rule W1: a picture with words runs only on a part that spells them. The jobs catalog says whether one is on (`capabilities.text`, or another part in the list that the Stack can pick); no list of models is kept here.
  const pictureView = await pictureJobFor("picture", listOfAudience(sentAudience));
  // What the person asked for in the generic job's words: only a words picture that is nothing more than that (no style, no reference, not a child's) can be asked of the generic job.
  const genericAsk = words.length && genericShape && !kid && !plan?.ok && !adapter && !combinedRefs.length ? { description: subjectPromptBase, words, shape: genericShape } : null;
  // The part shown does not spell but another one in the list may: only the generic job lets the Stack pick it, so the first take is asked of that job.
  const stackPicksPart = words.length > 0 && pictureView !== null && pictureView.available && !pictureView.text && pictureView.alternatives.length > 0 && genericAsk !== null;
  if (words.length && !stackPicksPart && !wordsCanStart(pictureView)) return outcomeOf({ callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "No picture was made. Say this to the person in your own words: Words on a picture need the picture model, and it is not ready on this computer. An admin can check Settings, AI and media, AI and models, then try again." }, data: { refused: "text_model_missing" }, actions: [] } });
  const choice: QualityChoice = words.length ? { quality: "quick", note: null, announce: false } : regularChoice;
  const textPrompt = words.length ? `${subjectPromptBase}. Show this text on the picture, spelled exactly as written: ${words.map((word) => `"${word}"`).join(", ")}.` : subjectPromptBase;
  // Rule W2: a picture with no words says so when the catalog does not mark the part `text: true`.
  const addNoText = !words.length && needsNoTextLine(pictureView);
  const briefText = makeBrief ? picturePromptOf(makeBrief) : "";
  const baseSubjectPrompt = briefText ? `${textPrompt} ${briefText}` : textPrompt;
  const subjectPrompt = addNoText ? `${baseSubjectPrompt}. No text, no letters, no words, no logos anywhere in the picture.` : baseSubjectPrompt;
  const qualityNote = tierAsked.line ? ` ${tierAsked.line}` : choice.note ? ` ${QUALITY_NOTE_LINE[choice.note]}` : choice.announce ? " This one is a Detailed picture, which takes longer than a Quick one; say so in one short sentence." : "";
  const styleNote = named && !adapter ? " The style they named is not in the library, so the picture was made without it; say so briefly." : "";
  // The allowance is taken now, in one step with the check, so two asks at once cannot both pass; it goes back only if nothing started.
  const slot = kid ? reserveKid(state.actor as PersonRow, "picture", Math.min(count, KID_MAX_COUNT), prompt) : null;
  if (kid && !slot) return refused(callId, args, { kind: "prompt", why: "child_content", line: CHILD_LIMIT_LINE });
  try {
    const temporary = state.temporary === true || state.ephemeral === true;
    // One take. A Create-page run asks for more takes as more jobs of one picture each (`extra`), with no chat behind them.
    const startTake = (extra: boolean) => startPictureJob({
      actor: state.actor as PersonRow,
      sources: usedLibraryRefs.map(({ adultMark }) => adultMark),
      subjectIds: resolvedSubjects.map(({ subject }) => subject.id),
      ...(input.parentFileId ? { sourceFileId: input.parentFileId } : {}),
      ...(words.length ? { words } : {}),
      conversationId: extra || input.scene?.detached ? null : state.conversationId,
      turnId: extra || input.scene?.detached ? null : state.turnId,
      companionId: extra || input.scene?.detached ? null : state.persona?.id ?? null,
      temporary: extra || input.scene?.detached ? false : temporary,
      kind: "generate",
      prompt: subjectPrompt,
      ...(makeBrief ? { promptBrief: makeBrief, originalPrompt: prompt } : {}),
      tier: jobTier("pictures", tierAsked.tier, tierAsked.tier && ["boost", "max"].includes(tierAsked.tier) && !kid ? "detailed" : choice.quality),
      body: {
        prompt: kid ? forceCartoon(subjectPrompt) : subjectPrompt,
        size,
        n: extra ? 1 : kid ? Math.min(count, KID_MAX_COUNT) : createPage && combinedRefs.length ? 1 : count,
        ...(input.scene ? { seed: input.scene.seed } : {}),
        audience: sentAudience,
        ...(plan?.ok ? { loras: plan.loras.map((lora) => ({ id: lora.id, scale: lora.strength })) } : adapter ? { loras: [{ id: adapter.id, scale: adapter.strength_default }] } : {}),
        ...((kid || addNoText) ? { negative_prompt: [kid ? CHILD_NEGATIVE_PROMPT : "", addNoText ? "text, letters, words, logos, watermark" : ""].filter(Boolean).join(", ") } : {}),
        // What the person asked for, kept for the spelling re-make (rule W4).
        ...(genericAsk ? { ask: genericAsk } : {}),
      },
      ...(stackPicksPart && genericAsk ? { submit: async () => {
        const made = await makePicture({ job: "picture", audience: listOfAudience(sentAudience), description: genericAsk.description, words: genericAsk.words.join("\n"), shape: genericAsk.shape, level: "standard", count: extra ? 1 : count, ...(input.scene ? { seed: input.scene.seed } : {}) });
        if (!made.ok) throw new StackPicturesError(409, made.refusal.code, made.refusal.line);
        return { job: made.job, done: null };
      } } : {}),
      ...(combinedRefs.length ? { submit: async () => {
        const form = new FormData();
        form.append("image", new File([new Uint8Array(combinedRefs[0]!.bytes)], "picture-reference", { type: combinedRefs[0]!.mediaType }));
        form.append("operation", "edit");
        form.append("instruction", subjectPrompt);
        form.append("image_source", "imageSource" in combinedRefs[0]! ? combinedRefs[0]!.imageSource : "uploaded");
        for (const [index, ref] of combinedRefs.slice(1).entries()) {
          // The Stack names its reference fields `reference`, `reference2`, `reference3`...: each one once, with its own `<field>_source`.
          const field = index === 0 ? "reference" : `reference${index + 1}`;
          form.append(field, new File([new Uint8Array(ref.bytes)], `picture-reference-${index + 2}`, { type: ref.mediaType }));
          form.append(`${field}_source`, "imageSource" in ref ? ref.imageSource : "uploaded");
        }
        form.append("timeout_ms", "1");
        const { submitEdit } = await import("./stack");
        return { ...(await submitEdit(form)), done: null };
      } } : {}),
      ...(template?.transparent ? { onDone: async (fileId: string) => {
        await templateMediaOpRunner(state.actor as PersonRow, BACKGROUND_REMOVAL_OP, { source: { kind: "picture", via: "chat", id: fileId, conversationId: state.conversationId ?? "" }, args: {} }, input.signal);
      } } : {}),
    });
    const job = await startTake(false);
    const jobs = [job];
    const additionalCount = createPage ? Math.max(0, totalCount - (combinedRefs.length ? 1 : count)) : 0;
    for (let i = 0; i < additionalCount; i += 1) jobs.push(await startTake(true));
    const many = totalCount > 1 ? ` ${totalCount} pictures are` : " The picture is";
    return outcomeOf({
      callId, packageId: GENERATE_IMAGE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0,
      result: {
        reply: { text: `${many} being made from this description: ${prompt}. It appears below your reply when it is ready. You have not seen it: do not describe how it looks. Tell the person in one short sentence that it is on its way.${droppedReferences ? " Some extra reference pictures were not used." : ""}${lane === "adult" ? ` ${PICTURE_STARTED_CONFIRM_NOTE}` : ""}${styleNote}${qualityNote}` },
        data: { pictureJobId: job.id, ...(jobs.length > 1 ? { pictureJobIds: jobs.map((item) => item.id) } : {}) },
        actions: [],
      },
    });
  } catch (error) {
    releaseKid(slot);
    if (error instanceof StackPicturesError && (error.code === "unreachable" || error.code === "no_stack" || error.code === "not_installed" || error.code === "unsupported" || error.code === "no_memory" || error.code === "queue_full")) {
      return failed(callId, args, error.code, "unavailable", plainFailure(error));
    }
    return failed(callId, args, error instanceof StackPicturesError ? error.code : "failed", "errored", plainFailure(error));
  }
}
