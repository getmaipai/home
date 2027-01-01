import { STUDY_TOOL_ALLOW, studyModeActive } from "@/lib/childRest";
import { companionAreaOn } from "@/lib/companionsApp";
import type { PersonRow } from "@/types";
import { lookNowAllowed } from "@/lib/robotVision";
import { lookCameraAllowed } from "@/lib/perception/cameraSource";
import { whoIsThatAllowed } from "@/lib/perception/whoIsThatGate";
import { identifyThingAllowed } from "@/lib/identifyThing";
import { investigateScreenAllowed } from "@/lib/investigateScreenGate";
import type { Surface } from "@/lib/turnShared";
import type { SurfaceClass } from "@/lib/surfaceClass";
import type { AgeBand } from "@/lib/ageBand";
import { musicNewSongAllowed, musicOwnEditAllowed, musicsAllowed } from "@/lib/music/policy";
import { musicEngineReady, musicEngineReadyForMinor } from "@/lib/music/ready";
import { picturesAllowed } from "@/lib/pictures/policy";
import { pictureEngineReady } from "@/lib/pictures/ready";
import { listMediaOps } from "@/lib/mediaOps/registry";
import { videosAllowed } from "@/lib/videos/policy";
import { videoEngineReady } from "@/lib/videos/ready";
import { laneOf } from "@/lib/pictures/lane";
import { itemRefsIn } from "@/lib/items/tool";
import { writingFormatsAvailable } from "@/lib/writingFormats";
import { roleHealth } from "@/lib/roleHealth";
import { speakerAgeBand } from "@/lib/ageBand";
import { pictureIdsInConversation } from "@/lib/pictures/editTool";
import { answerImagesAllowed } from "@/lib/answerImages/turn";
import { toolCapLifted, withTurnToolGates, type MusicObjectGate } from "./budget";
import { isMusicObjectRef, musicObjectOf, type MusicObjectRef } from "@/lib/music/objects";
import type { TurnBudget } from "./contract";
import { houseAnyConnected } from "@/lib/house/connection";
import { peekHouseRegistries, warmHouseRegistries } from "@/lib/house/cache";
import { visibleHouseEntities } from "@/lib/house/tool";
import { houseBotForTurn, houseDeviceForTurn, houseOfferFor, botRoomFor } from "@/lib/house/deviceTurn";
import { botCameras } from "@/lib/perception/lookCameraWide";
import { peekFrigateCameras } from "@/lib/perception/frigateCameras";
import { effectivePermissions } from "@/lib/permissions";
import type { HouseArea, HouseEntity } from "@/lib/house/registry";
import { getHouseholdSettingValue } from "@/lib/settings";
import { calendarRoleOverrideFrom } from "@/lib/accounts/calendarEligibility";
import type { HouseBand } from "@/lib/house/access";
import { uptimeAllowed } from "@/lib/uptime/tool";
import { paperlessAllowed } from "@/lib/paperless/tool";
import { mealieAllowed } from "@/lib/mealie/tool";
import { mailAllowed } from "@/lib/accounts/mailTool";
import { calendarAllowed } from "@/lib/accounts/calendarTool";
import { codeAllowed } from "@/lib/coding/chatTool";
import { allowedHouseholdIds } from "@/lib/household";
import { browserAllowed } from "@/lib/stack/browserTool";
import { mayUseClipVoices } from "@/lib/access";
import { isDeviceConnected } from "@/lib/deviceCommands";
import { getDeviceState } from "@/lib/deviceStates";
import { isAdultRole, isChildBand, isTeenBand, isAdultBand } from "@/lib/audience";
import { canReadNotes } from "@/lib/notes/access";
import { NOTES_TOOL_IDS } from "@/lib/notes/tools";
import { hasRunningGuided } from "@/lib/guidedSessionStore";

export interface TurnToolGateInput {
  conversationId?: string;
  attachedCodeSessionId?: string | null;
  deviceId?: string;
  /** How many pictures came with this message. */
  imageCount?: number;
  budget: TurnBudget;
  actor: PersonRow;
  band: AgeBand;
  surface: Surface;
  surfaceClass: SurfaceClass;
  spoken: boolean;
  temporary: boolean;
  bare: boolean;
  ephemeral: boolean;
  text: string;
  hasPictureInConversation?: boolean;
  /** HOME-10: Try a phrase carries a skill draft, so `writing_format` is offered for it. */
  hasTrySkill?: boolean;
  /** A video is attached to this chat: the looking tool that reads a screen or camera cannot open it, so it is not offered. */
  hasVideoInConversation?: boolean;
  musicEditAvailable: () => boolean;
  /** VIDEO-CHAT-01: whether the chat already holds a finished video (left out: no). */
  videoEditAvailable?: () => boolean;
  /** REFVIDEO-01: this chat already holds a finished video made from reference sheets (the tool is then offered without new pictures). */
  referenceVideoAvailable?: () => boolean;
  /** MUSIC-STUDIO-EDIT: the newest band, album or song style card in the chat (left out: none). */
  musicObjectInThread?: () => MusicObjectRef | null;
}

const NOTES_INTENT_RE = /\b(?:note|notes|write\s+down|jot|journal|checklist|to-do\s+list|brain\s+dump|save\s+it|gratitude|maintenance\s+log|my\s+vault|remember\s+this)\b/i;

interface LatchedToolGates {
  pictureEngineReady: boolean;
  videoEngineReady: boolean;
  musicEngineReady: boolean;
  musicEditOk: boolean;
  videoEditOk: boolean;
  itemRefOk: boolean;
  musicBandOk: boolean;
  musicObject: MusicObjectRef | null;
}

const MAX_LATCHED_CONVERSATIONS = 500;
const conversationToolGateLatches = new Map<string, LatchedToolGates>();

export function __resetToolGateLatchForTests(): void {
  conversationToolGateLatches.clear();
}

export interface TurnToolGateResult {
  budget: TurnBudget;
  answerImagesOk: boolean;
  picturesOk: boolean;
  editPictureOk: boolean;
  editPictureOps: Awaited<ReturnType<typeof listMediaOps>>;
  editPictureIds: string[];
  videosOk: boolean;
  musicOk: boolean;
  musicEditOk: boolean;
  /** CONTENT-POLICY-04: a teen or child may start a song on this turn (`musicOk` stays false for them). */
  musicSongOk: boolean;
  /** CONTENT-POLICY-04: a teen or child may remake or vary a song of their own on this turn. */
  musicMinorEditOk: boolean;
  videoEditOk: boolean;
  videoFrameToPictureOk: boolean;
  filmOk: boolean;
  referenceVideoOk: boolean;
  itemRefOk: boolean;
  musicBandOk: boolean;
  /** The made-music object this turn follows: a gate value for the offers, and the object itself when one is named. */
  musicObject: MusicObjectGate;
  musicObjectRef: MusicObjectRef | null;
  /** WRITING-FORMATS-03: a written, non-bare turn and at least one installed format the person's role may use. */
  writingFormatOk: boolean;
  voiceoverOk: boolean;
  sceneOk: boolean;
  impressionOk: boolean;
  songNameOk: boolean;
  inspiredVoiceOk: boolean;
  houseOk: boolean;
  uptimeOk: boolean;
  paperlessOk: boolean;
  mealieOk: boolean;
  /** MAIL-READ-01: an allowed-role speaker (see mailRoleOverride) with a linked mail_read account, on a written turn. */
  mailOk: boolean;
  /** BROWSER-TOOL-01b: the `browser` offer gate (stack/browserTool.ts). */
  browserOk: boolean;
  assistantOk: boolean;
  /** CAL-TOOL-01: an allowed-role speaker (see calendarRoleOverride) with a linked calendar_read account, on a written turn. */
  calendarOk: boolean;
  /** PC-CHATCODE-01: whether the `code` tool is offered this turn. */
  codeOk: boolean;
  /** HOUSEHOLD-TOOLS-00: ids of the household service tools offered this turn. */
  householdIds: string[];
  houseContext?: { visible: HouseEntity[]; areas: HouseArea[]; bot?: boolean };
}

/** Calculates the conditional offers for a real turn and for its cache warm-up. */
export async function budgetWithTurnToolGates(input: TurnToolGateInput): Promise<TurnToolGateResult> {
  const result = await offeredToolGates(input);
  // HOME-05: study mode is a per-request narrowing of what the turn offers (a typed flag read from the person's settings, no prompt text, RULES rule 14).
  return safeGate(() => studyModeActive(input.actor)) ? narrowedToStudy(result) : result;
}

/** HOME-05: keep only the learning tools in the offer, and turn off every creation, house, account and look gate so the policy node refuses them too. */
export function narrowedToStudy(result: TurnToolGateResult): TurnToolGateResult {
  return {
    ...result,
    budget: { ...result.budget, tools_offered: result.budget.tools_offered.filter((id) => STUDY_TOOL_ALLOW.has(id)) },
    picturesOk: false, editPictureOk: false, videosOk: false, musicOk: false, musicEditOk: false, musicSongOk: false, musicMinorEditOk: false, videoEditOk: false,
    videoFrameToPictureOk: false, filmOk: false, referenceVideoOk: false, itemRefOk: false, musicBandOk: false, musicObject: null, musicObjectRef: null,
    writingFormatOk: false, voiceoverOk: false, sceneOk: false, impressionOk: false, songNameOk: false, inspiredVoiceOk: false, houseOk: false, uptimeOk: false,
    paperlessOk: false, mealieOk: false, mailOk: false, browserOk: false, assistantOk: false, calendarOk: false, codeOk: false, householdIds: [],
    houseContext: undefined,
  };
}

async function offeredToolGates(input: TurnToolGateInput): Promise<TurnToolGateResult> {
  const audience = { actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken };
  const answerImagesOk = safeGate(() => answerImagesAllowed({
    actor: input.actor,
    band: input.band,
    surfaceClass: input.surfaceClass,
    spoken: input.spoken,
    temporary: input.temporary,
    bare: input.bare,
    ephemeral: input.ephemeral,
  }));
  const pictureEligible = !input.bare && safeGate(() => picturesAllowed(audience));
  const videoEligible = !input.bare && safeGate(() => videosAllowed(audience));
  const musicEligible = !input.bare && safeGate(() => musicsAllowed(audience));
  // CONTENT-POLICY-04: a teen or child (or an adult on their turn) is offered the song tool, and only that, where the picture lane's switches allow a new
  // song; `musicEligible` above stays the adult's whole music set. The same function the composer and the route read (`musicNewSongAllowed`).
  const minorSongEligible = !input.bare && !musicEligible && safeGate(() => musicNewSongAllowed(audience));
  const minorEditEligible = minorSongEligible && safeGate(() => musicOwnEditAllowed(audience));
  const [pictureReadyNow, videoReadyNow, musicReadyNow] = await Promise.all([
    pictureEligible ? readiness(pictureEngineReady) : false,
    videoEligible ? readiness(() => videoEngineReady(laneOf(audience) === "adult")) : false,
    musicEligible ? readiness(musicEngineReady) : minorSongEligible ? readiness(musicEngineReadyForMinor) : false,
  ]);
  const latchKey = input.conversationId ? `${input.actor.id}\u0000${input.conversationId}` : undefined;
  const latch = latchKey ? getConversationLatch(latchKey) : null;
  const picturesOk = pictureEligible && (pictureReadyNow || latch?.pictureEngineReady === true);
  const editPictureOps = input.hasPictureInConversation === true && pictureEligible
    ? (await listMediaOps(input.actor, { input: "picture", includeHelpers: true })).filter((op) => op.enabled)
    : [];
  const editPictureOk = editPictureOps.length > 0;
  const editPictureIds = editPictureOk && input.conversationId ? pictureIdsInConversation(input.actor, input.conversationId, input.temporary || input.ephemeral) : [];
  const videosOk = videoEligible && (videoReadyNow || latch?.videoEngineReady === true);
  const musicOk = musicEligible && (musicReadyNow || latch?.musicEngineReady === true);
  // A minor is offered the song tool only on a fresh ready read (no latch from earlier in the conversation): a Stack rolled back since must not keep it on offer.
  const musicSongOk = minorSongEligible && musicReadyNow;
  if (latch) {
    latch.pictureEngineReady ||= pictureEligible && pictureReadyNow;
    latch.videoEngineReady ||= videoEligible && videoReadyNow;
    latch.musicEngineReady ||= musicEligible && musicReadyNow;
  }

  const musicEditPermission = musicOk && musicEligible;
  const musicEditAvailable = musicEditPermission && safeGate(input.musicEditAvailable);
  if (latch && musicEditAvailable) latch.musicEditOk = true;
  const musicEditOk = musicEditPermission && (musicEditAvailable || latch?.musicEditOk === true);
  // A minor's own edit: the same "the chat holds a song" test as an adult's; the tool itself refuses a song that is not the minor's own.
  const minorEditAvailable = musicSongOk && minorEditEligible && safeGate(input.musicEditAvailable);
  if (latch && minorEditAvailable) latch.musicEditOk = true;
  const musicMinorEditOk = musicSongOk && minorEditEligible && (minorEditAvailable || latch?.musicEditOk === true);

  // Adults only: a teen or child can make a clip but never edit one (makeVideoFor refuses them), so the tool is not offered to them.
  const videoEditPermission = videosOk && videoEligible && input.band === "adult";
  const videoEditAvailable = videoEditPermission && safeGate(input.videoEditAvailable ?? (() => false));
  if (latch && videoEditAvailable) latch.videoEditOk = true;
  const videoEditOk = videoEditPermission && (videoEditAvailable || latch?.videoEditOk === true);
  const videoFrameToPictureOk = videoEditOk && input.surfaceClass === "written" && input.surface === "chat" && !input.spoken && !input.temporary && !input.ephemeral;
  const filmOk = !input.bare && input.actor.role !== "guest" && input.band === "adult" && input.surfaceClass === "written" && input.surface === "chat" && videosOk;

  const itemRefPermission = !input.bare && input.actor.role !== "guest" && input.band !== "child" && input.surfaceClass === "written";
  // MUSIC-LIKE-01: a song reference (maipai://audio/track/...) offers `make_band` and nothing else; every other reference offers
  // `read_item`. The two never share a turn, so the sixteen-tool worst case holds (a message with both kinds offers read_item only).
  const refsInMessage = itemRefPermission ? (() => { try { return itemRefsIn(input.text); } catch { return []; } })() : [];
  // MUSIC-STUDIO-EDIT: a reference to a made band, album or song style is a music object like a song. The newest object wins: the
  // message's own reference, then the newest card in the thread, then what the chat followed before. One object, one set of tools.
  const objectRefs = refsInMessage.filter(isMusicObjectRef);
  const otherRefInMessage = refsInMessage.some((ref) => !isMusicObjectRef(ref));
  const refObject = otherRefInMessage ? null : (() => { const picked = objectRefs.find((ref) => ref.kind !== "track") ?? objectRefs[0]; return picked ? musicObjectOf(picked) : null; })();
  if (latch && otherRefInMessage) latch.itemRefOk = true;
  const itemRefOk = itemRefPermission && (otherRefInMessage || latch?.itemRefOk === true);
  const objectAllowed = itemRefPermission && musicOk && !itemRefOk;
  const threadObject = objectAllowed && !refObject ? (() => { try { return input.musicObjectInThread?.() ?? null; } catch { return null; } })() : null;
  const musicObjectRef = objectAllowed ? (refObject ?? threadObject ?? latch?.musicObject ?? null) : null;
  if (latch && objectAllowed && musicObjectRef) { latch.musicObject = musicObjectRef; if (musicObjectRef.kind === "track") latch.musicBandOk = true; }
  const musicBandOk = objectAllowed && musicObjectRef?.kind === "track";
  const musicObject: MusicObjectGate = !objectAllowed ? null : (musicObjectRef?.kind ?? "none");
  const writingFormatOk = !input.bare && input.surfaceClass === "written" && safeGate(() => writingFormatsAvailable(input.actor, input.hasTrySkill === true));
  const voiceoverOk = !input.bare && !input.spoken && input.surfaceClass === "written" && speakerAgeBand(input.actor, new Date()) === "adult" && input.actor.role !== "guest" && (await readiness(async () => (await roleHealth("voice")).availability === "ready"));
  const sceneOk = !input.bare && input.actor.role !== "guest" && (input.spoken || input.surfaceClass !== "written" || input.budget.rounds > 0);
  // IMPRESSION-02: the companion turn path has one impression tool for chat and robot alike (a synth lends its voice, or the companion imitates the manner only).
  const impressionOk = !input.bare && !input.temporary && (input.surface === "chat" || input.surface === "robot") && input.actor.role !== "guest" && safeGate(() => companionAreaOn(input.actor));
  const robotState = input.surface === "robot" && input.deviceId ? getDeviceState(input.deviceId) : null;
  const songNameOk = sceneOk && input.surface === "robot" && !!input.deviceId && isDeviceConnected(input.deviceId) && !!robotState?.reachable && !robotState.muted;
  // ROBOT-LOOK-NOW-01: only a turn on a robot that has its camera on can look.
  const lookNowOk = !input.bare && input.surface === "robot" && !!input.deviceId && safeGate(() => lookNowAllowed(input.deviceId!));
  // PERCEPT-WIRED: an adult on a home that added at least one camera may look through it.
  // SHB-04: on a bot that holds its own lists, the look is offered when the bot was given a camera, whoever speaks.
  const lookBot = safeGate(() => !!houseBotForTurn({ surface: input.surface, deviceId: input.deviceId })) ? houseBotForTurn({ surface: input.surface, deviceId: input.deviceId }) : null;
  const lookCameraOk = !input.bare && safeGate(() => (lookBot ? botCameras(lookBot, {}, peekFrigateCameras()).length > 0 : lookCameraAllowed(input.actor, input.band)));
  const investigateOk = !input.bare && input.hasVideoInConversation !== true && safeGate(() => investigateScreenAllowed(input.actor, input.band, input.hasPictureInConversation === true, lookNowOk));
  const identifyThingOk = !input.bare && safeGate(() => identifyThingAllowed(input.actor, input.band, input.hasPictureInConversation === true));
  const whoIsThatOk = !input.bare && safeGate(() => whoIsThatAllowed(input.actor, input.band, input.hasPictureInConversation === true));
  const inspiredVoiceOk = !input.bare && !input.spoken && input.surface === "chat" && input.surfaceClass === "written" && mayUseClipVoices(input.actor);
  let houseContext: { visible: HouseEntity[]; areas: HouseArea[]; bot?: boolean; room?: string | null } | undefined;
  // SHB-14: the list is used at any age here. It used to read as missing after two idle minutes, so the first request after a
  // quiet spell (every request, on a robot) got no house tool and the model answered that it could not find the device.
  const registry = peekHouseRegistries(true);
  const houseMode = getHouseholdSettingValue("tools.house.mode");
  // SHB-02 rule 0: on a robot turn the house tool follows the bot's own lists, whoever speaks.
  const houseDevice = houseDeviceForTurn({ surface: input.surface, deviceId: input.deviceId });
  const houseOffer = houseOfferFor({ bare: !!input.bare, spoken: input.spoken, surfaceClass: input.surfaceClass, surface: input.surface, role: input.actor.role, houseMode: String(houseMode ?? ""), device: houseDevice });
  let houseOk = houseOffer !== "none";
  if (houseOk && houseAnyConnected()) {
    if (registry) {
      const band = (isChildBand(input.band) || isTeenBand(input.band) ? input.band : "adult") as HouseBand;
      const visible = visibleHouseEntities({ actor: { id: input.actor.id, role: input.actor.role as import("@/lib/house/access").HouseActor["role"], band }, permissions: effectivePermissions(input.actor.id), entities: registry.entities, device: houseOffer === "bot" ? houseDevice : null });
      houseOk = visible.length > 0;
      if (houseOk) houseContext = { visible, areas: registry.areas, ...(houseOffer === "bot" ? { bot: true, room: safeGate(() => !!botRoomFor(input.deviceId).get()) ? botRoomFor(input.deviceId).get() : null } : {}) };
    } else { warmHouseRegistries(); houseOk = false; }
  } else houseOk = false;
  const uptimeOk = safeGate(() => uptimeAllowed({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare }));
  const paperlessOk = safeGate(() => paperlessAllowed({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare }));
  const mealieOk = safeGate(() => mealieAllowed({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare }));
  const mailOk = safeGate(() => mailAllowed({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare }, { roleAllowed: mailRoleOverride }));
  const browserOk = safeGate(() => browserAllowed({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare }, { minorsAllowed: browserMinorsOverride }));
  const calendarOk = safeGate(() => calendarAllowed({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare }, { roleAllowed: calendarRoleOverride }));
  const codeOk = safeGate(() => codeAllowed({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare, temporary: input.temporary || input.ephemeral === true, attachedSessionId: input.attachedCodeSessionId }));
  const householdIds = allowedHouseholdIds({ actor: input.actor, band: input.band, surface: input.surface, surfaceClass: input.surfaceClass, spoken: input.spoken, bare: input.bare, temporary: input.temporary || input.ephemeral === true });
  // TOOL-OFFER-VOICEOVER-01: `voiceover` is offered by structure alone (an adult, written, non-guest turn with the voice engine ready); the
  // person's wording is never read (rule 1). budget.ts keeps it past the sixteen-tool cap.
  // REFVIDEO-01: a short video from the person's pictures: the film floor (adult, own written chat screen, video on) and pictures attached, or an earlier video of this chat made from sheets.
  const referenceVideoOk = filmOk && ((input.imageCount ?? 0) > 0 || safeGate(input.referenceVideoAvailable ?? (() => false)));
  // CHAT-ASSIST-01: an identified adult on their own chat, never temporary (input.bare), never a robot or shared surface.
  const assistantOk = !input.bare && !input.temporary && isAdultBand(input.band) && isAdultRole(input.actor.role) && input.surface === "chat";
  // PERCEPT-54: by structure alone (rule 1: the person's wording is never read): a non-bare turn that is not a child's. The tool answers only about the companion itself.
  const selfKnowledgeOk = !input.bare && !isChildBand(input.band);
  const notesOk = !isChildBand(input.band) && safeGate(() => canReadNotes({ id: input.actor.id, role: input.actor.role })) && NOTES_INTENT_RE.test(input.text);
  // HOME-07: any age band, by structure only: a guided session is running in this chat (its step text still goes through the same reply checks).
  const guidedOk = !input.bare && !input.temporary && input.conversationId !== undefined && safeGate(() => hasRunningGuided(input.actor.id, input.conversationId));
  const gated = withTurnToolGates(input.budget, answerImagesOk, picturesOk, videosOk, musicOk, musicEditOk, itemRefOk, musicBandOk, videoEditOk, musicObject, writingFormatOk, editPictureOk, voiceoverOk, filmOk, houseOk, uptimeOk, inspiredVoiceOk, referenceVideoOk, sceneOk, songNameOk, impressionOk, videoFrameToPictureOk, musicSongOk, musicMinorEditOk, mailOk, browserOk, calendarOk, householdIds, codeOk, lookNowOk, assistantOk, lookCameraOk, whoIsThatOk, identifyThingOk, investigateOk, selfKnowledgeOk, { paperlessOk, mealieOk, notesOk, guidedOk }, { hasPicture: input.hasPictureInConversation === true || (input.imageCount ?? 0) > 0, songReference: musicBandOk, musicInConversation: musicEditOk || musicObjectRef !== null });
  // FILM-ROUTING-02: one clip starts from one picture and refuses several (found 2026-11-12: the model kept choosing it for a commercial from four
  // photos). With several pictures attached and the film tool on offer, the single-clip tool is not offered, so the film tool is the video tool.
  const severalPictures = (input.imageCount ?? 0) > 1 && filmOk;
  const trimmed = severalPictures ? { ...gated, tools_offered: gated.tools_offered.filter((id) => id !== "generate_video") } : gated;
  const offered = input.hasVideoInConversation === true && identifyThingOk ? { ...trimmed, tools_offered: withVideoLooker(trimmed.tools_offered, (trimmed.max_tools ?? 0) === 0 || !toolCapLifted() ? trimmed.max_tools ?? 0 : Number.POSITIVE_INFINITY) } : trimmed;
  return {
    budget: offered,
    writingFormatOk,
    voiceoverOk,
    sceneOk,
    impressionOk,
    songNameOk,
    inspiredVoiceOk,
    houseOk,
    uptimeOk,
    paperlessOk,
    mealieOk,
    mailOk,
    browserOk,
    assistantOk,
    calendarOk,
    codeOk,
    householdIds,
    ...(houseContext ? { houseContext } : {}),
    answerImagesOk,
    picturesOk,
    editPictureOk,
    editPictureOps,
    editPictureIds,
    videosOk,
    musicOk,
    musicEditOk,
    musicSongOk,
    musicMinorEditOk,
    videoEditOk,
    videoFrameToPictureOk,
    filmOk,
    referenceVideoOk,
    itemRefOk,
    musicBandOk,
    musicObject,
    musicObjectRef,
  };
}

/** MAIL-READ-01: the household's `tools.mail.roles` setting as a per-role override for mailAllowed: unset or
 * "adults" defers to the table default; "adults_and_teens" adds teens; "everyone_known" adds teens and children.
 * Guests and unknown speakers are never allowed (mailAllowed enforces that). */
export function mailRoleOverride(role: string): boolean | undefined {
  const value = getHouseholdSettingValue("tools.mail.roles");
  if (value === "adults_and_teens") return isTeenBand(role) ? true : undefined;
  if (value === "everyone_known") return isTeenBand(role) || isChildBand(role) ? true : undefined;
  return undefined;
}

/** CAL-TOOL-01: the household's `tools.calendar.roles` setting as a per-role override for calendarAllowed: unset or
 * "adults" defers to the table default; "adults_and_teens" adds teens; "everyone_known" adds teens and children.
 * Guests and unknown speakers are never allowed (calendarAllowed enforces that). */
export function calendarRoleOverride(role: string): boolean | undefined {
  return calendarRoleOverrideFrom(getHouseholdSettingValue("tools.calendar.roles"), role);
}

/** BROWSER-TOOL-01b: the household's `tools.browser.roles` setting as the minors dep for browserAllowed: a teen band
 * may use the browser when the setting opens it to teens or everyone known; children keep their own check inside the gate. */
export function browserMinorsOverride(): boolean {
  const value = getHouseholdSettingValue("tools.browser.roles");
  return value === "adults_and_teens" || value === "everyone_known";
}

function getConversationLatch(conversationId: string): LatchedToolGates {
  let latch = conversationToolGateLatches.get(conversationId);
  if (latch) {
    // Keep recently used conversations resident when the bounded map is full.
    conversationToolGateLatches.delete(conversationId);
    conversationToolGateLatches.set(conversationId, latch);
    return latch;
  }
  latch = { pictureEngineReady: false, videoEngineReady: false, musicEngineReady: false, musicEditOk: false, videoEditOk: false, itemRefOk: false, musicBandOk: false, musicObject: null };
  conversationToolGateLatches.set(conversationId, latch);
  if (conversationToolGateLatches.size > MAX_LATCHED_CONVERSATIONS) {
    const oldest = conversationToolGateLatches.keys().next().value;
    if (oldest !== undefined) conversationToolGateLatches.delete(oldest);
  }
  return latch;
}

function safeGate(gate: () => boolean): boolean {
  try {
    return gate();
  } catch {
    return false;
  }
}

async function readiness(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check();
  } catch {
    return false;
  }
}

/** A video can only be looked at through `identify_thing`, so a full tool set must not be what drops it: the film maker, then the last tool, gives way. */
export function withVideoLooker(ids: string[], cap: number): string[] {
  if (ids.includes("identify_thing") || cap < 1) return ids;
  const kept = ids.length < cap ? ids : ids.includes("make_film") ? ids.filter((id) => id !== "make_film") : ids.slice(0, cap - 1);
  return [...kept, "identify_thing"];
}
