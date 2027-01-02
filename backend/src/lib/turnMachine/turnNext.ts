import { takeCodeFromRobotWords } from "@/lib/house/voiceTurn";
import { turnLevelFor } from "@/lib/turnMachine/turnLevel";
import { isMateriallyUnchanged } from "@/lib/schedules/unchangedGate";
import { isAdultBand, isGuestRole } from "@/lib/audience";
import { tookMediaTurn } from "@/lib/perception/mediaDialogue";
import { quietHours } from "@/lib/notifications";
import { cueMayFire, turnCueFor } from "@/lib/companionCue";
import { shorterAfterCutIns } from "@/lib/interruptedReply";
import { askBackIgnored } from "@/lib/askBackFatigue";
import { getHouseholdSettingValue } from "@/lib/settings";
import { hasVideoInChat } from "@/lib/identifyThing";
import { getConversationTaint } from "@/lib/accounts/taintConversation";
import { invalidateSentUserMessages } from "../sentUserMessages";
import { db } from "@/db";
import { conversationTurns, conversations } from "@/db/schema";
import { eq } from "drizzle-orm";
import { answerStyleFor, budgetForStyle, releaseDeepRun } from "./research";
import { SPOKEN_IDLE_NEW_CONVERSATION_MS } from "@/lib/conversationHistory";
import { isLookupPackage } from "@/lib/ruleNames";
import { conversationHasMusic } from "@/lib/music/jobs";
import { latestPictureId } from "@/lib/pictures/editTool";
import { threadMusicObject } from "@/lib/music/objects";
import { conversationHasVideo } from "@/lib/videos/jobs";
import { conversationHasReferenceVideo } from "@/lib/videos/referenceVideo";
import { pageContextForTurn } from "@/lib/pageContext";
import { cleanReplyLinks } from "./replyLinks";
// U2b/c (docs/plans/turn-machine-state-record-2026-09-22.md, "Files"):
// the entry `routes/turn.ts` calls, with the same TurnStreamResult shape
// runTurnStream() already returns (the old engine file, imported here, never
// redefined - "one definition, one place"). the old engine file is not edited
// by U2.
//
// runTurnNext() (U2's own build) always resolves through TurnStreamResult's
// "immediate" variant - `backend/scripts/bench/replay.ts`'s scorer and
// routes/turn.ts's own blocking POST / route both want the whole reply
// at once, never a live stream. STREAM-NEXT-01 (below, this file's own
// runTurnNextStream()) is the "stream" variant a live client actually
// needs: routes/turn.ts's `/stream` route calls it.
import { turnTotalWaitMs } from "./deadline";
import { checkReleasedSpecifics } from "@/lib/specificsCheck/hook";
import { createActor, waitFor, type ActorRefFrom } from "xstate";
import type { Surface, TurnFailure, SpeakerEvidence, PresentPerson, TurnStreamResult, StreamOutcome, DocumentTurnAttachment } from "@/lib/turnShared";
import type { TurnErrorDetail, TurnValue } from "@/wire";
import { turnErrorDetailFrom } from "@/lib/turnErrorDetail";
import { attachDocuments } from "./documents";
import { hasNormalVoiceTag, hasWhisperTag, stripCueTags, stripWhisperTags } from "@/lib/voiceCues";
import { markWhisperTurn, isWhisperMode, noteWhisperTag } from "@/lib/whisperTurns";
import { getDeviceById } from "@/lib/devices";
import { voiceForSpeech, companionOwnVoice } from "@/lib/voiceForSpeech";
import { NO_EVIDENCE, heardMemoryRefusal, noteHeardMemory, type HeardMemoryDecision } from "@/lib/heardMemoryGate";
import { validateTurnInput, validateContinuationInput, BareModeForbidden, loadAllManifests, commandOpeners, computedPatternMatch, StreamSafetyRefusal, StreamUnavailable, CRISIS_RESOURCES_TEXT, crisisSupportFor, deriveCrisisResources, judgeStatusAtInsert, variedConstantReply, speechTextFor } from "@/lib/turnShared";
import { acquireTurnLease, type TurnLease } from "@/lib/turnActivity";
import { trackChatTurn } from "@/lib/jobs/householdQueue";
import { trackFamilyTurn, trackVoiceTurn } from "@/lib/familyActivity";
import type { PersonRow } from "@/lib/memoryIngestion";
import { resolveOrCreateConversation, resolveSupersedes, getPendingAsk, setPendingAsk, takePendingAsk, logTurn, appendTemporaryTurn, insertProvisionalTurn, isTemporaryConversation, type PendingAsk } from "@/lib/conversationHistory";
import { cardAnswerState } from "@/lib/cardAnswerState";
import { mergeCardEdit } from "@/lib/cardEdit";
import { cardEditableFields } from "@/lib/cardEditableFields";
import { editSummary } from "@/lib/editSummary";
import { classifyTurnSignal } from "@/lib/turnSignal";
import { speakerIsAnonymous, turnAgeBand } from "./speaker";
import { ASK_FORM_TTL_MS, ASK_SUBMITTED_LINE, RESUMED_ASK_CALL_PREFIX, validateAskValues } from "@/lib/askForm";
import { carriesCrisisSignal } from "@/lib/safety";
import { answerFromHelperThread, HELPER_ANSWER_ACK } from "@/lib/helperThread";
import { resolvePersona, adaptPersonaToBand, DEFAULT_PERSONA, personaFromManifest, type Persona } from "@/lib/persona";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { loadManifestOnly } from "@/lib/plugins";
import { getHouseholdCompanion, householdCompanionAuthorId } from "@/lib/householdCompanions";
import { companionAreaOn, mayUseCompanion } from "@/lib/companionsApp";
import { ROBOT_GUISE_KEY, companionFits, companionLayersOf, noteRobotTurnBand, robotControlsOf, robotCompanionOf } from "@/lib/robotCompanion";
import { noteRobotTurn } from "@/lib/attentiveListening";
import { synthById, maySeeSynth, synthFloor } from "@/lib/synths";
import { FAMILY_REPLY, REAL_PERSON_REPLY, asksToStopImpression, stopImpression, declinedImpressionReply, currentImpression, styleImpressionBrief, synthImpressionBrief } from "@/lib/impressionState";
import { canHaveTemporaryChat, isOwnerOrAdmin } from "@/lib/access";
import { speakerAgeBand } from "@/lib/ageBand";
import { personalityFieldsFromSave } from "@/lib/companionPersonality";
import { takeTryDraftMessage } from "@/lib/companionTryDraft";
import { mayWriteSkills } from "@/lib/runtimeSkills";
import { sourcesForChild, structuredPartForBand } from "@/lib/childLinks";
import { FAILURE_COPY } from "@/lib/failureCopy";
import { pickStatusPhrase } from "@/lib/statusPhrases";
import { getPersonSettingValue, getDeviceSettingValue, setValue } from "@/lib/settings";
import { planFor, countWords } from "@/lib/register";
import { isWrittenAdultTurn, surfaceClassOf } from "@/lib/surfaceClass";
import { getTranslationMode } from "@/lib/translationMode";
import { companionLanguageLine } from "@/lib/companionLanguage";
import { languageLineFor, replyLanguageLineFor, translationLineFor } from "@/lib/turnMachine/languageLine";
import { learningLine } from "@/lib/learning/fastLoop";
import { mentionLookupPrompt, scheduleMentionLookup } from "@/lib/learning/mentionLookup";
import { liveSelfKnowledgeLine } from "@/lib/selfKnowledgeLive";
import { whisperLineFor } from "@/lib/turnMachine/whisperLine";
import { AFFIRMATIVE_RE } from "@/lib/consentVocab";
import { newConversationTurnId } from "@/lib/id";
import { buildTurnStats } from "@/lib/turnStats";
import { contextToMessages } from "./messages";
import { robotPrefixOptions } from "@/lib/robotBody";
import { topicBlockForTurn } from "@/lib/topicPrompt";
import { resolveLocale } from "@/lib/locale";
import type { ContextSegmentKey } from "@/wire";
import { structuredPartForOutcomes, artifactForOutcomes, projectForOutcomes, pictureForOutcomes, videoForOutcomes, filmForOutcomes, musicForOutcomes, codeSessionForOutcomes } from "@/lib/composer";
import { emptyTimings, outcomeOf, sensitiveAllowed } from "@/lib/turnContext";
import { getActiveChatEngineIdentity, stackRefusal } from "@/lib/stackEngine";
import { getOfferedVoices, voiceMatchesLanguage } from "@/lib/voiceResolve";
import { nudgeChatEngineRecovery } from "@/lib/llmSupervisor";
import { roleHealth } from "@/lib/roleHealth";
import { START_PROJECT_TOOL_ID } from "@/lib/projects/tool";
import { postProjectResult } from "@/lib/projects/post";
import { StatusChannel } from "@/lib/statusChannel";
import { scheduleSummaryRefresh } from "@/lib/summaryRefresh";
import { scheduleConversationTitle } from "@/lib/conversationTitle";
import { StreamGate, gateGrainFor } from "./nodes/outputGate";
import { resolveTurnBudgetAndEngineModel, toolsOfferedStat } from "./budget";
import { browserToolsFor } from "@/lib/stack/browserTool";
import { captureDecisionFor, runCaptureDecision } from "@/lib/notes/captureTurn";
import { cancelCaptureSession } from "@/lib/notes/captureSession";
import { safetyNode } from "./nodes/safety";
import type { CaptureDecision } from "@/lib/notes/captureSession";
import { quietTimeReply } from "@/lib/childRest";
import { budgetWithTurnToolGates, calendarRoleOverride, mailRoleOverride } from "./toolGates";
import { capabilityNote, hasAccountGap, type ReadyDeps, type ReadyInput } from "@/lib/accounts/integrationReady";
import { INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY } from "@/settings/integrationsUndoKeys";
import { turnMachine } from "./machine";
import type { TraceRecorder } from "./trace";
import type { TurnState, ActionProposal, TurnBudget } from "./contract";
import type { Source } from "@maipai/spec/gen/ts/source.js";
import { NOT_AVAILABLE_LINE, PARENT_REQUIRED_LINE } from "./nodes/answer";
import { AnswerImagePlacer, SHOW_IMAGES_TOOL_ID, settleAnswerBlocks, settleAnswerImages, startAnswerImages } from "@/lib/answerImages/turn";
import { reAskForShowImages, toolSpecFor } from "./nodes/model";
import { laneOfPerson } from "@/lib/pictures/laneGate";
import { answerRobotOffer } from "@/lib/robotOffers";
import { decidePendingAsk } from "@/lib/gate/pendingAskMigration";
import { recordToolAudit } from "@/lib/toolAudit";
import { listOwnToolAudit } from "@/lib/toolAudit";
import { approvalHistory } from "@/lib/approvalHistory";
import { unchangedStreak } from "@/lib/unchangedStreak";
import { offerDue } from "@/lib/offerDue";
import { mandatoryConfirm } from "@/lib/mandatoryConfirm";
import { offerAllowedAgain } from "@/lib/offerAllowedAgain";
import { declinedOfferAt, declineOffer } from "@/lib/approvalOfferStore";
import { parsePlainRules, plainRuleDecision } from "@/lib/plainRuleDecision";
import { recordAskAnswer } from "@/lib/accounts/denyMemo";
import { mayRetain } from "@/lib/gate/retention";
import { readLook } from "@/lib/companionLook";
import { trimClosers } from "@/lib/guards";
import { companionVoiceVersion, portraitPath, retainCompanionPortrait } from "@/lib/companionPortrait";
import type { GateDecision } from "@/lib/gate/types";
// Last on purpose: composerHint reaches the composer modes, which reach the app and page catalogs; imported earlier it reorders module loading.
import { fetchedSkill, pickedSkillFor } from "@/lib/writingFormats";
import { composerHintAllowed, resolveComposerHint } from "@/lib/composerHint";
import { getScene } from "@/lib/scene";
import { countTokens } from "@/lib/tokenCount";
import { consumeVoiceMatchVerdict, voiceMatchSessionKey } from "@/lib/voiceMatchVerdict";
import { takeVoiceTone } from "@/lib/voiceToneHeard";

export interface RunTurnNextOpts {
  /** A durable background task's recorded companion, used for its conversation. */
  backgroundCompanionId?: string | null;
  voiceMatchSessionId?: string;
  robotName?: string;
  /** HOME-12 translation mode: the validated `reply_language` tag of this request. */
  replyLanguage?: string;
  deviceId?: string;
  /** FAMILY-CAL-01: set for any paired device's session, robot or not. */
  pairedDevice?: boolean;
  replyVoiceId?: string;
  conversationId?: string;
  pageContext?: unknown;
  /** COMPOSER-04: the chat composer's mode hint (spec TurnComposer), read on a written chat turn only. */
  composer?: unknown;
  /** PREP-42: the person's local-coder pick (level and permission), used only for a coding session start. */
  codePick?: import("@/lib/coding/toolSpec").CodePick;
  /** A skill the person picked by name in the composer, read on a written chat turn only. */
  skillId?: string;
  mentionCompanionId?: string;
  /** CREATOR-05: cast ids from the composer's structured `@` mentions, checked by the route against the viewer's cast list. */
  castMentions?: string[];
  tryCompanionId?: string;
  /** COMP-10: unsaved personality edits tried in a temporary chat; only with tryCompanionId, never stored. */
  tryDraft?: import("@/lib/companionPersonality").PersonalitySaveBody;
  /** HOME-10: a skill being written, tried on one phrase in a temporary chat; offered through `writing_format` for this turn and never stored. */
  trySkill?: import("@/lib/runtimeSkills").TrySkill;
  turnId?: string;
  images?: import("@/wire").ChatImagePart[];
  audio?: import("@/wire").ChatAudioPart[];
  temporary?: boolean;
  signal?: AbortSignal;
  /** STT-SMARTTURN-01: a speculative run; storage and tool execution wait on `confirmed` (false means discard, store nothing). */
  speculation?: { confirmed: Promise<boolean> };
  // APPROVE-CARD-01: a tapped approve/deny card, from POST /api/turn or
  // /api/turn/stream's own additive `ask_answer` field - resumesAsk()'s
  // own doc comment has the full matching rule. Absent for every typed
  // or spoken turn, exactly as today.
  ask_answer?: { turn_id: string; approved: boolean; edit?: Record<string, string | number> } | { turn_id: string; values: Record<string, string | number | boolean | null> } | { offer_id: string; approved: boolean };
  // THIN-0D: the robot body's own speaker_evidence and present list,
  // from POST /api/turn and /api/turn/stream (routes/turn.ts passes them
  // for the robot surface only). Absent means the body said nothing, and
  // a robot turn without evidence naming the signed-in person is anonymous.
  speakerEvidence?: SpeakerEvidence | null;
  present?: readonly PresentPerson[] | null;
  /** The memory rule's verdict for a line a bot heard (lib/heardMemoryGate.ts). A robot turn without one saves nothing. */
  heardMemory?: HeardMemoryDecision;
  // U4/RESP-01 point 1: additive, forces the spoken register for a
  // dictated chat turn - unwired to any client today (no dictation
  // marker exists yet), plumbed and tested ahead of a real caller.
  spoken?: boolean;
  // PLACE-WEATHER-01: this request's coordinates for a Current location weather
  // answer; held in memory for the turn, never persisted or logged.
  currentLocation?: { lat: number; lon: number; area?: string | null };
  // THINK-DEFAULT-01 (dev.md "U6 rerun ruling" (b) 1): mirrors the old
  // path's own RunTurnOpts.thinking exactly - the person's per-turn
  // toggle (routes/turn.ts's `dropReasoning ? false : body.thinking`,
  // the same REASONING-03 belt-and-braces for a minor or a non-chat
  // surface). Absent or false keeps the budget's own default
  // (thinking_budget_tokens, 0 on every real budget); true substitutes
  // thinking_budget_tokens_toggled for this turn only.
  thinking?: boolean;
  /** PREP-52: the level this message asked for; it runs only where thinking is allowed and the person may use it. */
  level?: "boost" | "max";
  model?: string;
  // THIN-7C (ADMIN-COMPARE-01 b): the bare-mode bypass, chat surface only.
  // routes/turn.ts checks owner/admin and adult first (a clean 403); beginTurn()
  // asserts both again and throws BareModeForbidden, the structural backstop.
  bare?: boolean;
  // THIN-7C: the document attachments from POST /api/turn/stream (a typed chat
  // turn). Their text reaches the model and the safety check with the message;
  // the stored message stays what the person typed. A bad document throws
  // DocumentAttachmentError (a clean 400 at the route) before anything is
  // written; a temporary chat takes none.
  documentAttachments?: readonly DocumentTurnAttachment[];
  // THIN-7C (getmaipai/home#60, #88): the id of the turn an edited-and-resent
  // message replaces. An id that is not a turn of this conversation is dropped
  // by resolveSupersedes(), never trusted.
  supersedes?: string;
  // THIN-7C: the continuation of an answer that stopped short (routes/turn.ts's
  // continuation_of and continuation_text). An empty or oversized partial is a
  // 400 before anything runs.
  continuation?: { fromTurnId?: string; assistantText: string };
  // THIN-7C (getmaipai/home#91): routes/turn.ts passes this only for the Home
  // card's exact fixed question (isFixedHomeCardQuery()); it is never trusted
  // for any other text.
  ephemeral?: boolean;
  // ACT-POLICY-ALLOWLIST-01: an unattended (scheduled or background) turn; rides onto TurnState.background so the policy node refuses every tool that is not on the read list or granted.
  /** `readonlyBrief` is set only by the morning note (MN1): mail and calendar reads, nothing else. No route or client can set it. */
  background?: { grants: () => readonly string[]; readonlyBrief?: boolean; scheduledPreviousResult?: string; /** TASK-05: the scheduled task this run belongs to, so a grant given to it can clear a write step. */ taskId?: string };
  /** A message from outside the home (docs/plans/inbound-telegram-wiring-2026-12-16.md). Only the receiver sets it; no route can. */
  inbound?: boolean;
}

/** A typed refusal of a pending approval: the whole message is no, nope or nah, optionally followed by thanks, thank you, don't or stop, with
 * trailing punctuation. Anything longer goes to the model with the approval in context. Text never approves; only a tap does. */
const DENIED_REPLY = "Okay, I won't. Nothing was done.";

export function isTypedRefusal(text: string): boolean {
  // rule: approval.typed_no (docs/plans/turn-rule-literals-2026-12-24.md)
  return /^(?:no|nope|nah)(?:[,\s]+(?:thanks|thank you|don'?t|stop))?[\s.!]*$/i.test(text.trim());
}

/** OPS-08: the model id the engine itself reported for this turn (its identity header), or undefined when it reported none or the value
 * looks like a file path. Never the configured id, never a path, never an empty string. */
export function reportedServedModel(id: string | undefined): string | undefined {
  const value = id?.trim();
  if (!value || value.length > 200) return undefined;
  const driveLetter = value.charAt(1) === ":" && value.charAt(0).toLowerCase() !== value.charAt(0).toUpperCase();
  const hasSpace = [...value].some((ch) => ch.trim() === "");
  if ("/~\\".includes(value.charAt(0)) || driveLetter || value.includes("..") || hasSpace) return undefined;
  return value;
}

function buildTurnValue(state: TurnState, startedAt: number, source: TurnValue["source"], text: string, speech?: string, reasoning?: string, sources?: Source[], contextSegments?: Partial<Record<ContextSegmentKey, number>>, language?: string): TurnValue {
  // RESEARCH-TIER-01: which answer style this reply came from (the picker is never switched for the person; this only records it).
  const servedModel = reportedServedModel(state.servedModelId);
  const stats = { ...buildTurnStats(state.generations, emptyTimings(), startedAt, Date.now(), getActiveChatEngineIdentity(), state.budget.thinking_budget_tokens > 0, state.budget.context_window_tokens, contextSegments), ...(state.answerStyle ? { answer_style: state.answerStyle } : {}), ...(source === "model" && servedModel ? { served_model: servedModel } : {}) };
  // A live acceptance run (U2d) caught this omitting plugin_id/
  // command_id/sources entirely - the old engine file's own equivalent
  // builder always carries the package id that ran (plugin_id for a
  // model-proposed tool, command_id for a household command) and any
  // sources, and the bench's own scorer reads exactly these two
  // fields (driven.value?.plugin_id, driven.value?.sources) before it
  // ever falls back to a stored row. Without them every tool/command/
  // source-bearing check failed on the new path, live, even for a
  // turn that ran the right package - a real bug, not a scoring gap.
  const lastOutcome = state.outcomes.at(-1);
  const packageId = source === "plugin" || source === "command" ? lastOutcome?.packageId : undefined;
  // A code review caught this always deriving crisis_resources from
  // state.crisis alone - the INPUT-side check computed before generation
  // ever runs. A streamed turn's own StreamGate can carry a flagged-but-
  // never-refused OUTPUT-side result (a self_harm mention in the
  // model's own words, CHAT-02's "offer, never block": it flags and
  // notifies but never refuses), the identical gap a review once found
  // on the old path's own runTurnStream() ("always used prepared.
  // crisisResources even when outputSafety was the one actually
  // flagged"). `?? ` keeps the input-side line as the fallback, exactly
  // as the old engine file's own finalize() does - never dropping a genuine
  // input-side crisis mention just because the output side had nothing
  // to add. `state.streamGate` is undefined for every non-streaming
  // caller, so this is a no-op there.
  // THIN-0E (#85): a refused stream's result is the whole-reply check
  // (it carries an earlier delivered sentence's self_harm category), so
  // it wins over the last sentence's own flag.
  const inputCrisisLine = state.crisis ? CRISIS_RESOURCES_TEXT : undefined;
  const gated = state.streamGate?.result();
  // THIN-0M: a reply refused as a whole (blocking, or a streamed reply
  // held as an envelope) leaves its check on state.outputSafety instead.
  const outputFlag = gated?.refused ?? gated?.lastFlagged ?? state.outputSafety;
  const safety = outputFlag && state.blockSafety
    ? {
        ...outputFlag,
        flagged: outputFlag.flagged || state.blockSafety.flagged,
        categories: [...new Set([...outputFlag.categories, ...state.blockSafety.categories])],
        matched_signals: [...new Set([...outputFlag.matched_signals, ...state.blockSafety.matched_signals])],
        notify_parent: outputFlag.notify_parent || state.blockSafety.notify_parent,
      }
    : outputFlag ?? state.blockSafety;
  const crisisResources = safety ? (deriveCrisisResources(safety) ?? inputCrisisLine) : inputCrisisLine;
  const valueBand = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
  return {
    reply: { text, speech, ...(language ? { language } : {}) },
    source,
    ...(state.failedGenerationReply ? { failed_generation: true as const } : {}),
    ...(state.promptLimit === "carry_offer" ? { carry_offer: true } : {}),
    safety: safety ?? state.safety,
    conversation_id: state.conversationId,
    turn_id: state.turnId,
    answered_by: state.ephemeral || state.tryDraft ? null : withSkill(answeredByFor(state.persona, state.surface === "robot" ? "device" : state.answerVia ?? "conversation"), source === "model" ? skillUsed(state) : null),
    ...(source === "model" && servedModel ? { served_model: servedModel } : {}),
    ...(state.offer ? { offer_id: state.offer.id } : {}),
    ...(state.images?.length ? { images: state.images } : {}), ...(state.audio?.length ? { audio: state.audio } : {}),
    ...(state.toolEvents.some((event) => event.t === "block")
      ? { blocks: state.toolEvents.flatMap((event) => event.t === "block" ? [event.block] : []) }
      : {}),
    crisis_resources: crisisResources,
    // SAFETY-NOTICE-01: the same resources as a client draws them.
    ...(crisisResources ? { crisis_support: crisisSupportFor(crisisResources, valueBand, "US", resolveLocale(state.actor)) } : {}),
    // "One trace, not a second log" (section 11): every node this turn
    // ran or skipped, beside the generations buildTurnStats() already
    // projects above.
    // MEM-AUDIT-05: the memory trace rides here too (ids and scores, no text).
    stats: { ...stats, ...(state.beginMs ? { begin_ms: state.beginMs } : {}), ...(state.groundingCheckMs !== undefined ? { grounding_check_ms: state.groundingCheckMs } : {}), tools_offered: toolsOfferedStat(state.budget, (id) => toolSpecFor(id, laneOfPerson(state.actor), state)), nodes: state.nodes, ...(state.searchAssist ? { search_assist: state.searchAssist } : {}), ...(state.weatherAssist ? { weather_assist: state.weatherAssist } : {}), ...(state.memoryTrace ? { memory: state.memoryTrace } : {}) },
    // REASONING-02's own field, populated only when `context` allowed
    // emitting this turn AND output_gate's own safety pass over the
    // span didn't refuse it - the gated span itself, never the raw one.
    reasoning,
    // home#147: the old engine file's own turn persistence in lib/turnMachine/ (the old path)
    // sets both of these from the identical outcomes list - never
    // called here, so the new path built no structured part (the
    // weather/almanac card) and no artifact (write_document's own
    // outcome) for anything, on any turn. Same functions, same input.
    structured_part: structuredPartForBand(structuredPartForOutcomes(state.outcomes, valueBand) ?? undefined, valueBand),
    artifact: artifactForOutcomes(state.outcomes) ?? undefined,
    // PROJECT-PROGRESS-01: a start_project outcome names the project id
    // it just launched, the same unconditional-line, no-new-dispatch
    // hookup the two fields above already use for their own outcomes.
    project: projectForOutcomes(state.outcomes) ?? undefined,
    code_session: codeSessionForOutcomes(state.outcomes) ?? undefined,
    picture: pictureForOutcomes(state.outcomes) ?? undefined,
    video: videoForOutcomes(state.outcomes) ?? undefined,
    film: filmForOutcomes(state.outcomes) ?? undefined,
    music: musicForOutcomes(state.outcomes) ?? undefined,
    ...(state.bare ? { bare: true } : {}),
    ...(source === "plugin" && packageId ? { plugin_id: packageId } : {}),
    ...(source === "command" && packageId ? { command_id: packageId } : {}),
    // MINOR-SEARCH-01m: a child's sources keep title and site but not the page address.
    ...(sources && sources.length > 0 ? { sources: valueBand === "child" ? sourcesForChild(sources) : sources } : {}),
  } as TurnValue;
}

/** The skill that shaped this reply: the one picked (unless a crisis signal kept it out), else one the model fetched. */
function skillUsed(state: TurnState): { id: string; name: string } | null {
  if (state.pickedSkill && !(state.safety && carriesCrisisSignal(state.safety))) return { id: state.pickedSkill.id, name: state.pickedSkill.name };
  return fetchedSkill(state.outcomes);
}
const withSkill = (by: import("@/wire").AnsweredBy, skill: { id: string; name: string } | null): import("@/wire").AnsweredBy => (skill ? { ...by, skill } : by);

export function answeredByFor(persona: Persona, via: import("@/wire").AnsweredBy["via"]): import("@/wire").AnsweredBy {
  let look: string | null = null;
  let lookVersionId: string | null = null;
  let portrait: string | null = null;
  try {
    const manifest = getHouseholdCompanion(persona.id) ?? (() => { const loaded = loadManifestOnly(persona.id); return loaded.ok ? loaded.value : null; })();
    const animation = manifest?.companion?.animation;
    if (animation?.states.idle && (!manifest?.companion?.status || manifest.companion.status === "ready")) look = createHash("sha256").update(JSON.stringify(animation)).digest("hex").slice(0, 12);
  } catch { /* identity metadata must never fail an answer */ }
  try {
    lookVersionId = readLook(persona.id).rest;
    if (lookVersionId) {
      // The key is stable, so the first reply names it before the still finishes writing.
      portrait = `${persona.id}/${lookVersionId}`;
      const existing = portraitPath(persona.id, lookVersionId);
      if (!existing || !existsSync(existing)) void retainCompanionPortrait(persona.id, lookVersionId).catch(() => {});
    }
  } catch { /* portrait retention must never fail an answer */ }
  return { companion_id: persona.id, name: persona.display_name, look, via, look_version_id: lookVersionId, voice_version: companionVoiceVersion(persona.id), portrait };
}

/** THIN-3E: count growing prefixes of the one real prompt builder after
 * generation. Any engine count failure or inconsistent cumulative count
 * makes the whole breakdown unavailable. */
async function measuredContextSegments(state: TurnState): Promise<Partial<Record<ContextSegmentKey, number>> | undefined> {
  if (state.bare || state.generations.length === 0) return undefined;
  try {
  const base = contextToMessages(state.context, state.utterance, state.persona, state.plan, state.signal, state.planBasis.surfaceClass ?? "spoken", state.pictureParts ?? [], false, state.topicBlock, state.robotName, state.languageLine, undefined, state.actor, !state.background, state.turnShape, state.prefixOptions);
  const memoryCut = contextToMessages(state.context, state.utterance, state.persona, state.plan, state.signal, state.planBasis.surfaceClass ?? "spoken", state.pictureParts ?? [], true, state.topicBlock, state.robotName, state.languageLine, undefined, state.actor, !state.background, state.turnShape, state.prefixOptions);
  const windowEnd = 1 + state.context.filter((item) => item.source === "window").length;
  const [prefix, withTools, withHistory, withMemory] = await Promise.all([
    countTokens(base.slice(0, 1)),
    countTokens(base.slice(0, 1), { tools: state.lastTools }),
    countTokens(base.slice(0, windowEnd), { tools: state.lastTools }),
    countTokens(memoryCut, { tools: state.lastTools }),
  ]);
  const finalGeneration = state.generations.at(-1)?.stats;
  const asCount = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
  const prompt = asCount(finalGeneration?.usage?.prompt_tokens) ?? asCount(finalGeneration?.timings?.prompt_n);
  const reply = asCount(finalGeneration?.usage?.completion_tokens) ?? asCount(finalGeneration?.timings?.predicted_n);
  if ([prefix, withTools, withHistory, withMemory, prompt, reply].some((value) => value === null)) return undefined;
  const tools = withTools! - prefix!;
  const history = withHistory! - withTools!;
  const memory = withMemory! - withHistory!;
  const message = prompt! - withMemory!;
  if ([tools, history, memory, message].some((value) => value < 0)) return undefined;
  const hasMemory = state.context.some((item) => item.source === "memory" || item.source === "episode");
  return {
    prefix: prefix!,
    tools,
    ...(hasMemory ? { memory } : {}),
    history,
    message,
    reply: reply!,
  };
  } catch {
    return undefined;
  }
}

function logResult(state: TurnState, actor: PersonRow, surface: Surface, text: string, value: TurnValue): void {
  if (value.scheduled_unchanged) return;
  // THIN-7C: an ephemeral turn (a Home card's fixed question) is never stored.
  if (state.ephemeral) return;
  // THIN-0L: the row marks a self-harm signal on this turn's input or on
  // its reply, whatever the reply's own action, so the conversation stays
  // in the crisis state for the next CRISIS_STATE_TURNS turns. The same
  // expression the turn machine uses; state.crisis is not
  // used because it also carries the earlier turns' state, which would
  // keep the window open forever.
  const crisisSignal = carriesCrisisSignal(state.safety) || carriesCrisisSignal(value.safety);
  const rules = [...(state.searchAssist?.eligible && state.searchAssist.p_rounded !== null ? ["search_assist.scored"] : []), ...(state.ruleHits ?? [])];
  const opts = { ...(rules.length ? { rules } : {}), signal: state.signal, plan: state.plan, outcomes: state.outcomes, temporary: state.temporary, crisisSignal, ...(state.images?.length ? { images: state.images } : {}), ...(state.audio?.length ? { audio: state.audio } : {}), ...(state.subjects && state.subjects.length > 0 ? { subjects: state.subjects } : {}), ...(state.bare ? { bare: true } : {}), ...(state.supersedes ? { supersedes: state.supersedes } : {}), ...(state.continuation?.fromTurnId ? { branchFrom: state.continuation.fromTurnId } : {}), ...(state.surface === "robot" && state.speakerEvidence?.level === "confirmed" ? { speakerEvidence: state.speakerEvidence, present: state.present ?? null } : {}) };
  const speakerBand = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
  if (!mayRetain("transcript", { temporary: state.temporary, band: speakerBand })) {
    // THIN-0C: the old path's own status for a temporary turn (never a
    // judge candidate; the row is process memory only).
    appendTemporaryTurn(actor, surface, text, value, { ...opts, judgeStatus: "skipped" });
    // THIN-3F (THIN-INC row 3 as amended): a temporary chat folds too, in
    // its session only; nothing is stored or logged, and the fold goes
    // with the session.
    scheduleSummaryRefresh(value.conversation_id);
    // THIN-7E: a temporary chat asks about an unknown name and stores nothing (the commit is a no-op there).
    state.askCommit?.(value.reply.text);
    return;
  }
  // THIN-0C: the judge's queue is keyed on the stored signal; a safety
  // refusal and a credential turn are never the judge's
  // (the old engine file's judgeStatusAtInsert, the function the old path calls).
  // THIN-7C: a bare turn is never the judge's (ADMIN-COMPARE-01 b).
  // VISION-02d (ATT-01's rule): a child's or teen's picture turn never
  // enters the memory judge; an adult's follows the existing policy.
  const minorPictureTurn = (state.images?.length ?? 0) > 0 && !isAdultBand(state.plan.age_band);
  // A turn cut off before any of its reply reached the person (a Stop right after sending, a reopened voice turn) leaves no
  // judge-eligible row, however its words classify: nothing was said back, so nothing is learned from it.
  const nothingDelivered = value.reply.text.trim() === "";
  logTurn(actor, surface, text, value, { ...opts, answeredBy: value.answered_by ?? null, judgeStatus: state.bare || state.inbound || minorPictureTurn || nothingDelivered ? "skipped" : judgeStatusAtInsert(value, state.signal, text) });
  if (!state.bare && !state.ephemeral && !state.inbound && !heardMemoryRefusal(state.turnId)) scheduleMentionLookup({ actor, text, turnId: state.turnId, conversationId: value.conversation_id, temporary: state.temporary, crisis: crisisSignal, spoken: surfaceClassOf(surface, state.spoken) === "spoken", band: speakerBand, conversationOnly: isGuestRole(actor.role) || speakerIsAnonymous(state) });
  // THIN-7E (ASK-01): the question the reply ended with stands as the conversation's pending ask only
  // now that the delivered text is known to carry it (a refusal that lost it commits nothing).
  state.askCommit?.(value.reply.text);
  // PROJECT-START-01 (lib/projects/post.ts's own header): this turn's
  // own conversation_turns row is only ever written here, at the very
  // end - unlike the legacy the old engine file's the turn machine, nothing on
  // this path writes a provisional row up front. A project that finishes
  // fast enough (every scripted test; a real one-step project on a fast
  // engine) can reach its terminal state, and try to attach its result to
  // this row, before this line ever runs - runner.ts's own terminal hook
  // finds no row yet and skips; this is the second, idempotent call that
  // catches exactly that race, now that the row certainly exists.
  for (const outcome of state.outcomes) {
    if (outcome.packageId !== START_PROJECT_TOOL_ID || outcome.status !== "succeeded") continue;
    const projectId = (outcome.result?.data as { projectId?: string } | undefined)?.projectId;
    if (projectId) postProjectResult(projectId);
  }
  // THIN-0G (rule 12): the rolling summary's post-turn refresh, the same
  // debounced, fire-and-forget scheduler the old path calls after its own
  // logTurn() (a temporary turn returned above, so schedules none).
  scheduleSummaryRefresh(value.conversation_id);
  // CHAT-TITLE-01: a topic title after the first exchange, off the reply's path; a no-op once titled.
  scheduleConversationTitle(value.conversation_id);
}

/** CHAT-CALM-ERRORS-01b (design section 9): a turn that reached the model
 * and lost the engine is stored as `failed` - the line the person was
 * shown as its reply, and the generation records with the raw facts in
 * its stats - so an admin's details read a real row instead of a 404.
 * It is never history: every reader that skips a "running" row reads
 * "done" rows only, so it never reaches the model's window, a branch,
 * the memory judge, a summary or a title. A temporary or ephemeral turn
 * stores nothing (C7); its details travel on the stream's error event. */
function logFailedTurn(state: TurnState, actor: PersonRow, surface: Surface, text: string, value: TurnValue): void {
  if (state.ephemeral || !mayRetain("transcript", { temporary: state.temporary, band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId) })) return;
  // `supersedes` and `branchFrom` place the row in its branch; logTurn()
  // stores no `supersedes` for a failed row, so it retires nothing.
  const opts = { signal: state.signal, plan: state.plan, outcomes: state.outcomes, crisisSignal: carriesCrisisSignal(state.safety), ...(state.bare ? { bare: true } : {}), ...(state.supersedes ? { supersedes: state.supersedes } : {}), ...(state.continuation?.fromTurnId ? { branchFrom: state.continuation.fromTurnId } : {}) };
  try {
    logTurn(actor, surface, text, value, { ...opts, judgeStatus: "skipped", status: "failed" });
  } catch (err) {
    // The person's error line goes out whatever the store did.
    console.error("[turn] could not store the failed turn:", err);
  }
}

/** The value a failed turn is stored and reported with: the person's line as its reply. */
function failedTurnValue(state: TurnState, startedAt: number): TurnValue {
  return buildTurnValue(state, startedAt, "model", engineUnavailableLine(state));
}

/** The admin detail the stream's error event carries (C1: stripped for
 * everyone else by streamEventForViewer); `found` says whether a row was stored. */
function failureDetailFor(state: TurnState, value: TurnValue): TurnErrorDetail {
  const detail = turnErrorDetailFrom(state.turnId, state.outcomes, value.stats?.generations ?? []);
  return state.ephemeral || state.temporary ? { ...detail, found: false } : detail;
}

/** Whether the utterance is a plain "yes" to a stored confirm/lookup ask
 * (consentVocab.ts's own deterministic word, never a model's reading -
 * RULES-AND-LEARNED-COMPONENTS.md's "a yes is a yes by rule").
 *
 * APPROVE-CARD-01: `askAnswer`, when present, is a button tap
 * (POST /api/turn{,/stream}'s own `ask_answer` field) and REPLACES the
 * AFFIRMATIVE_RE text match for this call - it never runs both. A tap
 * only resumes when its `turn_id` matches the turn that parked THIS ask
 * (`ask.turnId`, set by finishTurn()'s "asked" branch). In practice
 * `beginTurn()` already intercepts a mismatched or answer-less-pending
 * `ask_answer` before this function is ever called with one (an
 * explicit 409 `ask_stale`, so the frontend can show "no longer waiting
 * for an answer" instead of a bare "Yes"/"No" bubble landing as an
 * ordinary chat message) - so the mismatch branch below is
 * defense-in-depth for a call site that doesn't yet exist, never the
 * primary gate; if one is ever added without going through
 * `beginTurn()`'s check, it still can't resume the wrong ask. Deny
 * (`approved: false`) still falls through to ordinary routing when the
 * ids DO match: the ask is cleared and nothing resumes, exactly like a
 * typed "no". When `askAnswer` is absent (a typed or spoken reply, no
 * button), the AFFIRMATIVE_RE path is unchanged. */
function resumesAsk(ask: PendingAsk, utterance: string, askAnswer: { turn_id: string; approved: boolean; edit?: Record<string, string | number> } | undefined, decision: GateDecision | null, isMinor: boolean, latestTurnId: string | undefined): ActionProposal | null {
  if (ask.kind !== "confirm") return null;
  // Re-checks the stored request's gate decision made in beginTurn() for
  // this answer. Only a current self-approval decision may resume here;
  // a copied/legacy parent ask never turns a child's yes into consent.
  if (!decision || decision.kind === "deny" || decision.kind === "ask_parent" || (isMinor && decision.kind !== "ask_self")) return null;
  if (askAnswer) {
    if ((ask.turnId && ask.turnId !== askAnswer.turn_id) || !askAnswer.approved) return null;
  } else if (ask.tapOnly || (ask.turnId && ask.turnId !== latestTurnId) || !AFFIRMATIVE_RE.test(utterance)) {
    return null;
  }
  let args = ask.args;
  if (askAnswer?.edit !== undefined) {
    if (ask.fromForm) return null;
    const editableKeys = new Set(cardEditableFields(ask.args).map((field) => field.key));
    if (Object.keys(askAnswer.edit).some((key) => !editableKeys.has(key))) return null;
    const merged = mergeCardEdit(ask.args, askAnswer.edit);
    if (!merged.ok) return null;
    args = merged.args;
  }
  const before = Object.fromEntries(cardEditableFields(ask.args).map((field) => [field.key, field.value]));
  const after = Object.fromEntries(cardEditableFields(args).map((field) => [field.key, field.value]));
  const summary = askAnswer?.edit ? editSummary(before, after) : null;
  return { kind: "side_effecting", request: { tool: ask.packageId, args, callId: `resumed:${ask.packageId}` }, ...(ask.fromForm ? { redactArgs: true } : {}), ...(summary ? { confirmationSummary: summary } : {}) };
}

/** finishTurn()'s own, narrow failure: the machine itself timed out or
 * was aborted (waitFor()'s own rejection) - never thrown for a bug
 * anywhere else in finishTurn()'s own body, which propagates uncaught
 * instead. The one thing each caller's own catch checks for by name. */
class TurnMachineTimeout extends Error {}

interface BegunTurn {
  // THIN-0C: the turn lease (lib/turnActivity.ts), held from here until
  // the turn is logged so the memory judge never runs beside a live turn.
  // Whoever receives the BegunTurn releases it exactly once.
  lease: TurnLease;
  state: TurnState;
  machineActor: ActorRefFrom<typeof turnMachine>;
  abortSignal: AbortSignal;
  startedAt: number;
  // A code review caught finishTurn() reading state.temporary/
  // state.conversationId directly (post-machine) for the "asked" branch's
  // own setPendingAsk() call - nodes/context.ts independently re-resolves
  // the conversation every turn and machine.ts's own applyContext action
  // overwrites state.temporary from THAT result (hardcoding false on its
  // own failure path), so a transient re-resolution failure could flip
  // what finishTurn() sees after the machine ran. Captured once, here,
  // before the machine ever starts - immune to anything a node does to
  // `state` later, the same immunity the pre-refactor single-function
  // runTurnNext() had by construction (its own local `conversation`/
  // `temporary` variables, never read back off `state`).
  temporary: boolean;
  conversationId: string;
  offerContext?: { tool: string; action: string; count: number };
  approvalOfferReply?: string;
  /** HOME-01: this message answered a task question waiting in the helper thread; the task resumed and no model turn runs. */
  helperAnswerReply?: string;
  /** The fixed answer to a no on a confirm card; no model runs. */
  deniedReply?: string;
  captureDecision?: CaptureDecision;
}

/** The prelude every caller shares (runTurnNext(), runTurnNextStream()):
 * validate, resolve the conversation, classify the signal, build the
 * turn's own state and start the machine actor. Never awaits the
 * machine itself - see finishTurn() - so a streaming caller can hand
 * back a live status/tokens pair before the turn is anywhere near
 * done. */
/** INTEGRATION-READY-01: the turn's standing capability note, wired to the admin role overrides. Rule 6: a failed
 * lookup reads as no note, never as a thrown turn. */
function capabilityNoteLine(input: ReadyInput, deps: ReadyDeps): string {
  try {
    return capabilityNote(input, deps);
  } catch {
    return "";
  }
}

async function beginTurn(actor: PersonRow, surface: Surface, text: string, opts: RunTurnNextOpts): Promise<{ ok: true; value: BegunTurn } | { ok: false; result: Extract<TurnStreamResult, { ok: false }> }> {
  const startedAt = Date.now();
  // LAT-BEGIN-01: when each setup step finished, in ms since the turn began, so the gap before the first node is readable from the turn row.
  const beginMs: Record<string, number> = {};
  const __t = (label: string) => { beginMs[label] = Date.now() - startedAt; };
  // Only a signed-in person's spoken chat/phone turn may consume the one-shot result.
  const voiceVerdict = opts.spoken === true && (surface === "chat" || surface === "phone")
    ? await consumeVoiceMatchVerdict(voiceMatchSessionKey(opts.voiceMatchSessionId ?? "", actor.id), 500) : null;
  // THIN-7C: "a child's turn can never run bare, whoever flips the switch".
  // speakerAgeBand() !== "adult" covers both minor bands (child and teen).
  if (opts.bare === true) {
    if (!isOwnerOrAdmin(actor)) throw new BareModeForbidden("bare mode is owner/admin only");
    if (speakerAgeBand(actor, new Date()) !== "adult") throw new BareModeForbidden("bare mode is not available to a minor");
  }
  __t("voice");
  const invalid = validateTurnInput(surface, text) ?? validateContinuationInput(opts.continuation);
  if (invalid) return { ok: false, result: invalid };

  // THIN-1C: `live` - the precheck asks the Stack itself, never a
  // remembered refusal (roleHealth.ts), so "try again in a moment" is a
  // real retry; the line still names the Stack's reason when the live
  // answer is no and a refusal is on record.
  if ((await roleHealth("chat", { live: true })).availability === "unavailable") {
    nudgeChatEngineRecovery();
    return { ok: false, result: { ok: false, status: 503, code: "engine_unavailable", error: engineUnavailableLine({ spoken: opts.spoken === true, surface, actor }) } };
  }

  __t("roleHealth");
  const resolved = resolveOrCreateConversation(actor, surface, opts.conversationId, { temporary: opts.temporary, deviceId: surface === "robot" ? opts.deviceId : null, ...(opts.backgroundCompanionId !== undefined ? { companionId: opts.backgroundCompanionId } : {}), ...(opts.spoken === true ? { idleNewMs: SPOKEN_IDLE_NEW_CONVERSATION_MS } : {}) });
  if (!resolved.ok) return { ok: false, result: { ok: false, status: resolved.status as 400 | 503, code: resolved.code ?? "invalid_input", error: resolved.error } };
  const conversation = resolved.value;
  // The robot device id is session evidence and is carried through the
  // conversation so its post-turn judge can assign robot-only memories.
  const temporary = isTemporaryConversation(conversation.id) || conversation.mode === "temporary";
  // HOME-01: a message typed in the helper thread answers the task question waiting there, through the task's own resume functions.
  const helperAnswered = !temporary && surface === "chat" && !opts.bare && !opts.supersedes && !opts.background && await answerFromHelperThread(actor, conversation.id, text).catch(() => false);
  if (opts.tryCompanionId && surface !== "chat") return { ok: false, result: { ok: false, status: 400, code: "invalid_input", error: "Try it only works in the chat. Open it from the companion's Appearance tab." } };
  if (opts.tryCompanionId && !temporary) return { ok: false, result: { ok: false, status: 400, code: "invalid_input", error: "Try it only works in a temporary chat. Open it from the companion's Appearance tab." } };
  let tryPersona: Persona | null = null;
  if (opts.tryCompanionId) {
    // Who may try it is decided first and answered the same way for every id, so a refusal never says whether a draft exists.
    if (!canHaveTemporaryChat(actor) || (householdCompanionAuthorId(opts.tryCompanionId) !== actor.id && !isOwnerOrAdmin(actor))) return { ok: false, result: { ok: false, status: 403, code: "invalid_input", error: "Only the draft's author or an admin can try it in a temporary chat." } };
    const saved = getHouseholdCompanion(opts.tryCompanionId);
    if (!saved || (!opts.tryDraft && saved.companion?.status !== "draft")) return { ok: false, result: { ok: false, status: 400, code: "invalid_input", error: "Try it needs a household draft companion. Open a draft from its Appearance tab." } };
    // COMP-10: unsaved edits go through the one function a save uses, so a draft is judged exactly as a save would be, and they are never written.
    const draft = opts.tryDraft && saved.companion ? { ...saved, companion: { ...saved.companion, ...personalityFieldsFromSave(saved.companion, opts.tryDraft, speakerAgeBand(actor, new Date())) } } as typeof saved : saved;
    const candidate = personaFromManifest(opts.tryCompanionId, draft, true);
    if (!candidate) return { ok: false, result: { ok: false, status: 400, code: "invalid_input", error: "This household draft cannot be tried. Check the draft and try again." } };
    if (!companionAreaOn(actor) || !companionFits(speakerAgeBand(actor, new Date()), candidate.floor)) return { ok: false, result: { ok: false, status: 403, code: "invalid_input", error: "This draft is unavailable for your account. Check the companion settings and audience, or ask an admin." } };
    if (opts.tryDraft) {
      const slot = takeTryDraftMessage(actor.id, opts.tryCompanionId);
      if (!slot.ok) return { ok: false, result: { ok: false, status: 429, code: "rate_limited", error: slot.error } };
    }
    tryPersona = candidate;
  }
  // HOME-10: Try a phrase on a skill draft. Only an adult, only in a temporary chat, rate limited like a companion draft; nothing about it is stored.
  if (opts.trySkill) {
    if (surface !== "chat" || !temporary) return { ok: false, result: { ok: false, status: 400, code: "invalid_input", error: "Try a phrase only works in a temporary chat. Open it from the skill's editor in Settings." } };
    if (!mayWriteSkills(actor)) return { ok: false, result: { ok: false, status: 403, code: "invalid_input", error: "Only an adult can try a skill." } };
    const slot = takeTryDraftMessage(actor.id, "skill-try");
    if (!slot.ok) return { ok: false, result: { ok: false, status: 429, code: "rate_limited", error: slot.reason === "cap" ? "You have used all 20 practice phrases. Save the skill and use it in a real chat, or come back in half an hour." : slot.error } };
  }

  // THIN-0N: the speaker's effective band (an unidentified robot speaker
  // is the child band), for the signal, the plan and the stream gate,
  // as the turn machine derives it.
  const turnId = opts.turnId ?? newConversationTurnId();
  // Every robot turn is speech a bot's microphone heard, so it carries the memory rule's verdict from here on; no verdict is no evidence.
  if (surface === "robot") noteHeardMemory(turnId, opts.heardMemory ?? NO_EVIDENCE);
  const supersedes = resolveSupersedes(opts.supersedes, conversation.id) ?? undefined;
  if (supersedes) invalidateSentUserMessages(); // REPLAY-CACHE-01: an edit drops stored blocks, so a memory recalled for another turn and taken from the replaced one is not replayed
  // Old path: a continued turn that does not resolve keeps the id the client
  // sent (it only ever excludes a row from the window); the stored row's own
  // resolveSupersedes() in logTurn() is what drops it from the record.
  const continuation = opts.continuation;
  // THIN-7C: the pending ask and the stale-tap 409 come before a document is
  // stored, so a refused request leaves no provisional row or file behind.
  // THIN-7C: an edit never resumes an ask (the old path cleared it first).
  const pendingAsk = temporary || opts.bare === true || opts.inbound === true || supersedes || continuation || opts.ephemeral === true ? null : getPendingAsk(conversation.id);
  // A held run has not been confirmed by the final words: it may neither answer nor clear a waiting confirmation (nothing below this runs).
  if (opts.speculation && pendingAsk) return { ok: false, result: { ok: false, status: 400, code: "speculation_refused", error: "A confirmation is waiting; the full message is needed." } };
  const requestedCardId = opts.ask_answer && "turn_id" in opts.ask_answer ? opts.ask_answer.turn_id : undefined;
  const latestTurnId = db.select({ id: conversationTurns.id }).from(conversationTurns).where(eq(conversationTurns.conversationId, conversation.id)).all().at(-1)?.id;
  const band = turnAgeBand(surface, actor, opts.speakerEvidence, new Date(), opts.deviceId);
  const speaker = { surface, actor, speakerEvidence: opts.speakerEvidence ?? null };
  const pendingAskHadExpiry = pendingAsk?.expiresAt !== undefined;
  const pendingAskDecision = pendingAsk?.kind === "confirm" ? decidePendingAsk(pendingAsk, actor, { band, anonymous: speakerIsAnonymous(speaker) }) : null;
  if (pendingAsk?.kind === "confirm" && pendingAsk.turnId && !pendingAsk.expiresAt) {
    pendingAsk.expiresAt = new Date(Date.now() + ASK_FORM_TTL_MS).toISOString();
    setPendingAsk(conversation.id, pendingAsk);
  }
  // INITIATIVE-01: an `ask_answer {offer_id, approved}` answers a robot offer, not a pending ask. Robot surface only;
  // the words in `text` decide (answerRobotOffer), never the flag alone.
  const offerAnswer = opts.ask_answer && "offer_id" in opts.ask_answer ? opts.ask_answer : undefined;
  const askAnswer = opts.ask_answer && "turn_id" in opts.ask_answer ? opts.ask_answer : undefined;
  const fieldAnswer = askAnswer && "values" in askAnswer ? askAnswer : undefined;
  const approvalOffer = pendingAsk?.kind === "confirm" && pendingAsk.packageId === "approval_offer" ? pendingAsk : null;
  const typedYes = !askAnswer && pendingAsk?.kind === "confirm" && (pendingAsk.packageId === "approval_offer" || pendingAsk.turnId === latestTurnId) && AFFIRMATIVE_RE.test(text);
  const typedNo = !askAnswer && pendingAsk?.kind === "confirm" && (pendingAsk.packageId === "approval_offer" || pendingAsk.turnId === latestTurnId) && isTypedRefusal(text);
  const answeredCard = askAnswer && "approved" in askAnswer ? (pendingAsk && (!pendingAsk.turnId || pendingAsk.turnId === askAnswer.turn_id) ? pendingAsk : null) : typedYes || typedNo ? pendingAsk : null;
  if (answeredCard?.kind === "confirm" && answeredCard.packageId !== "approval_offer") {
    const tool = answeredCard.packageId || "unknown";
    const action = typeof answeredCard.args.action === "string" && answeredCard.args.action.length > 0 ? answeredCard.args.action : tool;
    recordToolAudit({ personId: actor.id, tool, action, decision: (askAnswer && "approved" in askAnswer ? askAnswer.approved : typedYes) ? "answered_yes" : "answered_no", band });
  }
  if (approvalOffer && answeredCard === approvalOffer) {
    if (typedYes || (askAnswer && "approved" in askAnswer && askAnswer.approved)) {
      const raw = getPersonSettingValue(actor, "approvals.plain_rules");
      let rows: Array<Record<string, unknown>> = [];
      try { const parsed: unknown = JSON.parse(String(raw ?? "[]")); if (Array.isArray(parsed)) rows = parsed.filter((row): row is Record<string, unknown> => !!row && typeof row === "object"); } catch { /* malformed setting stays untouched */ }
      const tool = String(approvalOffer.args.offer_tool ?? "");
      const action = String(approvalOffer.args.offer_action ?? "");
      // STEER-09: only a row named exactly for the offered action goes; a category row (purchase, change) is never removed by a match on it.
      const matches = (row: Record<string, unknown>) => row.decision === "ask" && (row.action === `${tool}.${action}` || row.action === action);
      const kept = rows.filter((row) => !matches(row));
      // STEER-09: a purchase or money send is confirmed every time; a stored or forged "stop asking" card never removes its rule.
      if (!mandatoryConfirm(action, tool) && kept.length !== rows.length) setValue(actor, `person:${actor.id}`, "approvals.plain_rules", JSON.stringify(kept));
    } else if (typedNo || (askAnswer && "approved" in askAnswer && !askAnswer.approved)) {
      declineOffer(actor.id, `${String(approvalOffer.args.offer_tool ?? "")}:${String(approvalOffer.args.offer_action ?? "")}`);
    }
    setPendingAsk(conversation.id, null);
  }
  let offerTurn: { id: string; reply: string } | undefined;
  if (offerAnswer) {
    if (surface !== "robot") return { ok: false, result: { ok: false, status: 409, code: "ask_stale", error: "That offer is no longer waiting for an answer." } };
    const answered = answerRobotOffer({
      actor, offerId: offerAnswer.offer_id, text, approved: offerAnswer.approved, turnId,
      identified: sensitiveAllowed(surface, opts.speakerEvidence, opts.present, actor.id, opts.temporary ? null : getScene(conversation.id)), // confirmed and alone, the same bar as sensitive records
    });
    if (answered.kind === "stale") return { ok: false, result: { ok: false, status: 409, code: "ask_stale", error: "That offer is no longer waiting for an answer." } };
    if (answered.kind === "accepted") offerTurn = { id: answered.offer.id, reply: answered.offer.text };
    else if (answered.kind === "declined") offerTurn = { id: answered.offer.id, reply: "Okay, I won't bring it up." };
    else if (answered.kind === "snoozed") offerTurn = { id: answered.offer.id, reply: "Okay, I'll ask again in a little while." };
  }
  const isFormAsk = pendingAsk?.kind === "ask" && pendingAsk.fields !== undefined;
  if (askAnswer && (!pendingAsk || (pendingAsk.turnId && pendingAsk.turnId !== askAnswer.turn_id) || ("values" in askAnswer) !== isFormAsk)) {
    const answerState = cardAnswerState(pendingAsk, askAnswer.turn_id, Date.now());
    return { ok: false, result: { ok: false, status: 409, code: "ask_stale", ...(answerState === "answered" || answerState === "expired" ? { answer_state: answerState } : {}), error: "This confirmation is no longer waiting for an answer." } };
  }
  if (askAnswer && pendingAsk?.kind === "confirm" && "approved" in askAnswer && !pendingAskHadExpiry && pendingAsk.turnId && pendingAsk.actorId) {
    return { ok: false, result: { ok: false, status: 409, code: "ask_stale", error: "This confirmation is no longer waiting for an answer." } };
  }
  if (askAnswer && pendingAsk?.kind === "confirm" && "approved" in askAnswer && askAnswer.edit !== undefined && (pendingAsk.fromForm || !cardEditableFields(pendingAsk.args).length || Object.keys(askAnswer.edit).some((key) => !cardEditableFields(pendingAsk.args).some((field) => field.key === key)))) return { ok: false, result: { ok: false, status: 400, code: "invalid_input", error: "This card has no editable values." } };
  if (askAnswer && pendingAsk?.kind === "confirm" && "approved" in askAnswer && pendingAsk.packageId !== "approval_offer") {
    // DENY-MEMO-01: only the explicit approved:false button counts as a deny (no wording
    // detection over what the person typed); an approval clears the memo for this call.
    recordAskAnswer({ conversationId: conversation.id, tool: pendingAsk.packageId ?? "unknown", args: pendingAsk.args, outcome: askAnswer.approved ? "approved" : "denied" });
  }
  let resumedFormProposal: ActionProposal | undefined;
  if (fieldAnswer && pendingAsk?.fields) {
    // Identity (turn id, above), package, actor, band, conversation (the ask is read from this request's conversation) and
    // expiry are all checked before any value is read. A mismatch is the same 409 a stale confirm tap gets.
    const stale = !pendingAsk.packageId || pendingAsk.actorId !== actor.id || !isAdultBand(band) || speakerIsAnonymous(speaker)
      || surface !== "chat" || temporary || opts.ephemeral === true
      || !pendingAsk.expiresAt || !(Date.parse(pendingAsk.expiresAt) > Date.now());
    if (stale) return { ok: false, result: { ok: false, status: 409, code: "ask_stale", error: "This form has expired or no longer belongs to this chat. Ask again to get a new form." } };
    const checked = validateAskValues(pendingAsk.fields, fieldAnswer.values);
    // The pending ask stays open on a bad value, so the person can correct the field and submit again.
    if (!checked.ok) return { ok: false, result: { ok: false, status: 400, code: "invalid_input", error: checked.error } };
    // Consumed here, before the first await: a replayed or concurrent Submit finds nothing left and is 409 ask_stale, so the
    // package runs once per form.
    if (!takePendingAsk(conversation.id, pendingAsk.turnId!)) return { ok: false, result: { ok: false, status: 409, code: "ask_stale", error: "This form was already submitted or has expired. Ask again to get a new form." } };
    resumedFormProposal = { kind: "side_effecting", request: { tool: pendingAsk.packageId, args: { ...pendingAsk.args, ...checked.inputs }, callId: `${RESUMED_ASK_CALL_PREFIX}${pendingAsk.packageId}` }, formResume: true, redactArgs: true };
  }
  const blockedPendingAnswer = pendingAsk?.kind === "confirm" && (
    pendingAskDecision?.kind === "deny"
    || pendingAskDecision?.kind === "ask_parent"
    || (!isAdultBand(band) && pendingAskDecision?.kind !== "ask_self")
  );
  if (blockedPendingAnswer) {
    setPendingAsk(conversation.id, null);
    if ((askAnswer && "approved" in askAnswer) || AFFIRMATIVE_RE.test(text)) {
      if (pendingAskDecision?.kind === "ask_parent") {
        return { ok: false, result: { ok: false, status: 403, code: "parent_required", error: PARENT_REQUIRED_LINE } };
      }
      const error = pendingAskDecision?.kind === "deny" && pendingAskDecision.reason === "crisis_state"
        ? "Let's stay with this for now. I'm here."
        : pendingAskDecision?.kind === "deny" && pendingAskDecision.reason === "anonymous_speaker"
          ? "I don't know who's talking yet, so I can't use anyone's memories."
          : pendingAskDecision?.kind === "deny" && pendingAskDecision.reason === "temporary_mode"
            ? "I can't save anything in a temporary chat."
            : pendingAskDecision?.kind === "deny" && (pendingAskDecision.reason === "min_band" || pendingAskDecision.reason === "never_for_band")
              ? NOT_AVAILABLE_LINE
              : "That confirmation can't be answered here.";
      return { ok: false, result: { ok: false, status: 403, code: "ask_not_allowed", error } };
    }
  }
  if (askAnswer && pendingAsk?.kind === "confirm" && "approved" in askAnswer &&
      ((pendingAsk.actorId && pendingAsk.actorId !== actor.id) || (pendingAsk.turnId && pendingAsk.expiresAt && Date.parse(pendingAsk.expiresAt) <= Date.now()))) {
    return { ok: false, result: { ok: false, status: 409, code: "ask_stale", error: "This confirmation is no longer waiting for an answer." } };
  }
  const rawUserText = text;
  text = await attachDocuments(actor, surface, conversation.id, turnId, text, opts.documentAttachments ?? [], !mayRetain("attachment", { temporary, band }) || opts.ephemeral === true);
  // CHAT-RESUME-02: keep the person's words on disk before the model starts.
  // Document turns already made this same row after validating their files.
  // A held (speculative) run writes nothing until the final transcript confirms it (STT-SMARTTURN-01).
  if (!temporary && opts.ephemeral !== true && !opts.speculation && mayRetain("transcript", { temporary, band })
    && (opts.documentAttachments?.length ?? 0) === 0) {
    const existing = db.select({ id: conversationTurns.id, personId: conversationTurns.personId, surface: conversationTurns.surface, conversationId: conversationTurns.conversationId, status: conversationTurns.status })
      .from(conversationTurns).where(eq(conversationTurns.id, turnId)).get();
    if (existing) {
      if (existing.personId !== actor.id || existing.surface !== surface || existing.conversationId !== conversation.id || existing.status !== "running") {
        return { ok: false, result: { ok: false, status: 409, code: "unavailable", error: "That turn is no longer available." } };
      }
    } else insertProvisionalTurn(actor, surface, conversation.id, turnId, rawUserText);
  }
  // OPENER-01: the same shape opener commandOpenersFrom() reads for the
  // old path (the old engine file's own commandOpeners(effectiveLoaded)) - a
  // clause opening with a bundled package's own command verb ("look",
  // "convert", "define") reads as a directive by shape, the cue the
  // commands node's imperative wildcards (below) depend on to fire at
  // all. Every loaded manifest, not narrowed for temporary mode: this
  // is a shape cue for the signal only, never a routing decision -
  // the commands node's own temporary-mode guard still keeps a
  // memory:write package from actually firing in a temporary chat.
  // SIGNAL-02: the same loaded-manifests read commandOpeners() just
  // took, never a second load - computedPatternMatch() (the old engine file)
  // is the injected predicate turnSignal.ts's own clauseSubject() reads
  // to classify "what time is it in Tokyo" as target: computed instead
  // of world, so the interim rule stops forcing a search for it.
  const loaded = loadAllManifests();
  const signal = classifyTurnSignal({ text, ageBand: band, commandOpeners: commandOpeners(loaded), computedPatternMatch: (t) => computedPatternMatch(loaded, t) });
  const bare = opts.bare === true;
  // ROBOT-COMPANION-01: a robot with a companion assigned talks as that companion, whoever is signed in; the person's own pick and the household
  // companions switch are theirs, not the robot's (an admin chose this robot's companion).
  if (surface === "robot" && opts.deviceId && !bare) { noteRobotTurnBand(opts.deviceId, band); noteRobotTurn(opts.deviceId); }
  // IMPRESSION-02: a short "stop" ends the play here, by the code, even when the model only says it stopped (a robot also drops its guise).
  if (!temporary && !bare && asksToStopImpression(text)) {
    if (currentImpression(conversation.id)) stopImpression(conversation.id);
    if (surface === "robot" && opts.deviceId && getDeviceSettingValue(opts.deviceId, ROBOT_GUISE_KEY)) {
      const { runImpressionTool } = await import("@/lib/impressionTool");
      await runImpressionTool({ actor, args: { action: "stop" }, deviceId: opts.deviceId, band, conversationId: conversation.id, ...(heardMemoryRefusal(turnId) ? { identified: false } : {}) });
    }
  }
  const robotLayers = surface === "robot" && opts.deviceId && !bare ? companionLayersOf(opts.deviceId, actor, band) : null;
  const robotAssigned = robotLayers?.customization ? resolvePersona(robotLayers.customization.id) : null;
  const robotCompanion = robotLayers?.synth ? resolvePersona(robotLayers.synth.id) : null;
  const robotGuiseCandidate = robotLayers?.guise && robotLayers.synth ? synthById(robotLayers.synth.id) : null;
  const robotGuiseValid = !robotLayers?.guise || (!!robotGuiseCandidate && robotGuiseCandidate.private_to === null && maySeeSynth(actor, robotGuiseCandidate) && companionFits(band, synthFloor(robotGuiseCandidate)) && companionFits(robotControlsOf(opts.deviceId!), synthFloor(robotGuiseCandidate)));
  const robotGuiseRecord = robotGuiseValid && robotGuiseCandidate ? robotGuiseCandidate : null;
  const robotPersona = robotLayers?.guise ? robotGuiseRecord ? resolvePersona(robotGuiseRecord.id) : robotAssigned : robotCompanion;
  // DYNAMIC-COMPANION-01: whichever companion speaks, it speaks at this turn's band (its band lines first, its vocabulary clamped).
  const mentionedPersona = !robotCompanion && !temporary && !bare && opts.mentionCompanionId
    ? mentionedConversationPersona(actor, opts.mentionCompanionId)
    : null;
  // IMPRESSION-02: an impression the person asked for earlier in this conversation (a synth lends its persona; a style-only one adds a brief and nothing else).
  const impression = !temporary && !bare && !tryPersona ? currentImpression(conversation.id) : null;
  const impressionSynth = impression?.synthId ? synthById(impression.synthId) : null;
  const impressionPersona = impressionSynth && maySeeSynth(actor, impressionSynth) && companionFits(band, synthFloor(impressionSynth)) ? resolvePersona(impressionSynth.id) : null;
  const basePersona = tryPersona ?? (robotGuiseValid ? robotPersona : null) ?? (temporary || bare ? DEFAULT_PERSONA : impressionPersona ?? mentionedPersona ?? conversationPersona(actor, conversation.companion_id));
  const briefed = impression && (impressionPersona || !impression.synthId) ? { ...basePersona, impression_brief: impressionPersona ? synthImpressionBrief(impressionPersona.display_name) : styleImpressionBrief(impression.subject) } : basePersona;
  const persona = adaptPersonaToBand(briefed, band);
  const answerVia: import("@/wire").AnsweredBy["via"] = surface === "robot" ? "device" : temporary || bare || tryPersona ? "conversation" : opts.mentionCompanionId ? mentionedPersona ? (conversation.companion_id ? mentionedPersona.id === conversation.companion_id : mentionedPersona.id === conversationPersona(actor, null).id) ? "conversation" : "mention" : "fallback" : conversation.companion_id && persona.id !== conversation.companion_id ? "fallback" : "conversation";
  // U4/RESP-01: computed once, the register's only length authority -
  // never recomputed by a later node, the same "decided once" shape
  // `reasoning.emit` already follows in `context`. U4c: everything
  // here except `evidence` is the turn's fixed plan basis, kept on
  // `state.planBasis` so the machine's own post-tool-round recompute
  // reuses these exact inputs rather than re-resolving persona/signal
  // a second time.
  const surfaceClass = surfaceClassOf(surface, opts.spoken === true);
  // CREATOR-05: `@` cast mentions count only on a written chat turn of the person's own (not spoken, robot, satellite or shared screens, not a temporary chat), at the turn's band.
  const castMentionsKept = opts.castMentions?.length ? (await import("@/lib/cast")).keepCastIds(actor, opts.castMentions, { surface, spoken: opts.spoken === true, temporary, band, written: surfaceClass === "written" && !conversation.device_id }) : [];
  const planBasis = {
    signal,
    surface,
    surfaceClass,
    brevity: false,
    // ROBOT-COMPANION-01: every turn planned "direct" (no react, no question back); a robot with a companion assigned is not, so its dials decide.
    companion: { directness: robotLayers?.guise ? "direct" as const : robotAssigned ? "diplomatic" as const : "direct" as const, engagement: persona.engagement, complexity: persona.complexity, social: persona.social },
    band,
    deferred: false,
    disclosureWithheld: false,
    shorterAfterCutIns: surfaceClass === "spoken" && !temporary ? shorterAfterCutIns(conversation.id, turnId) : false,
    quietManner: surfaceClass === "spoken" && !temporary ? quietHours(actor, new Date()).active : false,
    utteranceWords: countWords(text),
    askBackIgnored: !temporary ? askBackIgnored(conversation.id, turnId, signal) : false,
  };
  const plan = planFor({ ...planBasis, evidence: { choices: 0, sources: 0, deliverable: false } });

  // THINK-DEFAULT-01: the catalog's own turn_budget object is shared
  // (resolveTurnBudget() returns CATALOG's entry by reference, never a
  // copy - the same object every other household's turn reads), so the
  // per-turn toggle builds a new object rather than mutating it in
  // place. `opts.thinking` is trusted as already the caller's own
  // final decision (routes/turn.ts's `dropReasoning ? false : body.
  // thinking`, the identical gate the old path's RunTurnOpts.thinking
  // already trusts) - the minor gate is still enforced independently,
  // belt and braces, by model.ts's own minorThinkingOff regardless of
  // what this resolves to.
  __t("preBudget");
  const { budget: resolvedBudget, engineModelId } = await resolveTurnBudgetAndEngineModel(opts.model, band);
  __t("budget");
  // RESEARCH-TIER-01: the answer style this message runs under (Max also thinks); an adult's written turn only.
  // PREP-52: Boost or Max turns thinking on, only where thinking is allowed (never a minor, a spoken or a guest turn); the Stack's level sizes it.
  const level = opts.level && !bare ? await turnLevelFor({ actor, band, surface, spoken: opts.spoken === true, speakerEvidence: opts.speakerEvidence ?? null, deviceId: opts.deviceId, requested: opts.level }) : undefined;
  const thinkingAsked = level ? true : opts.thinking;
  const answerStyle = answerStyleFor({ thinking: thinkingAsked, band, surfaceClass, bare });
  const styledBudget = budgetForStyle(resolvedBudget, answerStyle);
  const thinkingBudget: TurnBudget = thinkingAsked === true || answerStyle === "max" || bare ? { ...styledBudget, thinking_budget_tokens: styledBudget.thinking_budget_tokens_toggled } : styledBudget;
  // ANSWER-IMG-02 (rules 0 and 8): `show_images` is offered only when the
  // model's own record offers it AND this turn may show pictures; the
  // record keeps it out until ANSWER-IMG-05's bench passes.
  const attachedCodeSessionId = db.select({ codingSessionId: conversations.codingSessionId }).from(conversations).where(eq(conversations.id, conversation.id)).get()?.codingSessionId ?? null;
  const gated = await budgetWithTurnToolGates({
    conversationId: conversation.id,
    attachedCodeSessionId,
    deviceId: surface === "robot" ? opts.deviceId : undefined,
    budget: thinkingBudget,
    actor,
    band,
    surface,
    surfaceClass,
    spoken: opts.spoken === true,
    temporary,
    bare,
    ephemeral: opts.ephemeral === true,
    text,
    imageCount: opts.images?.length ?? 0,
    hasPictureInConversation: (opts.images?.length ?? 0) > 0 || latestPictureId(actor, conversation.id, temporary || opts.ephemeral === true) !== null || hasVideoInChat(actor, conversation.id),
    hasVideoInConversation: hasVideoInChat(actor, conversation.id),
    musicEditAvailable: () => (opts.audio?.length ?? 0) > 0 || conversationHasMusic(actor, conversation.id, temporary || opts.ephemeral === true),
    videoEditAvailable: () => conversationHasVideo(actor, conversation.id, temporary || opts.ephemeral === true),
    referenceVideoAvailable: () => !temporary && opts.ephemeral !== true && conversationHasReferenceVideo(actor, conversation.id),
    musicObjectInThread: () => threadMusicObject(actor, conversation.id),
    hasTrySkill: opts.trySkill !== undefined,
  });
  // COMPOSER-04: a hint rides only a written chat turn, is read only when its mode's tool is already offered, and changes no offer.
  __t("gates");
  const composerHint = opts.composer !== undefined && composerHintAllowed({ surface, spoken: opts.spoken === true, deviceId: opts.deviceId, anonymous: speakerIsAnonymous(speaker), bare }) ? await resolveComposerHint(actor, opts.composer, gated.budget.tools_offered) : null;
  const pickedSkill = opts.skillId !== undefined && composerHintAllowed({ surface, spoken: opts.spoken === true, deviceId: opts.deviceId, anonymous: speakerIsAnonymous(speaker), bare }) ? pickedSkillFor(actor, opts.skillId) : null;
  const { budget, answerImagesOk, picturesOk, editPictureOk, editPictureOps, editPictureIds, videosOk, musicOk, musicEditOk, videoEditOk, filmOk, referenceVideoOk, itemRefOk, musicBandOk, musicObject, musicObjectRef, writingFormatOk, voiceoverOk, inspiredVoiceOk, houseOk, houseContext, uptimeOk, paperlessOk, mealieOk, mailOk, browserOk, calendarOk, householdIds, sceneOk, codeOk, assistantOk } = gated;

  const state: TurnState = {
    turnId,
    ...(level ? { level } : {}),
    beginMs,
    conversationId: conversation.id,
    // ACCT-TAINT-02: the chat's own taint bits ride the state from the first
    // moment, read fresh off its row (a new chat reads clean).
    conversationTaint: getConversationTaint(conversation.id),
    ...(surface === "robot" && opts.deviceId ? { deviceId: opts.deviceId } : {}),
    ...(opts.pairedDevice ? { pairedDevice: true } : {}),
    actor,
    surface,
    ...(surface === "robot" && opts.robotName ? { robotName: opts.robotName } : {}),
    // COMPANION-PROMPT-01: a turn from a robot (spoken at the robot, or chat tied to one) builds the bot prompt with its body clauses; web chat gets none.
    ...(((surface === "robot" && opts.deviceId) || (surface === "chat" && conversation.device_id)) ? { prefixOptions: robotPrefixOptions(surface === "robot" ? opts.deviceId : conversation.device_id) } : {}),
    ...(surface === "chat" && conversation.device_id ? { deviceId: conversation.device_id, robotName: getDeviceById(conversation.device_id)?.name, replyVoiceId: voiceForSpeech({ actor, deviceId: conversation.device_id }) } : {}),
    ...(surface === "robot" ? { speakerEvidence: opts.speakerEvidence ?? null, present: opts.present ?? null } : {}),
    ...(voiceVerdict === "disagree" ? { voiceMatchDisagreed: true } : {}),
    ...(voiceVerdict === "agree" ? { voiceMatchAgreed: true } : {}),
    ...(opts.voiceMatchSessionId ? { voiceCues: takeVoiceTone(voiceMatchSessionKey(opts.voiceMatchSessionId, actor.id), Date.now(), !!opts.speculation) } : {}),
    utterance: text,
    ...(opts.speculation ? { speculation: opts.speculation } : {}),
    ...(offerTurn ? { offer: offerTurn } : {}),
    // VISION-02c: only the five stored fields come from a caller; the
    // shown-to-model mark is the hub's own (model.ts), never a client's.
    ...(opts.images?.length ? { images: opts.images.map(({ id, name, width, height, media_type }) => ({ id, name, width, height, media_type })) } : {}),
    ...(opts.audio?.length ? { audio: opts.audio.map(({ id, name, media_type, duration_ms }) => ({ id, name, media_type, ...(duration_ms !== undefined ? { duration_ms } : {}) })) } : {}),
    ...(answerImagesOk ? { answerImagesAllowed: true } : {}),
    ...(picturesOk ? { picturesAllowed: true } : {}),
    ...(editPictureOk ? { editPictureAllowed: true } : {}),
    ...(editPictureOk ? { editPictureOps } : {}),
    ...(editPictureOk ? { editPictureIds } : {}),
    ...(videosOk ? { videosAllowed: true } : {}),
    ...(picturesOk || videosOk ? { writePromptAllowed: true } : {}),
    ...(musicOk ? { musicAllowed: true } : {}),
    ...(musicEditOk ? { musicEditAllowed: true } : {}),
    ...(gated.musicSongOk ? { musicSongAllowed: true } : {}),
    ...(gated.musicMinorEditOk ? { musicMinorEditAllowed: true } : {}),
    ...(videoEditOk ? { videoEditAllowed: true } : {}),
    ...(gated.videoFrameToPictureOk ? { videoFrameToPictureAllowed: true } : {}),
    ...(filmOk ? { filmAllowed: true } : {}),
    ...(referenceVideoOk ? { referenceVideoAllowed: true } : {}),
    ...(itemRefOk ? { itemReferenceAllowed: true } : {}),
    ...(writingFormatOk ? { writingFormatAllowed: true } : {}),
    ...(voiceoverOk ? { voiceoverAllowed: true } : {}),
    ...(sceneOk ? { sceneAllowed: true } : {}),
    ...(inspiredVoiceOk ? { inspiredVoiceAllowed: true } : {}),
    ...(houseOk ? { houseAllowed: true, houseContext } : {}),
    ...(uptimeOk ? { uptimeAllowed: true } : {}),
    ...(paperlessOk ? { paperlessAllowed: true } : {}),
    ...(mealieOk ? { mealieAllowed: true } : {}),
    ...(mailOk ? { mailAllowed: true } : {}),
    ...(mailOk ? { mailListsAllowed: true } : {}),
    // INTEGRATION-READY-03: the reply guard also runs when mail or calendar is not ready for this person, but only
    // where the household turned it on (integrations.reply_guard_unlinked, off by default), so an off household pays
    // no extra light-model call at all.
    ...(() => {
      if (getHouseholdSettingValue(INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY) !== true) return {};
      let gap = false;
      try {
        gap = hasAccountGap({ actor, band, surface, surfaceClass, spoken: opts.spoken === true, bare }, { mailRoleAllowed: mailRoleOverride, calendarRoleAllowed: calendarRoleOverride });
      } catch {
        gap = false;
      }
      return gap ? { accountGap: true } : {};
    })(),
    ...(browserOk ? { browserAllowed: true } : {}),
    ...(assistantOk ? { assistantAllowed: true } : {}),
    ...(calendarOk ? { calendarAllowed: true } : {}),
    ...(codeOk ? { codeAllowed: true } : {}),
    ...(codeOk && opts.codePick ? { codePick: opts.codePick } : {}),
    ...(codeOk && attachedCodeSessionId ? { codeAttachedSessionId: attachedCodeSessionId } : {}),
    ...(householdIds.length > 0 ? { householdAllowed: householdIds } : {}),
    ...(musicBandOk ? { musicBandAllowed: true } : {}),
    ...(musicObject ? { musicObject: { kind: musicObject, ...(musicObjectRef ? { id: musicObjectRef.id } : {}) } } : {}),
    modelId: engineModelId,
    ...(engineModelId ? { engineModelId } : {}),
    signal,
    budget,
    ...(answerStyle !== "instant" ? { answerStyle } : {}),
    // RESEARCH-TIER-01: the admin's switch for Max's web research (research.max_web, default on).
    ...(answerStyle === "max" && getHouseholdSettingValue("research.max_web") === false ? { researchLibraryOnly: true } : {}),
    persona,
    answerVia,
    topicBlock: topicBlockForTurn(actor, band),
    languageLine: [replyLanguageLineFor(opts.replyLanguage, surfaceClass, band, { bare, background: Boolean(opts.background), code: Boolean(codeOk && attachedCodeSessionId) }) || (!bare && !opts.background && !(codeOk && attachedCodeSessionId) ? translationLineFor(getTranslationMode(actor.id, conversation.id), surfaceClass, band) : "") || companionLanguageLine(actor, persona.id, surfaceClass, band, { bare, background: Boolean(opts.background), code: Boolean(codeOk && attachedCodeSessionId) }) || (isWrittenAdultTurn(surfaceClass, band) ? languageLineFor(resolveLocale(actor), surfaceClass, band) : ""), capabilityNoteLine({ actor, band, surface, surfaceClass, spoken: opts.spoken === true, bare }, { mailRoleAllowed: mailRoleOverride, calendarRoleAllowed: calendarRoleOverride }), whisperLineFor(surfaceClass, band, isWhisperMode(actor.id, conversation.id)), isAdultBand(band) && !bare && !opts.background ? learningLine(actor.id, Date.now(), String(getHouseholdSettingValue("household.locale") ?? "en").split("-")[0]) : "", bare || opts.background ? "" : mentionLookupPrompt(temporary, conversation.id, actor.id, band), await liveSelfKnowledgeLine(text, actor, band).catch(() => "")].filter(Boolean).join("\n\n"),
    plan,
    planBasis,
    safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() },
    crisis: false,
    engineUnavailable: false,
    context: [],
    ...pageContextForTurn(conversation, surface, opts.pageContext),
    ...(castMentionsKept.length ? { castMentions: castMentionsKept } : {}),
    ...(composerHint ? { composerHint } : {}),
    ...(pickedSkill ? { pickedSkill } : {}),
    messages: [],
    proposals: [],
    outcomes: [],
    toolEvents: [],
    lastTools: [],
    generations: [],
    nodes: [],
    reply: null,
    ask: null,
    end: null,
    temporary,
    spoken: opts.spoken === true,
    ...(opts.background ? { background: opts.background } : {}),
    ...(opts.inbound ? { inbound: true } : {}),
    ...(opts.currentLocation ? { currentLocation: opts.currentLocation } : {}),
    ...(bare ? { bare: true } : {}),
    ...(supersedes ? { supersedes } : {}),
    ...(continuation ? { continuation } : {}),
    ...(opts.ephemeral === true ? { ephemeral: true } : {}),
    ...(tryPersona ? { tryDraft: true } : {}),
    ...(opts.trySkill ? { trySkill: opts.trySkill } : {}),
    startedAt,
    // Overwritten by the context node's own decideReasoning() whenever
    // `context` runs (machine.ts's own applyContext action). A code
    // review caught the previous comment here claiming nothing reads
    // this starting value outside `refused`/`blocked` - untrue: a
    // `commands`-matched turn (machine.ts's own `commandsMatched`
    // guard) goes straight from `commands` to `answer` to
    // `output_gate`, skipping `context` entirely, so `output_gate`
    // reads exactly this default live for that path. `emit: false`
    // is correct there regardless (a matched command never ran the
    // model, so there is no reasoning span to gate either way), but it
    // is load-bearing, not dead.
    reasoning: { emit: false, withheld_for: null },
  };
  // MN1: the morning note offers mail and calendar and nothing else.
  if (opts.background) state.budget = { ...state.budget, tools_offered: browserToolsFor(state.budget.tools_offered, true) };
  if (opts.background?.readonlyBrief === true) state.budget = { ...state.budget, tools_offered: state.budget.tools_offered.filter((id) => id === "mail" || id === "calendar") };

  const abortSignal = opts.signal ?? new AbortController().signal;
  const approvalOfferReply = approvalOffer && answeredCard === approvalOffer
    ? typedNo || (askAnswer && "approved" in askAnswer && !askAnswer.approved) ? "Okay, I'll keep asking." : "Okay, I won't ask before this anymore."
    : undefined;
  // A no on any other card is answered by code: left to the model, it claimed Home could not do the thing at all.
  const deniedReply = answeredCard?.kind === "confirm" && answeredCard.packageId !== "approval_offer" && !blockedPendingAnswer && isTypedRefusal(text)
    ? DENIED_REPLY : undefined;
  // HOME-08 capture sessions: a brain dump over several turns is answered by code, one line a turn, until "save it" or "cancel".
  let captureDecision = !approvalOfferReply && surface === "chat" && !temporary && !bare && opts.ephemeral !== true && !opts.background && opts.inbound !== true && !pendingAsk && !supersedes && !continuation && !(opts.images?.length) && !(opts.audio?.length)
    ? captureDecisionFor({ conversationId: conversation.id, actor, band, text }) ?? undefined : undefined;
  // The machine's safety node never runs for a capture turn, so its own deterministic floor runs here first. Anything but a plain pass
  // (refuse, crisis, credential, flagged) drops the capture, ends the open session without saving, and the normal machine answers.
  if (captureDecision) {
    const plain = await safetyNode(state, { utterance: text }, opts.signal ?? new AbortController().signal).then((r) => r.output !== undefined && r.output.safety.action === "allow" && !r.output.safety.flagged && !r.output.crisis && !r.output.credentialBlock && !r.output.quiet, () => false);
    if (!plain) { cancelCaptureSession(conversation.id, actor.id); captureDecision = undefined; }
  }

  // A code review (2026-09-22) caught this file running `safety` twice
  // on every ordinary turn - once here, untraced, to decide whether to
  // check for a resumable ask, and again as the machine's own first
  // state. Fixed by resolving ONLY the pending-ask lookup here (a DB
  // read plus a deterministic word match, not a safety evaluation) and
  // letting the machine's own `safety` state (its `hasPreConfirmed`
  // guard) decide everything from refuse/block through the resumed
  // continuation - the state record's own order ("the next turn's
  // safety state runs first, then the pending ask is consumed before
  // commands") still holds, now with one safety evaluation, traced
  // once, for every turn including a resumed one.
  const preConfirmed = resumedFormProposal
    ?? (approvalOffer ? undefined : pendingAsk ? (resumesAsk(pendingAsk, text, askAnswer && "approved" in askAnswer ? askAnswer : undefined, pendingAskDecision, !isAdultBand(band), latestTurnId) ?? undefined) : undefined);
  const confirmResumes = pendingAsk?.kind === "confirm" && preConfirmed !== undefined
    && (askAnswer !== undefined || pendingAsk.turnId === latestTurnId);
  // PREP-42: a tapped start runs with what its card stated, not with what the composer says now.
  if (preConfirmed && pendingAsk?.kind === "confirm") state.codeStart = pendingAsk.codeStart;
  let offerContext: BegunTurn["offerContext"];
  if (answeredCard?.kind === "confirm" && answeredCard.packageId !== "approval_offer" &&
      (typedYes || (askAnswer && "approved" in askAnswer && askAnswer.approved)) && preConfirmed && !askAnswer?.edit &&
      isAdultBand(band) && !speakerIsAnonymous(speaker) && surface === "chat" && !temporary && opts.ephemeral !== true &&
      !answeredCard.consequential && !answeredCard.tapOnly && !answeredCard.args.for) {
    const tool = answeredCard.packageId;
    const action = typeof answeredCard.args.action === "string" && answeredCard.args.action.length > 0 ? answeredCard.args.action : tool;
    if (!mandatoryConfirm(action, tool)) {
    let rules: Array<{ action: string; decision: "allow" | "ask" | "block" }> = [];
    rules = parsePlainRules(getPersonSettingValue(actor, "approvals.plain_rules"));
    if (rules.some((rule) => rule.decision === "ask") && plainRuleDecision(rules, `${tool}.${action}`) === "ask" && getHouseholdSettingValue(`tools.${tool}.mode`) !== "ask") {
      const history = approvalHistory(listOwnToolAudit(actor.id, 1000).reverse(), tool).map((entry) => ({ answer: entry.accepted ? "yes" as const : "no" as const, edited: entry.edited }));
      const count = unchangedStreak(history);
      if (offerDue({ streak: count, declinedRecently: !offerAllowedAgain(declinedOfferAt(actor.id, `${tool}:${action}`), Date.now()), restricted: false })) offerContext = { tool, action, count };
    }
    }
  }
  if (preConfirmed?.confirmationSummary) text = `${text}\n\n${preConfirmed.confirmationSummary}`;
  if (preConfirmed && askAnswer && pendingAsk?.kind === "confirm" && "approved" in askAnswer && pendingAsk.turnId && !takePendingAsk(conversation.id, pendingAsk.turnId)) {
    return { ok: false, result: { ok: false, status: 409, code: "ask_stale", error: "This confirmation is no longer waiting for an answer." } };
  }
  // THIN-7E (ASK-01): a standing `who` question is read as an answer by the commands node
  // (askNames.ts), so it is kept on the state although the stored ask is cleared just below.
  if (pendingAsk?.kind === "who") state.pendingWho = pendingAsk;
  // A confirm card survives unrelated later turns. Its explicit tap is
  // consumed below after its identity, expiry and current policy checks.
  // Other pending asks retain their established one-turn lifecycle.
  // Cleared either way a non-confirm pending ask existed: resumed (so it can't be
  // resumed twice, the stuck-question failure REPLY-FIND-01 already
  // named), declined (NEGATIVE_RE), or an unrelated new statement - the
  // state record's own "a negative or a new statement clears it."
  if (pendingAsk?.kind === "confirm" && pendingAsk.turnId && pendingAsk.actorId) {
    const explicitAnswer = askAnswer && "approved" in askAnswer && askAnswer.turn_id === pendingAsk.turnId;
    const typedAnswerOnLatestTurn = pendingAsk.turnId === latestTurnId;
    const resolved = (explicitAnswer && (!askAnswer.approved || preConfirmed)) || (typedAnswerOnLatestTurn && (confirmResumes || typedNo));
    if (resolved && pendingAsk.writeQueue?.length) {
      const [next, ...rest] = pendingAsk.writeQueue;
      // Keep the promoted item in the queue until the answer turn has
      // completed. finishTurn() then re-enters the ordinary machine with
      // this item as a fresh proposal, so current policy is evaluated again.
      setPendingAsk(conversation.id, { ...pendingAsk, writeQueue: [next!, ...rest], queueAdvance: true, queuePosition: (pendingAsk.queuePosition ?? 1) + 1, queueTotal: pendingAsk.queueTotal ?? pendingAsk.writeQueue.length + 1 });
    } else if (resolved) setPendingAsk(conversation.id, null);
    // Anything else said instead of answering drops the rest of a queue.
    else if ((pendingAsk.writeQueue?.length || pendingAsk.queueTotal) && !explicitAnswer) setPendingAsk(conversation.id, null);
    else if (explicitAnswer && !askAnswer.approved) setPendingAsk(conversation.id, null);
  } else if (pendingAsk || supersedes) setPendingAsk(conversation.id, null);

  // THIN-0C: acquired only after every early return above (an invalid
  // request or a stale tap acquires nothing), as the old path does.
  __t("preLease");
  const lease = trackFamilyTurn(trackChatTurn(actor.id, acquireTurnLease()));
  if (state.spoken) trackVoiceTurn(lease); // RV2: coding waits while a spoken turn is answered and heard
  try {
    const machineActor = createActor(turnMachine, { input: { turnState: state, abortSignal, preConfirmed } });
// Keep a lifetime error observer so XState cannot rethrow a late failure globally; the waiter still receives in-turn errors.
    machineActor.subscribe({ error: (error) => { if (abortSignal.aborted && !state.speculation) console.warn(`[turn] a node failed after the turn was stopped: ${error instanceof Error ? error.name : "unknown"}`); } });
    // Answering the stop-asking offer is the whole turn: no model or tool runs for it.
    if (!approvalOfferReply && !deniedReply && !captureDecision && !helperAnswered) machineActor.start();
    return { ok: true, value: { lease, state, machineActor, abortSignal, startedAt, temporary, conversationId: conversation.id, ...(offerContext ? { offerContext } : {}), ...(approvalOfferReply ? { approvalOfferReply } : {}), ...(deniedReply ? { deniedReply } : {}), ...(helperAnswered ? { helperAnswerReply: HELPER_ANSWER_ACK } : {}), ...(captureDecision ? { captureDecision } : {}) } };
  } catch (err) {
    lease.release();
    throw err;
  }
}

/** FORM-CHAT-HUB-01: a form Submit carries values, not words. The turn's user line is fixed wording, so whatever text the
 * client sent is never stored, traced or read (rule 6a). Applied by both entry points, before anything sees the text. */
function formSubmitText(text: string, opts: RunTurnNextOpts): string {
  return opts.ask_answer && "values" in opts.ask_answer ? ASK_SUBMITTED_LINE : text;
}

/** Awaits the machine to "done" and builds the turn's own TurnValue -
 * shared by runTurnNext() (awaited inline, as today) and
 * runTurnNextStream()'s own background run (awaited by its `tokens`
 * generator before it can complete, and raced against a live per-
 * sentence refusal that resolves faster - see below). Never logs the
 * turn itself: a streaming caller may already have logged a faster,
 * synchronously-built refusal by the time this settles, so logging is
 * each caller's own job, once. */
/** A held (speculative) run writes no pending ask until the final words confirm it; false means it was discarded. */
const runConfirmed = async (state: TurnState): Promise<boolean> => !state.speculation || await state.speculation.confirmed;

/** RESEARCH-AUTO-01: the household's deep-run slot belongs to the turn that claimed it, and both entry points share this one
 * running of the machine, so this is where it is freed - on the answer, on a refusal, on a timeout or engine failure and on a
 * cancel. Freeing nothing for a turn that never claimed it, and never freeing another turn's hold (a downgraded request). */
async function finishTurn(begun: BegunTurn): Promise<TurnValue> {
  try {
    if (begun.approvalOfferReply) return buildTurnValue(begun.state, begun.startedAt, "confirm", begun.approvalOfferReply);
    if (begun.helperAnswerReply) return buildTurnValue(begun.state, begun.startedAt, "policy", begun.helperAnswerReply);
    if (begun.captureDecision) return buildTurnValue(begun.state, begun.startedAt, "confirm", await runCaptureDecision({ decision: begun.captureDecision, conversationId: begun.conversationId, actor: begun.state.actor, text: begun.state.utterance, turnId: begun.state.turnId, surface: begun.state.surface }));
    const value = begun.deniedReply ? buildTurnValue(begun.state, begun.startedAt, "confirm", begun.deniedReply) : await runMachine(begun);
    const pending = await runConfirmed(begun.state) ? getPendingAsk(begun.conversationId) : null;
    if (pending?.kind === "confirm" && pending.queueAdvance && pending.writeQueue?.length && pending.actorId === begun.state.actor.id) {
      const [next, ...rest] = pending.writeQueue;
      // The card belongs to the turn that showed it, so a typed yes or no reaches it.
      const turnId = begun.state.turnId;
      const expiresAt = new Date(Date.now() + ASK_FORM_TTL_MS).toISOString();
      const promoted: PendingAsk = { ...next!, turnId, actorId: pending.actorId, expiresAt, writeQueue: rest.length ? rest : undefined };
      const position = pending.queuePosition ?? 2;
      const total = pending.queueTotal ?? position + rest.length;
      const prompt = `${next!.prompt} (${position} of ${total})`;
      promoted.prompt = prompt;
      delete promoted.queueAdvance;
      promoted.queuePosition = position;
      promoted.queueTotal = total;
      setPendingAsk(begun.conversationId, promoted);
      value.reply.text = `${value.reply.text}\n\n${prompt}`;
      value.source = "confirm";
      value.confirm = { package_id: promoted.packageId, open: true, prompt, turn_id: turnId, expires_at: expiresAt };
    }
    return value;
  } finally {
    releaseDeepRun(begun.state.turnId);
  }
}

async function runMachine(begun: BegunTurn): Promise<TurnValue> {
  const { state, machineActor, abortSignal, startedAt, temporary, conversationId } = begun;
  // A code review caught the first cut of this split letting a bug
  // anywhere below (buildTurnValue, the trace bookkeeping) fall into the
  // SAME catch runTurnNext() uses for this one - masking a real
  // application defect as a generic 503 "unavailable" instead of letting
  // it surface distinctly, unlike the pre-refactor single-function
  // runTurnNext(), whose own try/catch only ever wrapped this waitFor()
  // call. TurnMachineTimeout is the one thing this function itself ever
  // throws for a caught error; every caller checks for it specifically
  // rather than swallowing anything else this function might throw.
  // THIN-0C: the old path engages the lease before routing, so a turn
  // that fails after the engine was reached still counts as household
  // activity (the old engine file's lease.engage()). Same here on the failure
  // paths: engage when the context or model node had run.
  const engageIfEngineReached = () => {
    if (state.nodes.some((n) => n.node === "context" || n.node === "model")) begun.lease.engage();
  };
  const finalSnapshot = await waitFor(machineActor, (s) => s.status === "done", { timeout: turnTotalWaitMs(state), signal: abortSignal }).catch((err: unknown) => {
    engageIfEngineReached();
    throw new TurnMachineTimeout(`turn machine failed: ${(err as Error).message}`);
  });
  const finalState = finalSnapshot.value as string;
  if (state.engineUnavailable) {
    engageIfEngineReached();
    throw new EngineUnavailableTurnError(engineUnavailableLine(state));
  }

  // A code review (2026-09-22) caught TraceRecorder.skip() never
  // called anywhere - a turn that never reaches, say, `tool` (no tool
  // call this turn) left stats.nodes[] with only the nodes that
  // actually ran, short of the acceptance criterion's "all eight nodes
  // present (ran or skipped)". Checked one at a time, never an array
  // (the rule-budget lint's word-list check is syntactic: a 3+-string
  // array trips it whatever it holds, the same reason messages.ts's
  // windowRoleFromId() and nodes/answer.ts's policyRefusalLine() are
  // written this way too).
  const trace = (finalSnapshot.context as { trace: TraceRecorder }).trace;
  if (state.sceneCounts) trace.setSceneCounts("context", state.sceneCounts);
  const ranNodes = new Set(state.nodes.map((n) => n.node));
  if (!ranNodes.has("safety")) trace.skip("safety", "not reached this turn");
  if (!ranNodes.has("commands")) trace.skip("commands", "not reached this turn");
  if (!ranNodes.has("context")) trace.skip("context", "not reached this turn");
  if (!ranNodes.has("model")) trace.skip("model", "not reached this turn");
  if (!ranNodes.has("policy")) trace.skip("policy", "not reached this turn");
  if (!ranNodes.has("tool")) trace.skip("tool", "not reached this turn");
  if (!ranNodes.has("answer")) trace.skip("answer", "not reached this turn");
  if (!ranNodes.has("output_gate")) trace.skip("output_gate", "not reached this turn");
  state.nodes = trace.nodes();
  // THIN-0C: a turn that reached the context or model node used the
  // engine; engaging makes the release count as household activity (the
  // judge's idle window), as the old path's lease.engage() does.
  if (ranNodes.has("context") || ranNodes.has("model")) begun.lease.engage();

  const contextSegments = await measuredContextSegments(state);

  let value: TurnValue;
  if (finalState === "asked") {
    const ask = state.ask;
    const promptText = ask?.prompt ?? "Want me to go ahead?";
    // The state record's own "stores the pending ask on the
    // conversation as today": the machine only set it on TurnState
    // (machine.ts's own parkAsk action); persisting it is turnNext.ts's
    // job, the same place the old path's own equivalent write happens.
    // `temporary`/`conversationId` here are the values beginTurn()
    // captured before the machine ever ran, never `state.temporary`/
    // `state.conversationId` (a code review: nodes/context.ts re-
    // resolves the conversation every turn and can overwrite
    // `state.temporary` from that second resolution's own result).
    //
    // APPROVE-CARD-01: `turnId` is stamped onto the persisted ask here,
    // this turn's own `state.turnId` - the id resumesAsk() matches a
    // button tap's `ask_answer.turn_id` against, so a stale card (a
    // second ask parked since this one was shown) can never approve the
    // wrong action. Not set when temporary: setPendingAsk()/
    // getPendingAsk() are no-ops for a temporary conversation, so
    // nothing is ever actually resumable there - a card promising one
    // would lie (a pre-existing gap, filed separately, not fixed here).
    // A "pending" outcome is recorded too, `via: "confirm"` (this path
    // had none at all before - a real gap, unlike the old path's own
    // equivalent park which already retains one): it's what a reload's
    // grounding/composer read of this turn's outcomes sees, the same
    // "the trace should say what actually happened" reasoning as every
    // other outcome this file already retains.
    if (ask) {
      // FORM-CHAT-HUB-01 (rule 6a): no outcome for a drawn form, and a confirm parked after a form Submit keeps the submitted values out of it.
      if (!ask.fields) state.outcomes.push(outcomeOf({ callId: `${state.turnId}:confirm`, packageId: ask.packageId, status: "pending", args: ask.fromForm ? {} : ask.args, via: "confirm", userMessage: promptText }));
    }
    // HUM-97: backstop for a tool that asks on its own; a turn given heard words saves no ask.
    if (ask && !temporary && !state.ephemeral && !tookMediaTurn(state.turnId) && await runConfirmed(state)) {
      const queueTotal = ask.writeQueue?.length ? ask.writeQueue.length + 1 : undefined;
      const prompt = queueTotal ? `${ask.prompt} (1 of ${queueTotal})` : ask.prompt;
      setPendingAsk(conversationId, { ...ask, prompt, queuePosition: queueTotal ? 1 : undefined, queueTotal, turnId: state.turnId, actorId: state.actor.id, expiresAt: ask.expiresAt ?? new Date(Date.now() + ASK_FORM_TTL_MS).toISOString(), capabilities: ask.capabilities, consequential: ask.consequential });
    }
    value = buildTurnValue(state, startedAt, "confirm", ask?.writeQueue?.length ? `${promptText} (1 of ${ask.writeQueue.length + 1})` : promptText, undefined, undefined, undefined, contextSegments);
    const editableFields = ask && !ask.fields && !ask.fromForm ? cardEditableFields(ask.args) : [];
    if (ask && !ask.fields && !temporary && !state.ephemeral) value.confirm = { package_id: ask.packageId, open: true, ...(editableFields.length ? { fields: editableFields } : { prompt: promptText }) };
    if (ask?.fields && ask.expiresAt && !temporary && !state.ephemeral) value.ask = { turn_id: state.turnId, prompt: ask.prompt, fields: ask.fields, expires_at: ask.expiresAt };
  } else if (finalState === "refused") {
    // A review caught this reading `step` (SafetyOutput there, not
    // OutputGateOutput - a safety refusal parks in `refused` straight
    // from `safety`'s own onDone, before `output_gate` ever runs) for a
    // `.text` field it can never have: the fixed refusal line is the
    // only text this path produces, written here directly instead of a
    // fallback that implied a different source that doesn't exist.
    value = buildTurnValue(state, startedAt, "safety_refuse", "I can't help with that.", undefined, undefined, undefined, contextSegments);
  } else if (finalState === "blocked") {
    // HOME-05: quiet time is the other way the safety node ends a turn here; its line is fixed and localized, never model-written.
    value = buildTurnValue(state, startedAt, "policy", state.quietTime ? quietTimeReply(state.actor, state.quietTime.opensAt) : "Keep passwords and keys in Credentials, not in chat.", undefined, undefined, undefined, contextSegments);
  } else {
    const gateOutput = (finalSnapshot.context as { step: unknown }).step as { refused?: boolean; text?: string; speech?: string; language?: string; reasoningOut?: string; sources?: Source[] };
    // The last outcome's own `via` (commands.ts/tool.ts both tag it)
    // names which node actually produced the reply - a review caught
    // the previous version guessing "plugin" vs "model" from
    // outcomes.length alone, which stayed 0 for a matched command
    // (recordCommandOutcome, machine.ts, now pushes its outcome too).
    // A second review caught this ALSO forcing source to "confirm"
    // whenever preConfirmed was set: the old engine file's own reference
    // builder reports "plugin" (with plugin_id) for a confirmed
    // action that actually ran, "confirm" only for the bare
    // acknowledgment lines that never touch a package - lastVia
    // already reads "tool_call" for a preConfirmed action the SAME
    // way it does for any other, so no separate case is needed here;
    // forcing "confirm" only hid the package id buildTurnValue()
    // (below) needs to attach plugin_id at all.
    // A live run caught this treating "pattern" (a bundled package's
    // own literal-pattern match, e.g. "remember that X") the same as
    // "command" (a household's own custom command, matchCommand): the
    // old path's own convention is source "plugin"/plugin_id for a
    // bundled package match, whatever matched it (literal pattern,
    // Tier 2, or a tool call - the old engine file's own source: "plugin"
    // sites all report plugin_id, never command_id, for any of
    // these), and "command"/command_id only for a genuine
    // household-defined command (commands.ts's own custom.id branch).
    // Both commands.ts vias reach `answer` the identical way, so only
    // the source label here needed correcting, not the machine.
    const lastVia = state.outcomes.at(-1)?.via;
    const failedPattern = state.outcomes.some((outcome) => outcome.via === "pattern" && outcome.status === "failed");
    // THIN-7E: the answer to a who question is a "confirm", as the old engine reported it.
    const source: TurnValue["source"] = state.whoAnswer || state.offer ? "confirm" : failedPattern ? "model" : lastVia === "command" ? "command" : lastVia === "pattern" || lastVia === "tool_call" || lastVia === "forced" ? "plugin" : "model";
    // GENUI-13c: a block still waiting when the answer ends goes after the reply; stamped before the value is built so
    // the stored `blocks` carry where each one sits.
    // GENUI-05: the picture gallery is one of the turn's blocks, so the picture pipeline settles first (a gallery that
    // finished late is then placed after the reply with the rest); an answer that is not kept stores no pictures.
    // IMGQ-09 (b): the first pass offered show_images and answered in text with no tool call; ask once more, after the
    // reply has streamed, and append a gallery only if the model calls the tool (auto, never forced). Adult offer path only.
    const replyKept = !gateOutput?.refused && !state.failedGenerationReply && (gateOutput?.text ?? "").trim().length > 0;
    const outcomesPermitImageReAsk = state.outcomes.every((outcome) =>
      outcome.status === "succeeded" && outcome.packageId !== SHOW_IMAGES_TOOL_ID && isLookupPackage(outcome.packageId),
    );
    const automaticLeadGallery = state.answerImages?.automaticLead === true && !!state.answerImages.block;
    if (state.answerImagesAllowed && process.env.MAIPAI_IMGQ09_REASK !== "0" && replyKept && !automaticLeadGallery && !state.continuation && !state.whoAnswer && outcomesPermitImageReAsk && state.lastTools.some((t) => t.id === SHOW_IMAGES_TOOL_ID)) {
      const again = await reAskForShowImages(state, gateOutput?.text ?? "", abortSignal);
      if (again) startAnswerImages(state, again.subject, again.kind, again.callId, again.subjects);
    }
    await settleAnswerImages(state, { keep: replyKept });
    // INTEGRATION-READY-02: when the answer node's effect check ran, its words are the reply a streamed turn stores.
    const rawGateText = state.effectCheckedText ?? gateOutput?.text ?? "";
    // The model composed the reply after a tool call too, so its links are checked the same way.
    const modelWrote = source === "model" || lastVia === "tool_call" || lastVia === "forced";
    const gateText = modelWrote ? cleanReplyLinks(rawGateText, (gateOutput?.sources ?? []).map((item) => item.url), [ ...(state.messages ?? []).map((message) => message.content), ...(state.outcomes ?? []).map((outcome) => JSON.stringify(outcome.result ?? outcome.userMessage ?? "")) ]) : rawGateText;
    settleAnswerBlocks(state, gateText);
    value = buildTurnValue(state, startedAt, source, gateText, gateOutput?.speech, gateOutput?.reasoningOut, gateOutput?.sources, contextSegments, gateOutput?.language);
    // AUTO-04: the marker, or the same words as the delivered result (same text, or a token overlap above 0.9): nothing is stored or shown.
    if (state.background?.scheduledPreviousResult !== undefined && (gateText.trim() === "<scheduled-unchanged>" || isMateriallyUnchanged(state.background.scheduledPreviousResult, gateText))) {
      value.scheduled_unchanged = true;
      value.reply.text = "";
    }
    // 2026-10-03: after a successful tool call the reply is the model's
    // own composition, not a package's canned line. The stats stay on
    // source "plugin" (per-package counts), and routing tier "tool"
    // marks the row so the history window gives the reply back as the
    // assistant's own words instead of a bracketed note the model
    // imitated as its next reply ("[Web Search answered: ...]").
    const lastGeneration = state.generations.at(-1);
    if (source === "plugin" && lastVia === "tool_call" && state.outcomes.at(-1)?.status === "succeeded" && lastGeneration?.reason === "phrasing" && !lastGeneration.error) value.routing = { tier: "tool", score: 1 };
  }
  if (begun.offerContext && !begun.temporary && !state.ephemeral) {
    const id = newConversationTurnId();
    const line = `You've said yes ${begun.offerContext.count} times in a row. Should I stop asking before this?`;
    value.reply.text = `${value.reply.text} ${line}`;
    value.confirm = { package_id: "approval_offer", open: true, turn_id: id };
    setPendingAsk(begun.conversationId, { kind: "confirm", packageId: "approval_offer", args: { offer_tool: begun.offerContext.tool, offer_action: begun.offerContext.action }, prompt: line, turnId: id, actorId: state.actor.id, expiresAt: new Date(Date.now() + ASK_FORM_TTL_MS).toISOString() });
  }
  return finalizeNextReply(state, value);
}

/** THIN-0I (rules 12 and 14): the tail of the old path's finalizeReply()
 * on the default path - a known constant reply (the remember
 * confirmation, a safety refusal) comes from the active companion's own
 * pool or the shared one, through the same variedConstantReply()
 * the old engine file itself uses, never a second copy of the pools. Runs
 * after the output gate, exactly where the old path varies its own text:
 * every variant is a fixed, hand-written line from replyVariation.ts,
 * never model text, so nothing here loosens the gate for anyone.
 * `state.persona` is the persona beginTurn() resolved for this turn
 * (DEFAULT_PERSONA in a temporary chat), so the pool matches the
 * companion the system prompt was built under even when the person
 * switches companion mid-turn. The model's own text passes through
 * untouched (the old path's sentence-case opener is not ported: an
 * adult's written reply stays exactly as generated). An authored speech
 * text that differs from the visible text is kept as authored, the old
 * path's own rule, and on a spoken turn passes the one normalizer.
 *
 * THIN-0J (rule 12): a spoken-class turn (robot, pod, phone, or a chat
 * turn the client flags as spoken) also gets the old path's server-side
 * speech text, through the same speechTextFor() the old engine file uses: the
 * varied text normalized for speaking, or the robot's first-sentence
 * projection normalized the same way. A written or glance turn keeps whatever speech its own
 * node authored (none for the model's text), so a written adult reply
 * is exactly what it was before this port. */
async function finalizeNextReply(state: TurnState, rawValue: TurnValue): Promise<TurnValue> {
  // REG-02: the composer, never the model, adds nonverbal cues, and only to the spoken rendering; a tag the model wrote is dropped from the reply.
  // WHISPER-01: a whispered reply is noted for the speech route, and the tag is never shown or stored.
  const seen = (check: (text: string) => boolean) => check(rawValue.reply.text) || (rawValue.reply.speech !== undefined && check(rawValue.reply.speech));
  // HUM-44: a whispered line gets a whispered reply, this reply only; the conversation's own whisper mode is left alone.
  if (state.voiceCues?.some((cue) => cue.cue === "whisper")) markWhisperTurn(state.turnId);
  if (seen(hasNormalVoiceTag)) noteWhisperTag("normal", state.turnId, state.actor.id, state.conversationId);
  else if (seen(hasWhisperTag)) noteWhisperTag("whisper", state.turnId, state.actor.id, state.conversationId);
  const taggedText = stripWhisperTags(stripCueTags(rawValue.reply.text));
  let cleanText = rawValue.source === "model" ? trimClosers(taggedText) : taggedText;
  const cleanSpeech = rawValue.reply.speech === undefined ? undefined : stripWhisperTags(stripCueTags(rawValue.reply.speech));
  const value = cleanText === rawValue.reply.text && cleanSpeech === rawValue.reply.speech ? rawValue : { ...rawValue, reply: { ...rawValue.reply, text: cleanText, ...(cleanSpeech === undefined ? {} : { speech: cleanSpeech }) } };
  const spokenTurn = surfaceClassOf(state.surface, state.spoken) === "spoken";
  let { text, speech } = value.reply;
  // IMPRESSION-02: a declined impression (a person from this home, or a real person for a minor) is answered by the refusal itself, whatever the model drafted.
  let declined = declinedImpressionReply(state.outcomes);
  // The model may skip the tool: a request to imitate someone from this home is refused here too, by the code, not by a prompt.
  if (!declined && (state.surface === "chat" || state.surface === "robot") && !state.outcomes.some((o) => o.packageId === "impression")) {
    const { asksImpressionOfHouseholdMember, hasImpressionCue } = await import("@/lib/impressionTool");
    if (asksImpressionOfHouseholdMember(state.actor, state.utterance)) declined = FAMILY_REPLY;
    // A teen or child gets no real person (SAFETY.md): when the tool was skipped nothing says the name is a made-up character, so the answer asks who they would like.
    else if (turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId) !== "adult" && hasImpressionCue(state.utterance) && !currentImpression(state.conversationId)) declined = REAL_PERSON_REPLY;
  }
  if (declined) { text = declined; if (speech !== undefined) speech = declined; }
  let voice = value.reply.voice;
  // IMPRESSION-02: the synth being impersonated speaks in its own voice, already on the turn that started it (the persona was fixed before the tool ran).
  if (!voice && spokenTurn) {
    const held = currentImpression(state.conversationId);
    const own = held?.synthId ? companionOwnVoice(held.synthId) : undefined;
    if (own) voice = own;
  }
  if (value.reply.language) {
    const language = value.reply.language;
    const voices = await getOfferedVoices();
    const householdVoiceId = voiceForSpeech({ actor: state.actor, deviceId: state.deviceId, band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId) });
    const householdVoice = voices?.find((candidate) => candidate.id === householdVoiceId || candidate.id.endsWith(`-${householdVoiceId}`));
    const matching = voices?.find((candidate) => voiceMatchesLanguage(language, candidate.language));
    if (householdVoice && voiceMatchesLanguage(language, householdVoice.language)) {
      voice = householdVoice.id;
    } else if (matching) {
      voice = matching.id;
    } else {
      // Issue 58: no voice for that language. The translation stays on screen; what is spoken says why it is not read aloud.
      const languageName = new Intl.DisplayNames(["en"], { type: "language" }).of(language) || language;
      speech = `Here it is in ${languageName}. There is no ${languageName} voice installed, so it is on the screen.`;
      if (spokenTurn) text = `${text}\n\nNo ${languageName} voice is installed, so this was not read aloud.`;
    }
  }
  // An authored speech text is kept as authored, and on a spoken turn it
  // is normalized like every other spoken text (one normalizer).
  if (speech !== undefined && speech !== text) return spokenTurn ? { ...value, reply: { ...value.reply, text, speech: speechTextFor(state.surface, text, speech, state.persona.clock_style), ...(voice ? { voice } : {}) } } : { ...value, reply: { ...value.reply, text, speech, ...(voice ? { voice } : {}) } };
  const variedText = variedConstantReply(state.actor.id, value.source, text, state.persona.id);
  if (spokenTurn) {
    // A speech that only repeated the text follows the varied text (a review).
    return { ...value, reply: { ...value.reply, text: variedText, speech: speechTextFor(state.surface, variedText, speech === undefined ? undefined : variedText, state.persona.clock_style), ...(voice ? { voice } : {}) } };
  }
  if (variedText === text) return value;
  return { ...value, reply: { ...value.reply, text: variedText, ...(speech === undefined ? {} : { speech: variedText }), ...(voice ? { voice } : {}) } };
}

class EngineUnavailableTurnError extends Error {
  constructor(message: string) { super(message); }
}

/** The one line for "the AI isn't running", for the precheck in
 * beginTurn() and for a model node that found the engine gone mid-turn.
 * THIN-1C (docs/design/RULES.md rule 6; fixes part of getmaipai/home#203):
 * when the Stack itself refused the chat role just now (a 503 with its
 * reason - the machine was low on memory), a written chat turn says so
 * in the household's wording and asks for a retry in a moment, instead
 * of a line that reads as if nothing is running at all; the health row
 * carries the identical line (roleHealth.ts). A spoken turn and every
 * non-chat surface keep their fixed line exactly (rule 0: nothing here
 * changes how a spoken turn is shaped). */
function engineUnavailableLine(state: Pick<TurnState, "spoken" | "surface" | "actor">): string {
  if (state.spoken || state.surface !== "chat") return "I can't think right now. I've told the grown-ups.";
  const refusal = stackRefusal("chat");
  if (!refusal) return "MaiPai's AI isn't running right now.";
  // CHAT-CALM-ERRORS-01b (design section 8): a child gets the band's short
  // line for the same kind; a teen and an adult the household line.
  return speakerAgeBand(state.actor, new Date()) === "child" ? FAILURE_COPY[refusal.kind].minor : refusal.household;
}

/** runTurnNext() always resolves the whole reply: a failure or an "immediate" value, never a stream. */
export type TurnImmediateResult = TurnFailure | Extract<TurnStreamResult, { kind: "immediate" }>;

// COMPANIONS-APP-01: the person's own pick, unless its type is above theirs (a stale or hand-written value): then the plain default.
function ownPersona(actor: PersonRow): Persona {
  const picked = resolvePersona(getPersonSettingValue(actor, "persona.active_id"));
  return companionFits(speakerAgeBand(actor, new Date()), picked.floor) ? picked : DEFAULT_PERSONA;
}

// COMPANIONS-PICK-01: the companion picked for this chat, when the person's type still allows it; otherwise the person's own pick.
export function conversationPersona(actor: PersonRow, companionId: string | null | undefined): Persona {
  if (!companionAreaOn(actor)) return DEFAULT_PERSONA;
  if (!companionId) return ownPersona(actor);
  const picked = resolvePersona(companionId);
  return picked.id === companionId && mayUseCompanion(actor, picked) ? picked : ownPersona(actor);
}

// COMP-04b: a mention is a one-turn guest pick. Invalid or unavailable ids
// silently defer to the conversation's existing pick at the call site.
export function mentionedConversationPersona(actor: PersonRow, companionId: string): Persona | null {
  if (!companionAreaOn(actor)) return null;
  const picked = resolvePersona(companionId);
  return picked.id === companionId && mayUseCompanion(actor, picked) ? picked : null;
}

// ROBOT-COMPANION-01: the persona of the companion assigned to this robot, or null.
function resolveRobotPersona(deviceId: string, actor?: import("@/types").PersonRow) {
  const companion = robotCompanionOf(deviceId);
  return companion ? resolvePersona(companion.id) : null;
}


export async function runTurnNext(actor: PersonRow, surface: Surface, text: string, opts: RunTurnNextOpts = {}): Promise<TurnImmediateResult> {
  text = formSubmitText(text, opts);
  // SHB-03: a bot's spoken unlock code is checked and masked here, before the model, the turn record or any trace.
  text = takeCodeFromRobotWords(surface, text, opts.deviceId);
  const begun = await beginTurn(actor, surface, text, opts);
  if (!begun.ok) return begun.result;
  const { state, lease } = begun.value;
  let value: TurnValue;
  try {
    value = await finishTurn(begun.value);
  } catch (err) {
    lease.release();
    if (err instanceof EngineUnavailableTurnError) logFailedTurn(state, actor, surface, text, failedTurnValue(state, begun.value.startedAt));
    // Only the machine's own timeout/abort becomes a 503 "unavailable" -
    // anything else finishTurn() might throw (a real bug in buildTurnValue,
    // the trace bookkeeping) propagates uncaught, exactly as it did
    // before this file's beginTurn()/finishTurn() split, rather than
    // being silently reported as an engine outage.
    if (err instanceof EngineUnavailableTurnError) return { ok: false, status: 503, code: "engine_unavailable", error: err.message };
    if (err instanceof TurnMachineTimeout) return { ok: false, status: 503, code: "unavailable", error: err.message };
    throw err;
  }
  try {
    logResult(state, actor, surface, text, value);
  } finally {
    lease.release();
  }
  // TOOL-EVENTS-01(b): omitted entirely (not an empty array) when this
  // turn ran no tool - routes/turn.ts spreads it in only when present,
  // so a turn with nothing to report costs nothing on the wire.
  return { ok: true, kind: "immediate", value, signal: state.signal, ...(state.toolEvents.length > 0 ? { toolEvents: state.toolEvents } : {}) };
}

/** The async-generator side of a text delivery queue (a `StatusChannel<
 * string>`, StreamGate's own `release`/`onDone` callbacks feeding it
 * eagerly, independent of whether anything is pulling yet - a code
 * review caught an earlier cut hand-rolling a second, near-identical
 * push/pull queue here instead of reusing StatusChannel's own generic
 * one, the "one definition, one place" org standard exists for exactly
 * this). Drains one item at a time via the channel's own `next()`
 * rather than its `drain()` (statusChannel.ts's own comment: `drain()`
 * exists so a status ahead of a delta lands ahead of it on the wire, an
 * ordering concern this text-only queue has no equivalent of). */
async function* drainDeltaQueue(channel: StatusChannel<string>): AsyncGenerator<string, void, void> {
  for (;;) {
    const item = await channel.next();
    if (item === null) return;
    yield item;
  }
}

/** STREAM-NEXT-01: the streaming twin of runTurnNext() - the same
 * prelude (beginTurn()) and the same machine (finishTurn()), but
 * returns a "stream" kind TurnStreamResult before the machine is
 * anywhere near done, so routes/turn.ts's existing stream branch
 * (ResumeSession, streamResponse, streamTurnEvents()) can relay a live
 * status line and gated sentences, the same contract runTurnStream()
 * (the old engine file) already fulfills for the old path - no second
 * transport. state.status is the identical StatusChannel/"status" wire
 * event the old path already streams; nodes/tool.ts pushes the same
 * "On it." line onto it the old engine file's own runTurnStream() does,
 * before the search itself starts. state.streamGate (outputGate.ts) is
 * what nodes/model.ts's own runOneGeneration() pushes raw deltas into
 * and what nodes/output_gate itself reads back instead of re-evaluating
 * the whole reply - see both files' own headers for why.
 *
 * A refused sentence is read back from the gate and thrown here
 * (`StreamSafetyRefusal`, the identical class and wire behavior the old
 * path's own gateOutputSafety() already uses) the moment the delivery
 * queue closes on it - never waiting for the rest of that generation or
 * the machine to finish, since the household has already stopped
 * seeing more text by then (StreamGate.push() itself stops releasing
 * the instant it refuses) and letting the model keep grinding in the
 * background is no reason to also delay the wire's own error event.
 * finalize() mirrors this: a refusal is built and logged synchronously,
 * right there, from the same fixed line finishTurn()'s own "refused"
 * branch would eventually produce (state.crisis/state.safety are set
 * long before generation even starts, so nothing later can change it) -
 * the machine keeps running in the background regardless (nothing here
 * cancels it), but its own eventual finishTurn() completion checks
 * `finalizedValue` first and never logs a second time. */
export async function runTurnNextStream(actor: PersonRow, surface: Surface, text: string, opts: RunTurnNextOpts = {}): Promise<TurnStreamResult> {
  text = formSubmitText(text, opts);
  // SHB-03: a bot's spoken unlock code is checked and masked here, before the model, the turn record or any trace.
  text = takeCodeFromRobotWords(surface, text, opts.deviceId);
  const begun = await beginTurn(actor, surface, text, opts);
  if (!begun.ok) return begun.result;
  // THIN-0C: anything below that throws before machineDone exists (its
  // .finally is the normal release) must not leak the lease; release()
  // is idempotent, so the normal path is unaffected.
  try {
    return startStream(actor, surface, text, begun.value);
  } catch (err) {
    begun.value.lease.release();
    throw err;
  }
}

function startStream(actor: PersonRow, surface: Surface, text: string, begunValue: BegunTurn): TurnStreamResult {
  const begun = { ok: true as const, value: begunValue };
  const { state, startedAt } = begun.value;

  const status = new StatusChannel();
  state.status = status;
  // STATUS-PHRASES-01: the very first thing a live client sees, before
  // any node has even run - the frontend's own "Thinking…" fallback
  // (chatTurnActivity.ts, shown only when no status event has arrived
  // yet) never looked missing precisely because nothing emitted this
  // moment before. Read back the instant it streams, same as every
  // other status line here.
  status.emit({ type: "status", text: pickStatusPhrase(state.conversationId, "thinking", state.persona), stage: "thinking" });
  // FEEL-9: the one silent cue this turn raises (a glance at a greeting, a lean-in when there is a thread to offer), never twice inside the gap,
  // and none for a child during quiet hours. The web avatar and a robot body show the same name.
  {
    const cue = turnCueFor({ primaryAct: state.signal?.primary_act ?? "", threadOffered: state.planBasis?.threadOffered === true });
    const childAtNight = turnAgeBand(surface, actor, state.speakerEvidence, new Date(), state.deviceId) === "child" && quietHours(actor, new Date()).active;
    if (cue && !childAtNight && cueMayFire(state.conversationId)) status.emit({ type: "cue", cue });
  }

  const queue = new StatusChannel<string>();
  const band = turnAgeBand(surface, actor, state.speakerEvidence, new Date(), state.deviceId); // THIN-0N
  // ANSWER-IMG-02: released text passes the picture placer on its way out,
  // which marks the paragraph boundary the picture set goes after.
  const placer = new AnswerImagePlacer(state, (text) => queue.emit(text));
  state.releaseAutoLeadText = (withImage) => placer.releaseAutomaticLead(withImage);
  const gate = new StreamGate(
    band,
    actor,
    state.turnId,
    (sentence) => placer.push(sentence),
    // onRefuse fires the instant a sentence refuses, DURING the model's
    // own generation - closing the queue here (not only from onDone,
    // below) is what lets tokens() stop waiting and throw right away,
    // rather than only once runOneGeneration()'s own draining loop
    // eventually reaches the end of a generation nothing told it to cut
    // short. Idempotent alongside onDone: whichever fires first wins.
    () => queue.close(),
    () => queue.close(),
    // THIN-5B: reasoning released by the gate goes out as its own event.
    { releaseReasoning: (text) => status.emit({ type: "reasoning", text }), grain: gateGrainFor(band, surface, state.spoken), dropTrailingQuestion: () => state.planBasis?.askBackIgnored === true && state.plan.moves.ask_back === "forbidden" },
  );
  state.streamGate = gate;

  let finishedValue: TurnValue | undefined;
  let finalizedValue: TurnValue | undefined;
  let failedValue: TurnValue | undefined;
  let backgroundError: Error | undefined;

  // STT-SMARTTURN-01: a speculative run stores nothing until the final transcript confirms it; a discarded run never logs.
  const mayStore = async (): Promise<boolean> => !state.speculation || await state.speculation.confirmed;
  // The synchronous view for finalize(): a held run stores nothing; a discard settles this before the abort reaches the stream.
  let storeAllowed = !state.speculation;
  void state.speculation?.confirmed.then((ok) => { storeAllowed = ok; });
  const machineDone: Promise<void> = finishTurn(begun.value)
    .then(async (value) => {
      finishedValue = value;
      if (!finalizedValue && await mayStore()) {
        finalizedValue = value;
        logResult(state, actor, surface, text, value);
      }
    })
    .catch(async (err) => {
      backgroundError = err instanceof Error ? err : new Error(String(err));
      // CHAT-CALM-ERRORS-01b: the engine went away mid-turn; the turn is
      // stored as failed unless a refusal already finalized it.
      if (err instanceof EngineUnavailableTurnError && !finalizedValue && await mayStore()) {
        failedValue = failedTurnValue(state, startedAt);
        finalizedValue = failedValue;
        logFailedTurn(state, actor, surface, text, failedValue);
      }
    })
    .finally(async () => {
      begun.value.lease.release(); // THIN-0C: after the turn is logged (or failed), never before
      gate.finish(); // safety net - idempotent; closes the queue via onDone when model.ts's own successful-round finish() never ran (a generation failure before any drained, or an engine timeout)
      await gate.settled(); // text parked for the minor-content judge is released or refused before the queue closes
      status.close();
      queue.close(); // idempotent
    });

  async function* tokens(): AsyncGenerator<string, StreamOutcome, void> {
    for await (const chunk of drainDeltaQueue(queue)) yield chunk;
    const result = gate.result();
    if (result.refused) throw new StreamSafetyRefusal(result.refused);
    await machineDone;
    if (state.engineUnavailable) {
      const value = failedValue ?? failedTurnValue(state, startedAt);
      throw new StreamUnavailable(engineUnavailableLine(state), "engine_unavailable", failureDetailFor(state, value));
    }
    if (backgroundError) throw new StreamUnavailable(backgroundError.message);
    return result.lastFlagged;
  }

  return {
    ok: true,
    kind: "stream",
    conversationId: state.conversationId,
    turnId: state.turnId,
    answerMetadata: state.ephemeral || state.tryDraft ? undefined : withSkill(answeredByFor(state.persona, state.surface === "robot" ? "device" : state.answerVia ?? "conversation"), skillUsed(state)),
    servedModel: reportedServedModel(state.modelId ?? state.engineModelId),
    signal: state.signal,
    startedAt,
    cueSuppressed: state.signal.target === "hub" && state.signal.repair !== "none",
    // TOOL-EVENTS-02: the live array `nodes/tool.ts` pushes onto as the
    // machine's own tool round runs - a reference, not a snapshot, so
    // streamTurnEvents() (routes/turn.ts) reads it already populated by
    // the time it looks, right after that round's one synchronous
    // transition and strictly before the phrasing round's first delta.
    // Found live: TOOL-EVENTS-01(b) only ever wired this into the
    // "immediate" kind above, never "stream" - STREAM-NEXT-01 later made
    // every live turn return "stream", so a real search on a live chat
    // never carried a tool_call/tool_result at all until this.
    toolEvents: state.toolEvents,
    afterRelease: (reply) => { void checkReleasedSpecifics(state, text, reply).catch(() => {}); },
    // GENUI-13c and GENUI-05: the blocks the one placer put in the reply (a picture gallery is one), read by the wire
    // as it relays the released text (routes/turn.ts's streamTurnEvents()).
    placedBlocks: () => state.placedBlocks ?? [],
    // ENGINEERING gap, named rather than silently worked around: the new
    // path has no equivalent of the old engine file's own bannedPhrasesFor()
    // yet, so the thinking-cue filler (streamTurnEvents()'s own
    // pickThinkingCue()) can repeat a phrase a recent old-path turn
    // already used. Cosmetic only (a filler line, never the reply
    // itself), not this item's own acceptance.
    bannedPhrases: [],
    status,
    tokens: tokens(),
    finalize: (replyText: string): TurnValue => {
      if (finalizedValue) return finalizedValue;
      status.close();
      const result = gate.result();
      if (result.refused) {
        // The exact literal finishTurn()'s own "refused" branch would
        // eventually produce (see this function's own header) - built
        // here, synchronously, so the logged turn is available the
        // instant the wire's own error event is, not seconds later once
        // the model's own remaining generation and the rest of the
        // machine finally finish.
        // The words already released stay in the thread, with the refusal line under them: a reload shows what the person read
        // (RULES.md rule 10: released text is never retracted). A spoken turn keeps the line alone, since nothing is read there.
        const released = replyText.trim();
        const keep = released !== "" && surfaceClassOf(state.surface, state.spoken) !== "spoken";
        const value = buildTurnValue(state, startedAt, "safety_refuse", keep ? `${released}\n\nI can't help with that.` : "I can't help with that.");
        finalizedValue = value;
        if (storeAllowed) logResult(state, actor, surface, text, value);
        return value;
      }
      if (finishedValue) {
        finalizedValue = finishedValue;
        return finishedValue;
      }
      // Defensive fallback only: tokens() always awaits machineDone
      // before completing on every path but the refusal one (handled
      // above), so finalize() should never reach here in practice.
      const fallback = buildTurnValue(state, startedAt, "model", replyText);
      finalizedValue = fallback;
      // STT-SMARTTURN-01: a discarded or still-held speculative run is never stored, whichever path ends it.
      if (storeAllowed) logResult(state, actor, surface, text, fallback);
      return fallback;
    },
  };
}
