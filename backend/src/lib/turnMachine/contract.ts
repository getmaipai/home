// U2 (docs/plans/turn-machine-state-record-2026-09-22.md, "The contract"):
// the one declaration every node reads and writes. A node reads TurnState
// and returns its output and outcome; it never reaches into another
// node's internals, and it never reads the raw utterance when `context`
// exists (the list is the prompt's only input - ARCH-POLICY-01's future
// ingress boundary is a pure filter over exactly this list).
//
// This file declares only shapes, no logic and no literal strings a
// household member's words could match - the rule-budget lint's zero
// baseline for turnMachine/ holds trivially here.
import type { PersonRow } from "@/lib/memoryIngestion";
import type { Surface, SpeakerEvidence, PresentPerson } from "@/lib/turnShared";
import type { SafetyResult } from "@maipai/spec/gen/ts/safety-result.js";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";
import type { ReplyPlan } from "@maipai/spec/gen/ts/reply-plan.js";
import type { Source } from "@maipai/spec/gen/ts/source.js";
import type { LlmMessage, ToolCall, ToolSpec } from "@/lib/llm";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import type { GenerationInput } from "@/lib/turnStats";
import type { PendingAsk } from "@/lib/conversationHistory";
import type { RunTaint } from "@/lib/accounts/taint";
import type { SubjectRef } from "@/lib/unknownNames";
import type { PlanInput } from "@/lib/register";
import type { Persona } from "@/lib/persona";
import type { TurnStreamEvent as ToolStreamEvent } from "@maipai/spec/stack/ts/turn-stream-event.js";
import type { StatusChannel } from "@/lib/statusChannel";
import type { StreamGate } from "./nodes/outputGate";

/** ARCH-POLICY-01's ingress unit: what the model actually sees, filtered
 * before the prompt (disclosure, band, temporary mode) and typed by
 * where it came from - never the raw utterance or a raw DB row. */
export interface ContextItem {
  id: string;
  text: string;
  /** Native assistant tool-call metadata carried by prior window turns. */
  toolCalls?: import("@maipai/spec/llm/ts/types.js").ToolCallWire[];
  toolCallId?: string;
  /** GROUND-01 (state record, "The live grounding refusals..."): the
   * current utterance joins this list too, source "utterance" - a
   * grounding source for a search (policy's own term-overlap check),
   * but never quotable as answer evidence (machine.ts's
   * contextQuoteGrounded excludes it, and messages.ts never re-prints
   * it into the prompt's context block, since it is already the final
   * user message contextToMessages() appends). */
  /** "package": guided-session step text that the person's own installed package (POST /api/guided-sessions) or their own goal (lib/goalStore.ts) supplied. Fenced as untrusted_data like any other context; it does not taint a run by itself. */
  source: "window" | "memory" | "episode" | "profile" | "clock" | "roster" | "subjects" | "tool_result" | "search_result" | "document" | "notification" | "quoted" | "utterance" | "attachment" | "project" | "camera" | "interrupted" | "page" | "opening" | "scene" | "account" | "media_words" | "package" | "skill";
  /** Entity ids the item mentions (household-subject rule, grounding). */
  subjects: string[];
  disclosure: "child_ok" | "teen_ok" | "adult_only";
  /** ISO date for dated items ("remembered Sep 15"). */
  at?: string;
  /** NAT-03: the certainty band shown beside a remembered fact (lib/certainty.ts memoryBand), already gated for the listener. */
  certainty?: import("@/lib/certainty").CertaintyBand;
  /** MEM-AUDIT-03: whom a remembered fact is about, as the injected line
   * says it ("about Sage"): the record's subject's display name, else the
   * person it belongs to, else "the household". Set by nodes/context.ts. */
  about?: string;
  /** HOME-08: where a recalled line came from, set only on a turn that recalled at least one note, so the model can say "from a note". */
  recalledAs?: "memory" | "note";
  /** memory-r4 B2: a standing instruction from the person; the prompt repeats it next to their words. */
  standing?: boolean;
}

export interface ToolRequest {
  tool: string;
  args: Record<string, unknown>;
  callId: string;
}

export interface ActionProposal {
  kind: "read_only" | "side_effecting";
  request: ToolRequest;
  /** FORM-CHAT-HUB-01, Home-only (never set from a model or engine call): this run is a package re-run with a form's submitted
   * values bound as inputs, so grounding is skipped and it is never pre-confirmed. Implies redactArgs. */
  formResume?: boolean;
  /** FORM-CHAT-HUB-01, Home-only: the args hold a form's submitted values, so the tool node puts none of them on the tool
   * timeline, in an outcome, or in an error detail (rule 6a). Also set on the approval of a confirm a form Submit parked. */
  redactArgs?: boolean;
  /** Plain edit receipt shown in the resumed confirmation reply. */
  confirmationSummary?: string;
}

export interface PendingAskInfo {
  prompt: string;
  fields?: import("@/wire").TurnAskField[];
  min_band?: "child" | "teen" | "adult";
  packageId?: string;
  args?: Record<string, unknown>;
  capabilities?: string[];
  consequential?: boolean;
  /** PC-CHATCODE-01: only a tap on the card answers this ask; a typed or spoken yes never does. */
  tapOnly?: boolean;
  /** PREP-42: the mode and level a coding start card states. */
  codeStart?: import("@/lib/coding/toolSpec").CodeStart;
}

/** GROUND-01 (state record, "1. Split the reason"): the live diagnosis
 * found `ungrounded_args` produced by three different branches with
 * nothing in the trace to tell them apart - `unknown_tool` (the
 * manifest failed to load) now carries its own name; `ungrounded_args` keeps only `argsGrounded()`'s own false.
 * The refusal line stays one sentence either way (nodes/answer.ts's
 * policyRefusalLine()); only the trace changes.
 *
 * MANIFEST-REFUSAL-01 (fixes getmaipai/home#166): `unknown_tool` used
 * to also cover a manifest that exists but fails Zod validation (the
 * loader's own 400) - the live incident (2026-09-26) had every bundled
 * manifest gain an `incognito` key the running process's older schema
 * didn't know, and the trace showed nothing but `unknown_tool` for
 * every tool, indistinguishable from a model simply inventing a tool
 * name. `manifest_invalid` is that 400 case split out on its own;
 * `unknown_tool` now means only "no such package" (a 404, or an
 * invalid id) - the honest "the model made this up" case GROUND-01's
 * ruling already covers. */
export type PolicyDecision =
  | { allow: true }
  | {
      allow: false;
      // PROJECT-START-01: `unknown_project_type` is start_project's own
      // refusal (nodes/policy.ts) when its `type` argument names no
      // registered ProjectType - answer.ts's own default line ("I don't
      // actually have that in this conversation") covers it, the same
      // closed set of named-then-defaulted reasons `ungrounded_args`/
      // `unknown_tool` already are.
      reason: "min_role" | "not_available" | "consent_needed" | "confirm_needed" | "parent_required" | "ungrounded_args" | "unknown_tool" | "manifest_invalid" | "temporary_mode" | "crisis_state" | "anonymous_speaker" | "unknown_project_type" | "household_subject_never" | "picture_not_here" | "picture_refused_minor" | "video_not_here" | "video_refused_minor" | "music_not_here" | "music_refused_minor" | "item_not_here" | "format_not_here" | "background_not_allowed" | "private_search_detail" | "media_words" | "guided_step_locked" | "declined_earlier";
      ask?: PendingAskInfo;
      /** A fixed Home sentence that says what was wrong with the call; it is the reply. Never carries outside text. */
      say?: string;
    };

/** The per-model tool-calling budget (commons spec:
 * ModelCapabilities.turn_budget, U2a). Mirrors the spec shape exactly;
 * see backend/src/lib/turnMachine/budget.ts for how a model's record
 * resolves to this at runtime, and the fallback for a model with none. */
export interface TurnBudget {
  /** Tool rounds this turn may take. The record's figure is 0, 1 or 2 (Instant); research.ts raises it for
   * Thinking and Max from `rounds_thinking` and `rounds_max` (RESEARCH-TIER-01), so the resolved value runs to 12. */
  rounds: number;
  /** RESEARCH-TIER-01 (spec-v0.1.290): rounds an adult's written turn takes when the person picked Thinking. */
  rounds_thinking?: number;
  /** RESEARCH-TIER-01 (spec-v0.1.290): rounds an adult's written turn takes when the person picked Max. */
  rounds_max?: number;
  max_tools?: number;
  tools_offered: string[];
  model_transitions: boolean;
  context_tokens: number;
  /** Reported per-slot engine context, distinct from the safe window
   * minimum used when Stack health has no measurement. */
  context_window_tokens?: number | null;
  /** THINK-DEFAULT-01 (spec-v0.1.27): the turn's default when the
   * person hasn't toggled thinking on - 0 on every real budget, since
   * reasoning is a second output the person chooses, never the
   * budget's own default. turnNext.ts resolves the effective per-turn
   * value once, up front, from this and thinking_budget_tokens_toggled
   * together (RunTurnNextOpts.thinking); every later read of this
   * field (model.ts's thinkingOn, buildTurnStats) sees that resolved
   * value, never the raw catalog default. */
  thinking_budget_tokens: number;
  /** THINK-DEFAULT-01: the value turnNext.ts substitutes in for a turn
   * where the person explicitly toggled thinking on. Per model, not a
   * single hardcoded constant, since a different chat model may reason
   * usefully at a different token count. */
  thinking_budget_tokens_toggled: number;
  /** GROUND-01 ("Reasoning is a second output"): whether the model node
   * even asks the engine to think on a minor's turn - false by default.
   * A cost control only, never the safety gate: `context.ts`'s
   * decideReasoning() already forces `reasoning.emit` false for a person
   * whose pass lacks `thinking` (a child's and a teen's role default),
   * so such a turn never emits or persists reasoning whichever way this
   * is set. When an admin's override turns thinking on for a minor, the
   * reasoning text follows the turn's gate grain (sentence by sentence). */
  thinking_for_minors: boolean;
  /** The reply floor (spec-v0.1.28, turn-machine-state-record-2026-09-22.md
   * "The reply floor", owner's rule 2026-09-23): the most visible tokens
   * one written adult reply may take - a runaway-guard backstop, never a
   * length target. THIN-1A (docs/design/RULES.md rule 5): for a written
   * adult turn this is the ONLY cap on every non-forced generation, the
   * phrasing round after a search included; the plan's word numbers no
   * longer reach that turn's request at all. A child's or teen's typed
   * turn and every spoken or glance turn keep their max_words-derived
   * cap (rule 0). */
  reply_ceiling_tokens: number;
  /** model and total are wall-clock for a child's, a teen's and every
   * spoken turn; an adult's written reply is bounded by first_token_ms
   * (request to the first piece, an engine may be loading) and stall_ms
   * (silence between pieces) instead (DEADLINE-02, rule 5). */
  deadlines_ms: { model: number; tool: number; total: number; first_token_ms: number; stall_ms: number };
  measured: { false_call_rate: number; inverse_miss_rate: number; rewrite_pass_rate: number; on: string };
}

export interface TurnState {
  /** ACT-POLICY-ALLOWLIST-01: set only for an unattended (scheduled or background) turn. `grants` is called on every tool call, never cached. */
  background?: { grants: () => readonly string[]; readonlyBrief?: boolean; scheduledPreviousResult?: string; taskId?: string };
  /** RESEARCH-TIER-01: the answer style the person picked for this message (research.ts). Absent reads as instant. */
  answerStyle?: import("./research").AnswerStyle;
  /** RESEARCH-AUTO-01 (escalation): this turn was PROMOTED by a websearch call's depth "deep" (machine.ts's promoteDeep), not picked as Thinking or Max; only such a turn may grow from the Thinking rounds to the Max ones. */
  deepPromoted?: boolean;
  /** RESEARCH-TIER-01: the page budget the rounds of a Thinking or Max turn share (created by the tool node on its first round). */
  researchBudget?: import("@/lib/researchBudget").ResearchRunBudget;
  /** RESEARCH-NOTES-01: the notes written from the pages of a research turn, set when the answering round is built; the claim check reads their quotes. */
  pageNotes?: import("./pageNotes").PageNote[];
  /** RESEARCH-PIPELINE-01: stage 1's brief, stage 2's plan and stage 4's analysis of a research turn (each set when its stage ran). */
  researchBrief?: import("./researchPipeline").Brief | null;
  researchPlan?: import("./researchPipeline").DataPlan;
  /** RESEARCH-PIN-01: the article stage 1 pinned the subject to (null: none was clearly it), whose name and years every research search carries. */
  entityAnchor?: import("./entityPin").EntityAnchor | null;
  /** RESEARCH-BACKBONE-01: the pinned article's chosen sections, being chosen while the searches run (promise) and as resolved for the writing round. */
  backbonePromise?: Promise<import("./backbone").Backbone | null>;
  backbone?: import("./backbone").Backbone | null;
  researchAnalysis?: import("./researchPipeline").Analysis | null;
  /** RESEARCH-PIPELINE-01: the searches the gap check proposed for the round about to run (set by the model node just before the round). */
  nextQueries?: string[];
  /** RESEARCH-TIER-01: the admin turned research.max_web off; Max's rounds after its first search read the offline library. */
  researchLibraryOnly?: boolean;
  replyLanguage?: string;
  turnId: string;
  /** Date.now() when this turn began (turnNext.ts's own `startedAt`,
   * before the first node ran) - LAT-00's `GenerationInput.requestSentMs`
   * is documented as "from turn start," so the model node needs this to
   * compute it as an elapsed value rather than an absolute one. */
  startedAt: number;
  conversationId: string;
  /** ACCT-TAINT-02: this chat's own two taint bits, read off its row when the
   * turn's state is built and refreshed whenever something sets them (an
   * account read in policy, an episode recalled in context). They belong to the
   * conversation and are never cleared, so every node sees what this chat has
   * ever held, not only what this round's context holds. */
  conversationTaint?: RunTaint;
  answerVia?: import("@/wire").AnsweredBy["via"];
  deviceId?: string;
  /** FAMILY-CAL-01: the turn came from a paired device's session (any kind, not only a robot), which may be shared. */
  pairedDevice?: boolean;
  actor: PersonRow;
  surface: Surface;
  /** Current paired robot name; only used to replace the identity line on robot turns. */
  robotName?: string;
  /** COMPANION-PROMPT-01: the cached prefix's place and body clauses for a turn from a robot; absent for web chat. One value for every prompt build of the turn, so the prefix bytes never differ between them. */
  prefixOptions?: import("@/lib/turnShared").PrefixOptions;
  replyVoiceId?: string;
  /** THIN-0D: the robot body's own speaker_evidence and present list,
   * honored on the robot surface only (routes/turn.ts); absent for every
   * other surface. An unidentified robot speaker is anonymous
   * (speaker.ts's speakerIsAnonymous()). */
  speakerEvidence?: SpeakerEvidence | null;
  /** VOICE-MATCH-01 volatile result; never copied to stored turn evidence or trace. */
  voiceMatchDisagreed?: boolean;
  voiceMatchAgreed?: boolean;
  present?: readonly PresentPerson[] | null;
  /** HUM-44 (A7): how this line sounded, a guess. Volatile; never stored, traced or logged. */
  voiceCues?: import("@/lib/voiceToneHeard").VoiceToneCue[] | null;
  utterance: string;
  /** STT-SMARTTURN-01: set on a speculative run (begun on the edge partial, held privately). Resolves true when the final
   * transcript confirms it, false on discard. The tool node and the turn's storage wait on it; nothing else reads it. */
  speculation?: { confirmed: Promise<boolean> };
  /** ROUTER-BUILD-01d: the search assist's shadow record (set by applyContext). */
  searchAssist?: import("@/wire").SearchAssistStats;
  searchAssistPromise?: Promise<import("@/wire").SearchAssistStats>;
  /** Deterministic rule markers fired by the model node and retained with the turn. */
  ruleHits?: string[];
  /** Rule 1: the commands node matched one of the closed whole-message search commands. */
  explicitSearch?: boolean;
  /** RECENCY-02: the weather detector's record. */
  weatherAssist?: import("@/wire").SearchAssistStats;
  weatherAssistPromise?: Promise<import("@/wire").SearchAssistStats>;
  /** MEM-AUDIT-05: which profile card lines and recalled memories reached
   * this turn's prompt (set by applyContext; absent on a temporary or bare
   * turn, which injects none). Written into the turn's stats JSON. */
  memoryTrace?: import("@/wire").MemoryTraceStats;
  /** Counts-only scene summary measured with the final rendered context block. */
  sceneCounts?: NonNullable<NodeExecution["scene"]>;
  /** LAT-BEGIN-01: ms since the turn began at which each setup step finished (turnNext.ts beginTurn). */
  beginMs?: Record<string, number>;
  /** LAT-GROUND-01: how long the held-answer grounding check took (ms) on a searched turn. */
  groundingCheckMs?: number;
  /** GROUNDED-ANSWERS-01: the one re-ask of an unbacked answer was already used this turn; a later phrasing round that fails the verdict goes straight to the rewrite. */
  groundingReasked?: boolean;
  /** GROUNDED-ANSWERS-01: the re-ask came back with a search; the machine gives its results one more phrasing round (machine.ts `groundingSearchRan`). */
  groundingSearchPending?: boolean;
  contextStageStats?: { embed_ms?: number; count_ms?: number; count_calls?: number; window_ms?: number; shadows_ms?: number };
  contextShadowStartedAt?: number;
  setContextShadowDuration?: (duration: number) => void;
  images?: import("@/wire").ChatImagePart[];
  audio?: import("@/wire").ChatAudioPart[];
  editPictureAllowed?: boolean;
  editPictureOps?: Awaited<ReturnType<typeof import("@/lib/mediaOps/registry").listMediaOps>>;
  editPictureIds?: string[];
  /** VISION-02c: the turn's pictures as picture parts for a chat model
   * that reads them (the context node decides, from the Stack's chat row
   * and the person's settings); absent when they go as a note instead. */
  pictureParts?: import("@/lib/llm").LlmImagePart[];
  /** ANSWER-IMG-02: the picture pipeline the `show_images` tool started
   * beside the answer (answerImages/turn.ts); its set becomes an `image_gallery` block in `toolEvents` (GENUI-05). */
  answerImages?: import("@/lib/answerImages/turn").AnswerImageTurnState;
  /** One resolver-selected subject eligible for an automatic lead image. The image is started only after a model text result confirms this turn did not call show_images. */
  pendingAutoLeadImage?: { subject: string; kind: string };
  /** Stream placer hook: release answer text held while an eligible automatic lead is resolved. */
  releaseAutoLeadText?: (withImage: boolean) => void;
  /** GENUI-13c: the answer blocks the placer put in the reply (their events carry `after_paragraph`), in placement
   * order, each with the released-text length it goes after (Infinity: after the whole reply). */
  placedBlocks?: import("@/lib/answerImages/turn").PlacedBlock[];
  /** ANSWER-IMG-02: whether this turn may show pictures at all (rule 0's
   * gates, decided once in beginTurn); `show_images` is offered only then. */
  answerImagesAllowed?: boolean;
  /** IMGGEN-HOME-01: whether this turn may make pictures (pictures/policy.ts, rule 0's gates, plus the Stack
   * having a picture engine), decided once in beginTurn; `generate_image` is offered only then. */
  picturesAllowed?: boolean;
  /** VIDEO-GEN-05: whether this turn may make videos (videos/policy.ts, rule 0's gates, plus the Stack having a video engine), decided once in beginTurn; `generate_video` is offered only then. */
  videosAllowed?: boolean;
  /** VIDEO-CHAT-01: this turn may make videos and the chat already holds a finished clip; `edit_video` is offered only then. */
  videoEditAllowed?: boolean;
  /** VIDEO-FRAME-TO-PICTURE-01: this written turn may save a still from a finished clip. */
  videoFrameToPictureAllowed?: boolean;
  /** FILM-04: this turn may start a film on an adult's own written screen. */
  filmAllowed?: boolean;
  /** REFVIDEO-01: this turn may make a short video from attached pictures (or from the reference sheet of an earlier one in this chat): a film's floor, plus pictures. */
  referenceVideoAllowed?: boolean;
  /** MUSIC-GEN-03: age, surface, household switch and Stack readiness; edits also need a made-here song in this chat. */
  musicAllowed?: boolean;
  musicEditAllowed?: boolean;
  /** CONTENT-POLICY-04: a teen or child may start a song here (the picture lane's switches, written own screen, music model ready); an adult's turn sets `musicAllowed` instead. */
  musicSongAllowed?: boolean;
  /** CONTENT-POLICY-04: a teen or child may remake or vary a song of their own made in this chat (offered only when the chat holds a song). */
  musicMinorEditAllowed?: boolean;
  /** NEWS-DISCUSS-TOOL-2026-10-27: the person's own message holds a maipai:// reference they may read; `read_item` is offered only then. */
  itemReferenceAllowed?: boolean;
  /** WRITING-FORMATS-03: a written, non-bare turn with an installed writing format the person's role may use; `writing_format` is offered only then. */
  writingFormatAllowed?: boolean;
  /** V1/V2 voice tools are offered only for written adult turns while the Stack voice role is ready. */
  voiceoverAllowed?: boolean;
  sceneAllowed?: boolean;
  impressionAllowed?: boolean;
  /** VOICE-INSPIRED-02: a non-guest member may make an inspired voice on written chat. */
  inspiredVoiceAllowed?: boolean;
  /** WRITE-PROMPT-CHAT-01: the turn may make a picture or a clip, so the prompt writer is offered with it. */
  writePromptAllowed?: boolean;
  houseAllowed?: boolean;
  /** AGENT-SVC-01: an adult speaker and at least one enabled Uptime Kuma instance. */
  uptimeAllowed?: boolean;
  paperlessAllowed?: boolean;
  mealieAllowed?: boolean;
  /** BROWSER-TOOL-01b: an owner/admin/adult on a written chat turn with the Stack browser engine configured; `browser` is offered only then. */
  browserAllowed?: boolean;
  /** CHAT-ASSIST-01: the assistant tool is offered (an identified adult on their own chat, not temporary). */
  assistantAllowed?: boolean;
  /** MAIL-READ-01: an allowed-role speaker (adults, or teens where the household opens it) with a linked mail_read account. */
  mailAllowed?: boolean;
  mailListsAllowed?: boolean;
  /** CAL-TOOL-01: an allowed-role speaker (adults, or teens where the household opens it) with a linked calendar_read account. */
  calendarAllowed?: boolean;
  /** PC-CHATCODE-01: the `code` tool is offered this turn. */
  codeAllowed?: boolean;
  codeAttachedSessionId?: string | null;
  /** PREP-42: the person's composer pick for a coding start, and the values a tapped card carried. Neither comes from the model. */
  codePick?: import("@/lib/coding/toolSpec").CodePick;
  codeStart?: import("@/lib/coding/toolSpec").CodeStart;
  /** INTEGRATION-READY-03: mail or calendar is not set up or needs a reconnect for this person, so the reply guard
   * also runs on turns that offered neither tool. */
  accountGap?: boolean;
  /** INTEGRATION-READY-02: the text the answer node settled on once the effect check ran, so a streamed turn stores
   * the guarded words instead of the raw generation. */
  effectCheckedText?: string;
  /** HOUSEHOLD-TOOLS-00: the household service tools (lib/household) this turn may offer: role, age and a linked service decided each one. */
  householdAllowed?: readonly string[];
  houseContext?: { visible: import("@/lib/house/registry").HouseEntity[]; areas: import("@/lib/house/registry").HouseArea[]; bot?: boolean };
  /** MUSIC-LIKE-01: the message holds a maipai://audio/track reference on a turn that may make music; `make_band` is offered only then. */
  musicBandAllowed?: boolean;
  /** MUSIC-STUDIO-EDIT: the made-music object the turn follows ("none": the turn may make a song style but names no object). Decides the make/edit tools. */
  musicObject?: { kind: "track" | "band" | "album" | "style" | "none"; id?: string };
  modelId?: string;
  servedModelId?: string;
  /** MINOR-CEILING-01: the chat model the Stack runs this turn (the person's pick when they made
   * one), so a node can read the running model's record; never sent to a client. */
  engineModelId?: string;
  signal: TurnSignal;
  /** PREP-52: the Boost or Max level this turn runs at, absent for Standard. */
  level?: import("@/lib/effortLevels").EffortLevel;
  budget: TurnBudget;
  /** U4b: resolved once in `turnNext.ts` (the same call already feeding
   * `planBasis.companion`'s engagement/complexity), never re-resolved
   * later - the model node's own `messages.ts` call reads this instead
   * of a second `resolvePersona()` lookup, the same "decided once"
   * shape `plan`/`planBasis` already follow. */
  persona: Persona;
  /** MINOR-TOPICS-01c: the sensitive-subject prompt block, decided once per turn; "" for an adult. */
  topicBlock: string;
  /** I18N-C1: the fixed language line (languageLine.ts), decided once per turn; "" unless this is a written adult turn in a locale with an entry. */
  languageLine?: string;
  plan: ReplyPlan;
  /** DETAIL-02/04, RING-01: the answer's shape and the ring's avoid-list for a spoken turn, picked by code before the model writes. Null on a written turn. */
  turnShape?: import("@/lib/responseShape").TurnShape | null;
  /** U4c: the exact non-evidence `planFor()` inputs `turnNext.ts`
   * resolved once, up front (signal, surface, surfaceClass, companion,
   * band, brevity, deferred, disclosureWithheld) - kept so the
   * machine's own post-tool-round recompute (`derivePlanFromEvidence`
   * in `machine.ts`) reuses the identical inputs and only `evidence`
   * changes: the same `planFor()` shape, never a second, divergent
   * one. */
  planBasis: Omit<PlanInput, "evidence">;
  safety: SafetyResult;
  /** GENUI-02: crisis signal found in a validated block string, carried to
   * the same crisis-resource overlay as the prose output. */
  blockSafety?: SafetyResult;
  crisis: boolean;
  /** HOME-05: set by the safety node when this child's or teen's quiet time holds the turn; the turn ends on the fixed line (opensAt is minutes after midnight). */
  quietTime?: { opensAt: number };
  engineUnavailable: boolean;
  /** True only when answer.ts delivered the fixed model-failure line. */
  failedGenerationReply?: boolean;
  /** The filtered list; the only prompt input. */
  context: ContextItem[];
  /** Raw one-turn page metadata, resolved in nodes/context.ts. */
  pageContextRaw?: unknown;
  /** CREATOR-05: ids the composer sent as structured `@` mentions, already checked against what the viewer may pick (never read from the words). */
  castMentions?: string[];
  /** The skill the person picked by name for this turn, already checked against what they may use (lib/writingFormats.ts). */
  pickedSkill?: import("@/lib/writingFormats").PickedSkill;
  /** COMPOSER-04: the composer hint already checked against this person's band and this turn's offered tools (lib/composerHint.ts). Never logged or traced. */
  composerHint?: import("@/lib/composerHint").ComposerHint;
  /** Set by the `context` node (ContextOutput.temporary). Not in the
   * design record's own TurnState listing, which otherwise fixes this
   * contract exactly; added because `policy`'s own "temporary mode (no
   * memory:write)" reads and "the crisis state" reads both need a flag
   * the state must actually carry to be checkable, not re-derived per
   * node from the conversation id's own DB row. */
  temporary: boolean;
  /** RESP-01's flag (U4/VOICE-LIVE-02): forces the spoken register
   * regardless of `surface` (a dictated or spoken chat turn is read, not
   * seen) and, per the state record's own "no non-chat surface shows
   * reasoning" - a voice session has nowhere to put a Reasoning Element
   * whatever `surface` says - withholds reasoning the same as a
   * non-chat surface does (`decideReasoning`, `nodes/context.ts`). */
  spoken: boolean;
  /** PLACE-WEATHER-01: this request's coordinates, sent only when the person's
   * weather default is Current location and the browser already granted
   * permission. Read by the tool node for one weather call; never stored,
   * logged, traced or written to the turn record. */
  currentLocation?: { lat: number; lon: number; area?: string | null };
  /** THIN-7C (ADMIN-COMPARE-01 b): the bare-mode bypass, an owner or admin
   * adult's own turn. No commands, no persona, no recalled memory, no tools:
   * one plain system prompt, the conversation's history and the message,
   * thinking on. The safety node and the output gate still run, as for every
   * turn; nothing here can skip them. */
  bare?: boolean;
  /** A message from outside the home (Telegram): no household data in the prompt, no command runs, every tool call is refused.
   * Unlike `bare`, the persona, the plan and every safety check stay. */
  inbound?: boolean;
  /** THIN-7C (getmaipai/home#60, #88): the turn this one replaces (an edited
   * and resent message), already checked to be a turn of this conversation
   * (resolveSupersedes()); absent otherwise. The replaced turn leaves the
   * window, its memories are not recalled, and the stored row records it. */
  supersedes?: string;
  /** THIN-7C (getmaipai/home#91): a Home card's own fixed question, never a
   * household member's words. Same model, safety and reply path, but nothing
   * is stored (no turn row, no summary refresh, no parked ask). */
  ephemeral?: boolean;
  /** Try it (REVAMP-TRYIT-01): the persona is a household draft; the turn is temporary and carries no speaker. */
  tryDraft?: boolean;
  /** HOME-10: Try a phrase on a skill being written; its text is offered through `writing_format` for this turn only and never stored. */
  trySkill?: import("@/lib/runtimeSkills").TrySkill;
  /** THIN-7C: a continuation of an answer that stopped short: the client's
   * partial text, replayed to the model as its own words with one instruction
   * to continue. No command fires and no tool is offered for the turn;
   * `fromTurnId` (a turn of this conversation, resolved) leaves the window
   * and is what the stored turn records it continued. */
  continuation?: { fromTurnId?: string; assistantText: string };
  /** Built from context, never from anything else. */
  messages: LlmMessage[];
  proposals: ActionProposal[];
  outcomes: ToolExecutionOutcome[];
  /** TOOL-EVENTS-01(b): the spec's own tool_call/tool_result/tool_error
   * shape (spec/schemas/turn-stream-event.schema.json, keyed by `t`, not
   * `type` - a deliberately separate event shape from wire.ts's own
   * TurnStreamEvent union, the same split the frontend consumer
   * (chatModelAdapter.ts, landed first) already treats it as), pushed by
   * the `tool` node as each proposal is accepted and its outcome lands
   * (machine.ts's `recordOutcomes` action, alongside `outcomes` above).
   * Surfaced on turnNext.ts's "immediate" result so routes/turn.ts can
   * include them in the response, ahead of "done" - never populated by
   * the old path. */
  toolEvents: ToolStreamEvent[];
  /** PHRASE-01 (dev.md "The written prompt on tier 1, decided"'s own
   * follow-up): the most recent real (non-phrasing) model round's own
   * resolved tools array, persisted so the phrasing round that follows
   * a forced or offered tool call can send the identical tools block -
   * not merely an equivalent one - since the Qwen3 chat template
   * renders the tools block into the prompt's own stable prefix;
   * anything but a byte-identical array re-renders that prefix and
   * costs the very prompt-cache hit this item exists to restore. Set
   * once per non-phrasing round in `nodes/model.ts`, read once on the
   * phrasing round that follows it - never touched by any other node. */
  lastTools: ToolSpec[];
  /** THIN-3G (rule 4): set by the context node when the prompt would not
   * fit even with no history. `core_only`: memory, episodes and tools
   * were dropped and the turn answers from the core. `carry_offer`
   * (written chat only): the reply offers a new chat that carries the
   * summary forward. `too_big` (written chat only): the message cannot
   * fit even alone, and the reply says so. Absent on an ordinary turn. */
  promptLimit?: "core_only" | "carry_offer" | "too_big";
  generations: GenerationInput[];
  nodes: NodeExecution[];
  reply: { text: string; speech?: string; sources: Source[] } | null;
  /** Set when the machine parks. */
  ask: PendingAsk | null;
  end: "done" | "refused" | "asked" | "blocked" | "cancelled" | null;
  /** "Reasoning is a second output" (turn-machine-state-record-2026-09-22.md,
   * owner's ruling): decided once in `context`, from the age band and
   * the surface, never recomputed later. `output_gate` may still
   * downgrade an "emit: true" turn's actual span to `withheld_for:
   * "gate"` after seeing its real content - that outcome lands on the
   * model node's own trace entry (below), not here; this field is the
   * context node's own decision, the ceiling `output_gate` can only
   * lower. `"presence"` is named by the design (a shared screen a
   * child may be in the room for) but no presence signal exists on the
   * hub yet (the old engine file's own "Presence unknown for now"), so
   * nothing sets it today - included in the type because the record
   * names it, never produced until a presence source is built. */
  reasoning: { emit: boolean; withheld_for: "minor" | "access" | "surface" | "presence" | "gate" | null };
  /** STREAM-NEXT-01: set only by turnNext.ts's own runTurnNextStream(),
   * undefined for every other caller (runTurnNext(), the bench harness) -
   * the identical StatusChannel the old engine file's own old-path stream kind
   * already uses, reused rather than a second one; nodes/tool.ts pushes
   * the same "On it." status line onto it as each proposal starts, so it
   * reaches a live client before the search itself runs. */
  status?: StatusChannel;
  /** STREAM-NEXT-01 (b): set only by runTurnNextStream(), undefined
   * otherwise. nodes/model.ts's own runOneGeneration() pushes each raw
   * delta of a non-forced generation into it as the engine streams;
   * nodes/output_gate reads its already-computed verdict back instead of
   * re-evaluating the whole reply - see outputGate.ts's own StreamGate
   * for why this lives there, not here or in model.ts. */
  streamGate?: StreamGate;
  /** THIN-0M: the whole-reply check that made output_gate refuse a reply
   * (set by the machine's applyOutputRefusal), so the refusal can carry
   * the crisis resources when the refused text mentioned self-harm. */
  outputSafety?: SafetyResult;
  /** THIN-7E (ASK-01): the `who` question this conversation had standing when the turn
   * began (beginTurn clears every pending ask before the machine runs). The commands node
   * reads it as the answer; undefined when none stood or the conversation is temporary. */
  pendingWho?: PendingAsk;
  /** THIN-7E: the turn's subjects (context's resolution, or the entity a who-answer made),
   * logged on the row so a pronoun-only turn keeps its subject. */
  subjects?: SubjectRef[];
  /** THIN-7E: the unknown name the reply asks about (context's resolution). */
  unknownAsk?: string | null;
  /** THIN-7E: this turn was the answer (or cancel) of a who question, read by the parser;
   * no model ran. finishTurn() reports it as source "confirm", as the old engine did. */
  whoAnswer?: boolean;
  /** INITIATIVE-01: the turn answers a robot offer. `reply` is the offer's prepared text (accepted) or a short
   * acknowledgement (declined, snoozed); the commands node returns it without the model, and output_gate checks it
   * like any other reply. `id` rides the done value as `offer_id`. */
  offer?: { id: string; reply: string };
  /** THIN-7E: set by the model node with the question it appended; logResult() calls it
   * with the text that was delivered, and the ask stands only if the question reached the person. */
  askCommit?: (deliveredText: string) => void;
}

/** GROUND-01: `arg` is the refusing argument's NAME only, never its
 * value (the state record's own "Grounding is a diagnostic" ruling: "A
 * refusal's trace records the branch and the argument NAME, never the
 * terms - terms are the person's data"). `code` already carries the
 * branch (a PolicyDecision reason, a safety refuse category, or any
 * other node's own failure code). ENGINE-CONTRACT-02: `required_miss`
 * marks the model node's own outcome when a `tool_choice: "required"`
 * call came back with no tool call at all - llama-server b10797 treats
 * `required` as advisory once the slot's KV cache holds the prefix
 * (ENGINE-CONTRACT-01), so `interimRuleMeasure` and the replay bench
 * can count this by cache state without re-deriving it from the
 * generation record. GENFAIL-01 (dev.md 2026-09-23, "generation_failed
 * is never blind again"): `message`, on the `ok: false` variant only,
 * is the ENGINE's own diagnostic text (a status, llama-server's own
 * generic JSON error body, "could not reach ...") - the same GROUND-01
 * limit above applies to it the way it applies to `arg`: this is never
 * a household member's own words, and `nodes/model.ts` bounds its
 * length before it ever reaches this field, the same caution a
 * response body earns anywhere it might echo request content back.
 * Optional: every other node's own failure still reports with `code`
 * alone when it has nothing more to say. */
export type NodeOutcome = { ok: true; required_miss?: boolean; /** IMPRESSION-01: counts only, never a synth name or persona text. */ impression_used?: boolean; /** CF-SEARCH-02: this policy run judged the one search retried with the person's own words. */ retried_with_user_words?: boolean; dropped_by_floor?: number; /** SEARCH-ANSWER-06: the model streamed text beside a tool call, so the streamed draft was reset at the gate; it is kept as the answer only if policy then refuses every call as ungrounded or unknown. */ draft_discarded?: boolean } | { ok: false; code: string; arg?: string; message?: string } | { skipped: true; reason: string };

export type NodeName = "safety" | "commands" | "context" | "model" | "policy" | "tool" | "answer" | "output_gate";

export interface NodeExecution {
  node: NodeName;
  impl: string;
  version: string;
  startMs: number;
  endMs: number;
  outcome: NodeOutcome;
  /** Counts-only stage durations from the context node. */
  stages?: { embed_ms?: number; count_ms?: number; count_calls?: number; window_ms?: number; shadows_ms?: number };
  /** Set only on the `model` node's own entry, after `output_gate`
   * resolves the turn's actual reasoning span (turnNext.ts's
   * applyReasoningOutcome(), machine.ts's own `output_gate` onDone) -
   * "so the replay bench and the weekly report can prove a minor's row
   * never carried a reasoning event." Absent on every other node. */
  reasoning?: { emitted: boolean; withheld_for: TurnState["reasoning"]["withheld_for"] };
  scene?: { people: number; strong: number; typed: number; place_known: boolean; child_present: boolean; events: number; scene_tokens: number };
}

/** A node reads TurnState and its own typed input, and returns its typed
 * output plus outcome under the given deadline signal - the machine's
 * own abort, re-armed per node from the budget (machine.ts). A node
 * that finishes before the signal fires never has to check it; one
 * that does real I/O (the model call, a tool) passes it straight
 * through to whatever primitive already accepts one. */
export type Node<In, Out> = (state: TurnState, input: In, signal: AbortSignal) => Promise<{ outcome: NodeOutcome; output: Out }>;

/** ToolCall and ToolExecutionOutcome re-exported so a node only ever
 * imports its types from "../contract", never reaching past it into
 * llm.ts/turnContext.ts directly for the same two shapes under two
 * different names. */
export type { ToolCall, ToolExecutionOutcome };
