// VIDEO-GEN-05: the `generate_video` tool inside a chat turn. The model decides when a person asked for a video
// (rule 1); this file never reads wording to decide that. It runs only after the turn's gates passed (policy.ts,
// checked again at the policy node and here: age and surface gates outrank every rule, rule 0), starts a Stack
// job, and returns at once with a short line for the model to relay. The clip itself arrives on the card (chat
// VideoToolRender) when the job finishes, so a two-minute render never holds the answer.
import { and, desc, eq, like, or } from "drizzle-orm";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { readAttachment } from "@/lib/attachments";
import type { PersonRow } from "@/types";
import type { TurnState, ToolExecutionOutcome } from "@/lib/turnMachine/contract";
import { outcomeOf } from "@/lib/turnContext";
import { argsWithBrief, briefForMake, thinPrompt } from "@/lib/media/brief";
import { __setFillRunnerForTests } from "@/lib/media/brief/fill";
import { renderBriefOf, soundSentenceOf } from "@/lib/media/brief/render";
import { turnAgeBand } from "@/lib/turnMachine/speaker";
import { unlockedFor } from "@/lib/adultLock";
import { lockedStyleOutcome } from "@/lib/videos/lock";
import { buildPromptPlan } from "@/lib/loras/promptPlan";
import { isUnofferedOldBase, runsOn } from "@/lib/loras/access";
import { STYLE_MIXED_LEVELS_LINE, STYLE_NOT_AT_LEVEL_LINE, resolveStyles, strengthWord, styleNamesOf } from "./styleChoice";
import { LORAS_UNSUPPORTED_LINE, ltx25LorasSupported } from "./loraWire";
import { CLIP_POSTER_NOTE, GENERATED_PICTURE_NOTE, latestTemporaryPosterId, loadGeneratedReference, loadLibraryPicture, loadUploadedPhoto, plainVideoFailure, startVideoJob } from "./jobs";
import { promptRefusalLineFor, screenInputImage, viewerOf } from "@/lib/pictures/ageCheck";
import { CHILD_NEGATIVE_PROMPT, CHILD_NO_PHOTOS_LINE, CHILD_VIDEO_LIMIT_LINE, forceCartoon, kidsDailyVideos, laneOf, releaseKid, reserveKid, videoModelForLane, videosMadeToday } from "@/lib/pictures/lane";

const KID_MAX_SECONDS = 3;
export { __setFillRunnerForTests as __setVideoBriefRunnerForTests };
import { stackAudienceFor, videoDenial, VIDEO_DENIAL_LINE, VIDEO_REFUSAL_LINE, type VideoAudience, type VideoDenial } from "./policy";
import type { PromptRefusal } from "@/lib/pictures/policy";
import { promptCheck } from "@/lib/pictures/promptDoor";
import { rewriteForChild } from "@/lib/pictures/childRewrite";
import { legacyDoorForced } from "./doorClip";
import { NO_PICTURE_START_LINE, videoEngineStatus, videoNotReadyReason, videoStatusReady, videoStackReachable } from "./ready";
import { allowedQuality, jobTier, tierArgument } from "@/lib/tiers";
import { householdVideoQuality } from "./policy";
import { DETAILED_MAX_SECONDS, H3_MODEL, LTX25_MAX_MODEL, LTX25_MODEL, chooseVideoQuality, h3EndPictureReady, ltx25MaxReady, ltx25VideoReady, ltx25EndPictureReady, etaWords, isVideoQuality, qualityOfBase, VIDEO_QUALITY_NOTE_LINE, videoSizeFor } from "./quality";
import { StackVideoError } from "./stack";
import { videoLookFor, videoRecipeFor, videoVoicesFor, withVideoLook, withVideoRecipe, withVideoVoices } from "./recipes";
import { subjectsForNames } from "@/lib/mediaSubjects";
import { getMediaProduction } from "@/lib/mediaProductions";

export const GENERATE_VIDEO_TOOL_ID = "generate_video";
export const VIDEO_STACK_UNREACHABLE_LINE = "The video engine is not running right now. Start the MaiPai Stack, then try again.";


/** The audience a turn presents to the video policy. */
export function videoAudienceOf(state: Pick<TurnState, "actor" | "surface" | "speakerEvidence" | "deviceId" | "planBasis" | "plan">, spoken: boolean): VideoAudience {
  const surfaceClass = state.planBasis?.surfaceClass ?? "spoken";
  return {
    actor: state.actor,
    band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId),
    surface: state.surface,
    surfaceClass,
    spoken: spoken || surfaceClass !== "written",
  };
}

export type VideoCallRefusal = { kind: "denied"; why: VideoDenial; line: string } | { kind: "prompt"; why: PromptRefusal; line: string; /** A child's request held only for being scary or a pretend fight (CONTENT-POLICY-03): the tool rewrites it once before it gives the line. */ rewritable?: true } | { kind: "child"; why: "photos" | "daily_limit"; line: string };

/** The `from_picture` word for a photo the person attached to this message. */
export const ATTACHED_PHOTO = "attached";
const isAttached = (value: unknown): boolean => typeof value === "string" && value.trim().toLowerCase() === ATTACHED_PHOTO;

/** The refusal for this call, or null: the surface and age gate first, then the minor line on the prompt. */
export function videoRefusalFor(audience: VideoAudience, args: Record<string, unknown>): VideoCallRefusal | null {
  const denial = videoDenial(audience);
  if (denial) return { kind: "denied", why: denial, line: VIDEO_DENIAL_LINE[denial] };
  const prompt = typeof args.prompt === "string" ? args.prompt : "";
  const style = typeof args.style === "string" ? args.style : "";
  // CONTENT-POLICY-03: the request goes through the filter door (surface "clip"); its verdict is today's typed refusal.
  const checked = promptCheck(audience, "clip", `${prompt} ${style}`);
  const refused = checked.refusal;
  if (refused) return { kind: "prompt", why: refused, line: promptRefusalLineFor(refused, "video", audience.actor, audience.band, `${prompt} ${style}`, VIDEO_REFUSAL_LINE[refused]), ...(checked.softHold ? { rewritable: true as const } : {}) };
  return null;
}

/** The newest picture this conversation's Stack made for this person (a generated picture, else a clip's poster), or null. */
export function latestGeneratedPictureId(actor: PersonRow, conversationId: string): string | null {
  const row = db.select({ id: attachments.id }).from(attachments)
    .where(and(eq(attachments.conversationId, conversationId), eq(attachments.ownerPersonId, actor.id), or(like(attachments.provenance, `${GENERATED_PICTURE_NOTE}%`), like(attachments.provenance, `${CLIP_POSTER_NOTE}%`))))
    .orderBy(desc(attachments.createdAt), desc(attachments.hlc)).get();
  return row?.id ?? null;
}

/** What a video call needs of its caller: a chat turn passes its TurnState; the Create page's route (VIDEO-CREATE-01) passes just the person and
 * no conversation, and its own `audience`. */
export type GenerateVideoState = Pick<TurnState, "actor" | "temporary"> & {
  persona?: TurnState["persona"] | null;
  conversationId: string | null;
  turnId: string | null;
  ephemeral?: boolean;
  images?: TurnState["images"];
} & Partial<Pick<TurnState, "surface" | "speakerEvidence" | "deviceId" | "planBasis" | "plan" | "utterance">>;

export interface RunGenerateVideoInput {
  state: GenerateVideoState;
  args: Record<string, unknown>;
  callId: string;
  spoken: boolean;
  /** The caller's own audience (the Create route's); a turn leaves it out and the audience is read from the turn. */
  audience?: VideoAudience;
  /** A picture already loaded and screened by the caller (an edit of a clip that started from one, via `prepareVideoRerun`). */
  prepared?: { image: string; imageSource: "generated" | "uploaded"; sourceFileId: string; width: number | null; height: number | null };
  /** VIDEO-LORA-09: the styles chosen on the Create page or kept from a stored clip, as style ids. Each is read again through the person's own access (a client id is never trusted). A chat call sends names in `args.styles` instead. */
  styleIds?: readonly string[];
  /** The new clip is adult-only whatever its words say (a continued clip's source is). */
  adultOnly?: boolean;
  /** The source clip's Adult lock (design 3.10); absent means on. */
  adultLock?: "on" | "off";
  /** TAKES-01: the first clip of the set this clip is a take of (the Create page's takes; not a tool argument, so the tool's size does not grow). */
  takeOf?: string;
  /** The job this clip is another take of: known when the job is made, so the release (which may run at once) already sees it. */
  anotherOf?: string;
  /** This clip is another take of that video job (the film repair): it is marked as a retake, so the clip check neither retakes it again nor loses the first. */
  retakeOf?: string;
  /** A film shot (films/engines.ts): the shot's look paragraph and spoken line, sent to the generic door as `operation: clip_film_shot` (VF-ROUTE-01 follow-up). */
  filmShot?: { look?: string; sound?: string; dialogue?: Array<{ speaker: string; text: string }> };
}

function failed(callId: string, args: Record<string, unknown>, code: string, kind: "unavailable" | "errored" | "bad_arguments", detail?: string): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "failed", via: "tool_call", args, errorCode: code, failureKind: kind, durationMs: 0, ...(detail ? { detail } : {}) });
}

function unreachable(callId: string, args: Record<string, unknown>): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "failed", via: "tool_call", args, errorCode: "unavailable", failureKind: "unavailable", durationMs: 0, result: { reply: { text: VIDEO_STACK_UNREACHABLE_LINE }, data: { unavailable: "stack" }, actions: [] } });
}

/** The line the model relays after a refusal (a policy refusal is not a failed tool: it keeps its own fixed reply). */
function refused(callId: string, args: Record<string, unknown>, refusal: VideoCallRefusal): ToolExecutionOutcome {
  return outcomeOf({
    callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0,
    result: { reply: { text: `No video was made. Say this to the person in your own words and keep its meaning: ${refusal.line}` }, data: { refused: refusal.why }, actions: [] },
  });
}

/** A style that cannot be applied: no video starts, and the person gets one plain line (never a clip that silently lacks the style). */
function styleRefusal(callId: string, args: Record<string, unknown>, line: string, why: string): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No video was made. Say this to the person in your own words and keep its meaning: ${line}` }, data: { refused: why }, actions: [] } });
}

const PHOTO_ATTACH_LINE = "Attach one photo to your message.";
const SEVERAL_PHOTOS_LINE = "A single clip starts from one photo. With several photos I can make it as a film instead: tell the person that, and call make_film with their idea (the attached photos are used there).";

export async function runGenerateVideo(input: RunGenerateVideoInput): Promise<ToolExecutionOutcome> {
  const { state, callId } = input;
  let normalized = argsWithBrief(input.args);
  let args = normalized.args;
  const audience = input.audience ?? videoAudienceOf(state as Parameters<typeof videoAudienceOf>[0], input.spoken);
  let refusal = videoRefusalFor(audience, args);
  if (refusal?.kind === "prompt" && refusal.rewritable) {
    // CONTENT-POLICY-03: a child's request held only for being scary or a pretend fight is rewritten once, checked by the door again and made; the person is not told.
    const softened = await rewriteForChild({ text: `${typeof args.prompt === "string" ? args.prompt : ""} ${typeof args.style === "string" ? args.style : ""}`, audience, surface: "clip" });
    if (softened) {
      args = { ...args, prompt: softened, style: "" };
      refusal = videoRefusalFor(audience, args);
    }
  }
  if (refusal) return refused(callId, args, refusal);

  if (!(await videoStackReachable())) return unreachable(callId, args);

  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (prompt.length < 3) return failed(callId, args, "bad_arguments", "bad_arguments");
  let makeBrief = normalized.brief ?? (args.parsed_brief as typeof normalized.brief);
  if (!makeBrief && laneOf(audience) !== "child" && laneOf(audience) !== "teen" && thinPrompt(prompt)) {
    makeBrief = await briefForMake({ actor: state.actor as PersonRow, surface: "video", words: prompt });
    if (makeBrief) normalized = argsWithBrief({ ...args, brief: makeBrief });
    args = normalized.args;
  }
  const productionId = typeof args.production === "string" ? args.production.trim() : "";
  const shotId = typeof args.shot === "string" ? args.shot.trim() : "";
  if (!!productionId !== !!shotId) return styleRefusal(callId, args, "Set both the production and shot, or leave both out.", "shot_arguments");
  let shotPictureId: string | null = null;
  if (productionId && shotId) {
    const production = getMediaProduction(state.actor as PersonRow, productionId);
    if (!production || production.owner_person_id !== state.actor.id) return styleRefusal(callId, args, "Only the owner can make a video for this production.", "production_access");
    const shot = production.episodes.flatMap((episode) => episode.scenes).flatMap((scene) => scene.shots).find((item) => item.id === shotId);
    if (!shot) return styleRefusal(callId, args, "I couldn't find that shot in this production.", "unknown_shot");
    shotPictureId = shot.picture_file_id ?? null;
  }
  const names = Array.isArray(args.subjects) ? args.subjects.filter((name): name is string => typeof name === "string") : [];
  const namedSubjects = subjectsForNames(state.actor as PersonRow, names);
  // CREATOR-05: `cast` (ids from GET /api/cast) goes through resolveCast; a refused member starts nothing and says why in one plain line.
  const { castForTool, mergeSubjects, castIsAdultOnly } = await import("@/lib/cast");
  const castChosen = await castForTool(state.actor as PersonRow, args, { band: audience.band, temporary: state.temporary === true || state.ephemeral === true });
  if (!castChosen.ok) return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No video was made. Say this to the person in your own words and keep its meaning: ${castChosen.line}` }, data: { refused: "cast" }, actions: [] } });
  const castAdult = castIsAdultOnly(castChosen); // the adult-only mark comes from the cast entry too, not only from its files
  const resolvedSubjects = namedSubjects && mergeSubjects(namedSubjects, castChosen.subjects);
  if (!resolvedSubjects) return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "No video was made. Say this to the person in your own words: I couldn't use that saved subject. Choose a subject from your available list." }, data: { refused: "unknown_subject" }, actions: [] } });
  const subjectPrompt = [...resolvedSubjects.map(({ subject }) => subject.look), prompt].filter(Boolean).join(". ");
  const engine = await videoEngineStatus();
  if (!videoStatusReady(engine, laneOf(audience) === "adult")) {
    // VIDEO-WAN-HIDE-01: an adult whose Stack has only the silent model gets the plain line and the accept step, never that model.
    if (laneOf(audience) === "adult" && videoStatusReady(engine, false)) return styleRefusal(callId, args, videoNotReadyReason(engine, true), "not_ready");
    return failed(callId, args, "no_engine", "unavailable", "no video model is installed on the Stack");
  }

  const temporary = state.temporary === true || state.ephemeral === true;
  const actor = state.actor as PersonRow;
  // KIDS-CREATE-01: a child's clip is a short cartoon of a safe thing, made from words or from their own cartoon; never from a photo, never a
  // style, with a daily limit. One short friendly line when it cannot be done.
  const lane = laneOf(audience);
  const kid = lane === "child";
  if (kid && isAttached(args.from_picture)) return refused(callId, args, { kind: "child", why: "photos", line: CHILD_NO_PHOTOS_LINE });
  if (kid && resolvedSubjects.some(({ subject }) => subject.real || subject.kind !== "character")) return refused(callId, args, { kind: "child", why: "photos", line: CHILD_NO_PHOTOS_LINE });
  if (kid && videosMadeToday(actor) + 1 > kidsDailyVideos()) return refused(callId, args, { kind: "child", why: "daily_limit", line: CHILD_VIDEO_LIMIT_LINE });

  // A clip can start from a picture this home's Stack made ("latest" or an id), or from a photo the person attached to this message.
  let image: string | undefined;
  let imageSource: "generated" | "uploaded" = "generated";
  let sourceFileId: string | null = null;
  let portrait = args.orientation === "portrait";
  const from = typeof args.from_picture === "string" ? args.from_picture.trim() : "";
  const ending = typeof args.end_frame === "string" ? args.end_frame.trim() : "";
  const anchorPath = typeof args.anchor_image_path === "string" ? args.anchor_image_path.trim() : "";
  const loop = args.loop === true;
  if (loop && ending) return styleRefusal(callId, args, "A loop uses its starting picture as the ending picture, so leave end_frame empty.", "loop_with_end_frame");
  if (ending && kid) return refused(callId, args, { kind: "child", why: "photos", line: CHILD_NO_PHOTOS_LINE });
  const refuseWith = (line: string) => refused(callId, args, { kind: "child", why: "photos", line });
  if (input.prepared) {
    image = input.prepared.image; imageSource = input.prepared.imageSource; sourceFileId = input.prepared.sourceFileId;
    if (input.prepared.width && input.prepared.height) portrait = input.prepared.height > input.prepared.width;
  } else if (from && !state.conversationId) return refuseWith("A picture can start a video from a chat. Open a chat, then ask for it there.");
  else if (isAttached(from)) {
    const attached = state.images ?? [];
    if (attached.length > 1) return refuseWith(SEVERAL_PHOTOS_LINE);
    if (attached.length !== 1) return refuseWith(PHOTO_ATTACH_LINE);
    const photo = loadUploadedPhoto(actor, state.conversationId!, attached[0]!.id, temporary);
    if (!photo.ok) return refuseWith(photo.line);
    // The input-side floor: CSAM candidate screening and the stricter minor lane checks.
    const screened = await screenInputImage(photo.bytes, prompt, viewerOf(actor, audience.band));
    if (!screened.ok) return refuseWith(screened.line);
    image = photo.base64; imageSource = "uploaded"; sourceFileId = photo.id;
    if (photo.width && photo.height) portrait = photo.height > photo.width;
  } else if (from) {
    const id = /^(latest|last|this|that)$/i.test(from) ? (temporary ? latestTemporaryPosterId(actor, state.conversationId!) : latestGeneratedPictureId(actor, state.conversationId!)) : from;
    const ref = id ? loadGeneratedReference(actor, state.conversationId!, id, temporary) : null;
    if (!ref || !ref.ok) {
      return outcomeOf({
        callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0,
        result: { reply: { text: `No video was made. Say this to the person in your own words and keep its meaning: ${ref && !ref.ok ? ref.line : "I can animate a picture made here or a photo you attach. Ask me to make a picture first, or attach a photo."}` }, data: { refused: "reference" }, actions: [] },
      });
    }
    image = ref.base64;
    sourceFileId = ref.id;
    if (ref.width && ref.height) portrait = ref.height > ref.width;
  } else if (shotPictureId) {
    const ref = loadLibraryPicture(actor, shotPictureId);
    if (!ref.ok) return styleRefusal(callId, args, ref.line, "shot_picture");
    const screened = await screenInputImage(ref.bytes, subjectPrompt, viewerOf(actor, audience.band));
    if (!screened.ok) return styleRefusal(callId, args, screened.line, "shot_picture");
    image = ref.base64; imageSource = "generated"; sourceFileId = ref.id;
    if (ref.width && ref.height) portrait = ref.height > ref.width;
  }
  let identityCandidate: string | undefined;   // the cast reference taken as the picture (VF-ROUTE-01: it may travel as an identity input instead)
  if (!image && resolvedSubjects.length) {
    const reference = resolvedSubjects.find(({ subject }) => subject.kind === "character") ?? resolvedSubjects.find(({ subject }) => subject.kind === "place") ?? resolvedSubjects.find(({ subject }) => subject.kind === "prop");
    const ref = reference?.references[0];
    if (ref) {
      if (kid) return refused(callId, args, { kind: "child", why: "photos", line: CHILD_NO_PHOTOS_LINE });
      const screened = await screenInputImage(ref.bytes, subjectPrompt, viewerOf(actor, audience.band));
      if (!screened.ok) return refuseWith(screened.line);
      image = Buffer.from(ref.bytes).toString("base64"); imageSource = "uploaded"; sourceFileId = ref.id;
      identityCandidate = image;
    }
  }
  let endImage: string | undefined;
  let endFileId: string | null = null;
  let endAudience: "adult-only" | null = null;
  let endFrameDropped = false;
  if (ending) {
    if (!image) return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "No video was made. Say this to the person in your own words: an ending picture needs a starting picture too." }, data: { refused: "end_frame_needs_start" }, actions: [] } });
    const id = /^(latest|last|this|that)$/i.test(ending) ? (temporary ? latestTemporaryPosterId(actor, state.conversationId!) : latestGeneratedPictureId(actor, state.conversationId!)) : ending;
    const ref = id && (shotPictureId || !state.conversationId) ? loadLibraryPicture(actor, id) : id && state.conversationId ? loadGeneratedReference(actor, state.conversationId, id, temporary) : null;
    if (!ref || !ref.ok) return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No video was made. Say this to the person in your own words and keep its meaning: ${ref && !ref.ok ? ref.line : "I can only use a picture made here in this chat for the ending picture."}` }, data: { refused: "end_reference" }, actions: [] } });
    if (ref.id === sourceFileId) return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "No video was made. Say this to the person in your own words and keep its meaning: The ending picture must be different from the starting picture." }, data: { refused: "same_end_frame" }, actions: [] } });
    endImage = ref.base64; endFileId = ref.id;
    const row = db.select({ provenance: attachments.provenance }).from(attachments).where(eq(attachments.id, ref.id)).get();
    endAudience = row?.provenance?.includes('"audience":"adult-only"') ? "adult-only" : null;
  }
  if (loop) {
    if (!image) return styleRefusal(callId, args, "A loop needs a starting picture. Choose a picture first.", "loop_needs_start");
    const supported = h3EndPictureReady(engine) || ltx25MaxReady(engine) && engine?.qualities?.ltx25max?.end_image === true && engine.qualities.ltx25max.image_to_video === true || ltx25VideoReady(engine) && engine?.qualities?.ltx25?.end_image === true && engine.qualities.ltx25.image_to_video === true;
    if (!supported) return styleRefusal(callId, args, "This computer's video model cannot make a loop yet.", "loop_unavailable");
    endImage = image;
    endFileId = sourceFileId;
  }

  // Only a style this person may use right now can match; the model never sees the library. VIDEO-LORA-09: one resolver for names (chat) and ids (Create, a stored clip).
  const picked = kid ? { ok: true as const, adapters: [], unmatched: [] } : await resolveStyles({ audience, names: styleNamesOf(args), ids: input.styleIds, ...(typeof state.utterance === "string" ? { utterance: state.utterance } : {}) });
  // ADULT-LOCK-02: an adult-only style needs a live unlock proof on the turn request; without one nothing starts and the card is the lock tile.
  if (!picked.ok && picked.locked) return lockedStyleOutcome(callId, GENERATE_VIDEO_TOOL_ID, args);
  if (!picked.ok) return styleRefusal(callId, args, picked.line, picked.code);
  const adapters = picked.adapters;
  const adapter = adapters[0] ?? null;
  const styleNote = picked.unmatched.length > 0 ? " The style they named is not in the library, so the video was made without it; say so briefly." : "";
  // Quick is the default; for an adult with LTX-2.5 ready, Detailed maps to Boost and longer lengths map to Standard.
  // LTX25-MAX-01: Max is offered only when the Stack reports its pack ready (not the slot list) and only to an adult; the grant is `tierArgument`'s own check.
  const maxReady = lane === "adult" && ltx25MaxReady(engine);
  const tierAsked = tierArgument({ person: state.actor as PersonRow, category: "video", arg: args.tier, band: audience.band, maxAvailable: maxReady });
  // VIDEO-LORA-09: a style made for LTX-2.5 rides the LTX-2.5 levels once the Stack reports it can (Max, or Standard and Boost); the Stack's own report decides, nothing is assumed.
  const ltx25Styles = lane === "adult" && adapters.length > 0 && adapters.every((a) => runsOn(a.lora, "ltx-2.5"));
  const asksMax = tierAsked.tier === "max" && maxReady;
  const ltx25Route = ltx25Styles && (asksMax ? ltx25LorasSupported(engine, LTX25_MAX_MODEL) : ltx25LorasSupported(engine, LTX25_MODEL) && ltx25VideoReady(engine));
  if (ltx25Styles && !asksMax && ltx25VideoReady(engine) && !ltx25LorasSupported(engine, LTX25_MODEL)) return styleRefusal(callId, args, LORAS_UNSUPPORTED_LINE, "loras_unsupported");
  // VF-ROUTE-01: the cast's picture goes to the Stack as an `identity` input and the Stack's planner chooses the route, so Home no longer takes it as the start picture before the model is known. Only a plain adult clip with no style and no ending can ride it; everything else keeps the picture as the start, as before.
  const identityRoute = identityCandidate !== undefined && image === identityCandidate && lane === "adult" && !asksMax && !legacyDoorForced() && adapters.length === 0 && !ending && !loop;
  const identityImage = identityRoute ? identityCandidate : undefined;
  if (identityRoute) image = undefined;
  const pickFor = (hasPicture: boolean) => chooseVideoQuality({ requested: isVideoQuality(args.quality) ? allowedQuality(state.actor as PersonRow, "video", args.quality, audience.band) : tierAsked.quality && allowedQuality(state.actor as PersonRow, "video", tierAsked.quality, audience.band), household: allowedQuality(state.actor as PersonRow, "video", householdVideoQuality(), audience.band), style: ltx25Route ? null : adapter, seconds: typeof args.seconds === "number" ? args.seconds : undefined, engine, hasPicture, quickOnly: lane !== "adult" || allowedQuality(actor, "video", "detailed", audience.band) === "quick", adultLane: lane === "adult", max: tierAsked.tier === "max" && maxReady });
  const choice = pickFor(image !== undefined);
  if (!choice) {
    // VF-WORDS-01: no choice WITH the picture but one WITHOUT it means only the picture start is missing, so the person is told that; the Stack's answer alone decides (no model is named or read here).
    // A child never reaches this line with a picture (the no-photos redirect above answers first), so a rating ceiling is never explained as a missing capability (C8, C10).
    if (image !== undefined && pickFor(false)) return styleRefusal(callId, args, NO_PICTURE_START_LINE, "no_picture_start");
    return styleRefusal(callId, args, videoNotReadyReason(engine, true), "not_ready");
  }
  if (ending || loop) {
    const endMaker = h3EndPictureReady(engine) ? "h3" : maxReady && ltx25MaxReady(engine) && engine?.qualities?.ltx25max?.end_image === true && engine.qualities.ltx25max.image_to_video === true ? "ltx25max" : ltx25VideoReady(engine) && engine?.qualities?.ltx25?.end_image === true && engine.qualities.ltx25.image_to_video === true ? "ltx25" : null;
    if (!endMaker) {
      if (loop) return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "No video was made. Say this to the person in your own words and keep its meaning: This computer's video model cannot make a loop yet." }, data: { refused: "end_frame_unavailable" }, actions: [] } });
      endImage = undefined; endFileId = null; endAudience = null; endFrameDropped = true;
    } else {
      choice.maker = endMaker; choice.quality = "quick"; choice.seconds = Math.min(choice.seconds, 10); choice.note = null;
    }
  }
  // A saved style on the retired video base is refused before any maker choice can use it.
  if (adapter && isUnofferedOldBase(adapter.lora)) {
    return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "No video was made. That style is no longer available. Choose another style or leave it out." }, data: { refused: "retired_style_base" }, actions: [] } });
  }
  // VIDEO-LORA-09: every chosen style must be made for the kind of video this clip is; a style is never dropped to make a clip start. (Design 6.4.)
  if (choice.maker === "h3" && adapters.length > 0) return styleRefusal(callId, args, LORAS_UNSUPPORTED_LINE, "loras_unsupported");
  const makerBase = ({ wan: "wan2.2-ti2v-5b", ltx25: "ltx-2.5", ltx25max: "ltx-2.5", h3: "minimax-h3" } as const)[choice.maker];
  if (adapters.length > 0) {
    if (adapter?.base_model === "ltx-2.5" && choice.maker === "wan") return styleRefusal(callId, args, "That style needs the newer video model, which is not ready here. An admin can add it in Settings, AI and media, AI and models.", "style_needs_model");
    if (adapters.some((a) => !runsOn(a.lora, makerBase))) {
      const mixed = adapters.length > 1 && adapters.some((a) => runsOn(a.lora, makerBase));
      return styleRefusal(callId, args, mixed ? STYLE_MIXED_LEVELS_LINE : (ltx25Styles || choice.maker === "ltx25" || choice.maker === "ltx25max") ? LORAS_UNSUPPORTED_LINE : STYLE_NOT_AT_LEVEL_LINE, "style_not_at_level");
    }
    if ((choice.maker === "ltx25" || choice.maker === "ltx25max") && !ltx25LorasSupported(engine, choice.maker === "ltx25max" ? LTX25_MAX_MODEL : LTX25_MODEL)) return styleRefusal(callId, args, LORAS_UNSUPPORTED_LINE, "loras_unsupported");
  }
  const styleStrength = strengthWord(args.strength);
  const loraOf = (m: typeof choice.maker) => (m === "ltx25max" ? engine?.qualities?.ltx25max : m === "ltx25" ? engine?.qualities?.ltx25 : undefined)?.loras;
  const plan = buildPromptPlan({ words: subjectPrompt, styles: adapters.map((a) => a.lora), strength: styleStrength, negativePrompt: loraOf(choice.maker)?.negative_prompt });
  if (!plan.ok) return styleRefusal(callId, args, plan.line, plan.code);
  const seconds = kid ? Math.min(choice.seconds, KID_MAX_SECONDS) : choice.seconds;
  const size = videoSizeFor(choice.maker, choice.quality, portrait, engine);
  const ltx25 = choice.maker === "ltx25" || choice.maker === "ltx25max";
  const h3 = choice.maker === "h3";
  const maxMade = choice.maker === "ltx25max";
  // Max asked for and ready, but this clip uses a style, or starts from a picture this Stack cannot start a Max clip from (VIDEO-INPUTS-01): say it was not made at Max.
  const maxWordsOnly = maxReady && tierAsked.tier === "max" && !maxMade && (image !== undefined || (adapters.length > 0 && !ltx25Route)) ? " Max cannot use a style, and cannot start from a picture on this computer yet, so this one was not made at Max; say so in one short sentence." : "";
  const qualityNote = tierAsked.line ? ` ${tierAsked.line}` : choice.note ? ` ${VIDEO_QUALITY_NOTE_LINE[choice.note]}` : choice.announce ? " This one has sound and speech; say so in one short sentence." : "";
  // DRAFT-FIRST-01: a draft is the lowest level; a person who named a level gets exactly that, no draft note.
  const draftNote = args.draft === true && args.tier === undefined ? " This is a draft at the lowest level. Tell the person in one short sentence that they can say \"make this one better\" to get a clearer version of that exact take (it adds no new detail)." : "";
  const lengthNote = choice.shortened ? ` The most this kind makes is ${seconds} seconds, so it is ${seconds}; say so briefly.` : "";
  const soundNote = choice.maker === "wan" && lane !== "adult" ? " A Quick video has no sound; if they wanted sound or spoken words, offer to make a video from words." : "";

  // VIDEO-CREATE-01: a recipe's wording goes to the Stack after the person's words; the card keeps only what they typed. A child gets none.
  // VIDEO-CHAT-01: `camera` is the declared name; `recipe` is what older calls and the Create page send. `camera` wins.
  const recipe = kid ? null : videoRecipeFor(args.camera) ?? videoRecipeFor(args.recipe);
  // V1b: a look goes first, clean-dialogue wording last (only on a clip that has sound); neither is shown on the card. A child gets none.
  const look = kid ? null : videoLookFor(args.look);
  const voicesChosen = kid ? null : videoVoicesFor(args.voices);
  const voices = choice.maker !== "wan" ? voicesChosen : null;
  const detailedOffered = ltx25 && allowedQuality(actor, "video", "detailed", audience.band) === "detailed";
  const note = choice.shortened ? `${choice.quality === "quick" ? "Standard" : "This level"} makes ${seconds} seconds at most, so this video is ${seconds} seconds.${choice.quality === "quick" && detailedOffered ? ` Choose Boost for up to ${DETAILED_MAX_SECONDS}.` : ""}` : undefined;
  const create = !kid && (recipe || look || voicesChosen || note || (adapters.length > 0 && styleStrength) || (typeof args.template === "string" && args.template)) ? { ...(recipe ? { recipe: recipe.id } : {}), ...(look && look.wording ? { look: look.id } : {}), ...(voicesChosen ? { voices: voicesChosen.id } : {}), ...(adapters.length > 0 && styleStrength ? { strength: styleStrength } : {}), ...(note ? { note } : {}), ...(typeof args.template === "string" && args.template ? { template: args.template } : {}) } : undefined;
  const slot = kid ? reserveKid(actor, "video", 1, prompt) : null;
  if (kid && !slot) return refused(callId, args, { kind: "child", why: "daily_limit", line: CHILD_VIDEO_LIMIT_LINE });
  try {
    const job = await startVideoJob({
      ...(input.takeOf ? { takeOf: input.takeOf } : {}),
      ...(input.anotherOf ? { anotherOf: input.anotherOf } : {}),
      ...(input.retakeOf ? { retakeOf: input.retakeOf } : {}),
      actor,
      conversationId: state.conversationId,
      turnId: state.turnId,
      companionId: state.persona?.id ?? null,
      temporary,
      kind: image ? "animate" : "generate",
      prompt: subjectPrompt,
      ...(makeBrief ? { promptBrief: makeBrief, originalPrompt: prompt } : {}),
      sourceFileId,
      ...(resolvedSubjects.length ? { subjectIds: resolvedSubjects.map(({ subject }) => subject.id) } : {}),
      ...(productionId && shotId ? { productionId, shotId } : {}),
      endFileId,
      ...(loop ? { loop: true } : {}),
      ...(endAudience === "adult-only" || castAdult || resolvedSubjects.some(({ references }) => references.some((ref) => ref.audience === "adult-only")) ? { adultOnly: true } : {}),
      tier: maxMade ? "max" : jobTier("video", tierAsked.tier, choice.quality),
      ...(create ? { create } : {}),
      ...(input.adultOnly ? { adultOnly: true, ...(input.adultLock ? { adultLock: input.adultLock } : {}) } : {}),
      body: {
        prompt: kid ? forceCartoon(subjectPrompt) : withVideoVoices(withVideoRecipe(withVideoLook(plan.prompt, look), recipe), voices),
        ...(makeBrief && soundSentenceOf(makeBrief) ? { sound: soundSentenceOf(makeBrief)! } : {}),
        // A new seed for every clip (stored on the job); Another take rolls a different one.
        seed: typeof args.seed === "number" && Number.isInteger(args.seed) && args.seed > 0 && args.seed < 2_147_483_647 ? args.seed : Math.floor(Math.random() * 2_147_483_647),
        size,
        seconds,
        ...(maxMade ? { model: LTX25_MAX_MODEL } : ltx25 ? { model: LTX25_MODEL } : h3 ? { model: H3_MODEL } : {}),
        audience: endAudience === "adult-only" || castAdult || resolvedSubjects.some(({ references }) => references.some((ref) => ref.audience === "adult-only")) ? "adult" : stackAudienceFor(audience),
        ...(lane === "adult" ? {} : { model: videoModelForLane(lane) }),
        ...(image ? { image, image_source: imageSource } : {}),
        ...(identityImage ? { identity_image: identityImage, image_source: imageSource, identity_legacy_start: pickFor(true) !== null } : {}),
        ...(endImage ? { end_image: endImage } : {}),
        ...(args.anchor_to_shot_1 === true && anchorPath ? { anchor_to_shot_1: true, anchor_image_path: anchorPath } : {}),
        ...(input.filmShot && lane === "adult" ? { film_shot: input.filmShot } : {}),
        ...(makeBrief && lane !== "child" && lane !== "teen" && renderBriefOf(makeBrief) ? { brief_render: { render: renderBriefOf(makeBrief)!, ...(soundSentenceOf(makeBrief) ? { sound: soundSentenceOf(makeBrief)! } : {}) } } : {}),
        ...(adapters.length > 0 ? { loras: plan.loras } : {}),
        ...(plan.negative ? { negative_prompt: plan.negative } : {}),
        ...(kid ? { negative_prompt: CHILD_NEGATIVE_PROMPT } : {}),
      },
    });
    return outcomeOf({
      callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0,
      result: {
        reply: { text: `A ${seconds} second ${ltx25 ? "" : choice.quality === "detailed" ? "Detailed " : ""}video${ltx25 || h3 ? ", with sound," : ""} is being made from this description: ${prompt}. It takes ${etaWords(choice.quality, seconds, choice.maker)} and appears below your reply when it is ready. You have not seen it or heard it: do not describe how it looks or sounds. Tell the person in one short sentence that it is on its way and about how long it takes.${endFrameDropped ? " The ending picture is not supported on this video maker, so it was left out." : ""}${styleNote}${qualityNote}${maxWordsOnly}${lengthNote}${soundNote}${draftNote}` },
        data: { videoJobId: job.id },
        actions: [],
      },
    });
  } catch (error) {
    releaseKid(slot);
    if (error instanceof StackVideoError && error.code === "already_making") {
      return outcomeOf({ callId, packageId: GENERATE_VIDEO_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No new video was started. Say this to the person in your own words and keep its meaning: ${error.message}` }, data: { refused: "already_making" }, actions: [] } });
    }
    if (error instanceof StackVideoError && ["unreachable", "no_stack", "not_installed", "unsupported", "no_memory", "queue_full", "not_available_on_this_computer", "model_missing", "setup_failed"].includes(error.code)) {
      return failed(callId, args, error.code, "unavailable", plainVideoFailure(error));
    }
    return failed(callId, args, error instanceof StackVideoError ? error.code : "failed", "errored", plainVideoFailure(error));
  }
}
