// U2 (turn-machine-state-record-2026-09-22.md, "The budget record"):
// resolves the household's selected chat model's turn_budget from the
// catalog. "A model with no record runs with model_transitions false" -
// the one fallback the design names, applied here rather than at every
// call site. THIN-6B (rule 8) narrows it to a child's or teen's turn: an
// adult's turn on a model without a record gets tools and thinking.
import { TIMEOUTS } from "@/lib/timeouts";
import { getHouseholdSettingValue } from "@/lib/settings";
import { CATALOG, catalogEntries, chatCatalogEntry, thinkingModeFor } from "@/lib/modelCatalog";
import { listInstalledManifests } from "@/lib/plugins";
import { allPackageStatuses } from "@/lib/smoke";
import { START_PROJECT_TOOL_ID } from "@/lib/projects/tool";
import { REGISTERED_TOOLS } from "@/lib/toolRegistry";
import { NOTES_TOOL_IDS } from "@/lib/notes/tools";
import { GUIDED_STEP_TOOL_ID } from "@/lib/guidedSessionTool";
import { listProjectTypes } from "@/lib/projects/projectTypes";
import { chatWindowContext, MINIMUM_CHAT_WINDOW_TOKENS } from "@/lib/roleHealth";
import type { AgeBand } from "@/lib/ageBand";
import type { TurnBudget } from "./contract";
import { CHANGE_VOICE_TOOL_ID, MAKE_INSPIRED_VOICE_TOOL_ID } from "@/lib/voiceTools";

/** DEADLINE-02: the stream watchdog's defaults, used when a model's record
 * (which carries only model, tool and total) names none. */
export const FIRST_TOKEN_DEADLINE_MS = TIMEOUTS.engineFirstTokenMs;
export const STALL_DEADLINE_MS = TIMEOUTS.engineStallMs;

/** MINOR-DEADLINE-01 (owner call, 2026-10-17): a model whose template reasons on every turn
 * (thinking_mode "always": Muse Glimmer 30B) spends its seconds on reasoning a child's or teen's turn
 * drops, so the record's wall-clock deadlines cut a safety-shaped question off with "That took me
 * too long". A child's, a teen's and a spoken turn keep a wall-clock limit (rule 5); on such a
 * model a minor's limit is raised to these figures, about twice the measured p95 on the Studio's
 * Stack (docs/BACKLOG.md MINOR-DEADLINE-01). An adult's written reply is never wall-clock capped and
 * a model that can switch thinking off keeps its record's figures. */
export const MINOR_ALWAYS_THINKING_DEADLINES_MS = { model: TIMEOUTS.minorAlwaysThinkingModelMs, total: TIMEOUTS.minorAlwaysThinkingTotalMs } as const;

type RecordedDeadlines = { model: number; tool: number; total: number; first_token_ms?: number; stall_ms?: number };
let offerOverridesForTests = new Set<string>();

/** Lets a focused test or benchmark measure a candidate while its manifest
 * remains off in production. Status and model-cap checks still apply. */
export function __setToolOfferOverridesForTests(ids: string[] | null): void {
  offerOverridesForTests = new Set(ids ?? []);
}

/** A catalog record's budget with the two stream fields filled in; the old
 * keys read exactly as measured. */
function withStreamDeadlines(
  budget: Omit<TurnBudget, "deadlines_ms" | "tools_offered"> & { tools_offered?: string[]; deadlines_ms: RecordedDeadlines },
): TurnBudget {
  const d = budget.deadlines_ms;
  // spec-v0.1.102 keeps tools_offered only as optional migration data.
  // A record without it is unmeasured for tools, so fail closed.
  return {
    ...budget,
    tools_offered: budget.tools_offered ?? [],
    deadlines_ms: { ...d, first_token_ms: d.first_token_ms ?? FIRST_TOKEN_DEADLINE_MS, stall_ms: d.stall_ms ?? STALL_DEADLINE_MS },
  };
}

/** No search, no second round, no model-driven transition: the safest
 * possible shape, identical to what the design says a record-less model
 * gets. Never mutated; returned as-is by resolveTurnBudget() below. */
export const NO_RECORD_BUDGET: TurnBudget = {
  rounds: 0,
  max_tools: 0,
  tools_offered: [],
  model_transitions: false,
  context_tokens: MINIMUM_CHAT_WINDOW_TOKENS,
  context_window_tokens: null,
  thinking_budget_tokens: 0,
  // THINK-DEFAULT-01: the safest shape stays safest even toggled on -
  // an unmeasured model gets no reasoning either way.
  thinking_budget_tokens_toggled: 0,
  thinking_for_minors: false,
  // The reply floor: 1024, the design record's own NO_RECORD_BUDGET
  // figure - smaller than a measured model's ceiling, matching this
  // budget's already-smaller context_tokens.
  reply_ceiling_tokens: 1024,
  deadlines_ms: { model: TIMEOUTS.fallbackBudgetModelMs, tool: TIMEOUTS.fallbackBudgetToolMs, total: TIMEOUTS.fallbackBudgetTotalMs, first_token_ms: FIRST_TOKEN_DEADLINE_MS, stall_ms: STALL_DEADLINE_MS },
  measured: { false_call_rate: 0, inverse_miss_rate: 0, rewrite_pass_rate: 0, on: "no measured record" },
};

/** THIN-6B (rules 0 and 8): what an adult gets from a chat model that has
 * no measured record. Nothing is gated on one catalog id, so the model runs
 * with the tools and the toggled thinking budget of the catalog's reference
 * chat record (the tools block and the reasoning split come from the
 * engine's own template); only the figures that were measured for that one
 * model are not claimed for this one. Built per call, never shared. */
function unmeasuredAdultBudget(): TurnBudget {
  const reference = CATALOG.find((m) => m.role === "chat" && m.turn_budget)?.turn_budget;
  if (!reference) return NO_RECORD_BUDGET;
  return withStreamDeadlines({ ...internalBudgetFromRecord(reference), measured: { ...NO_RECORD_BUDGET.measured } });
}

type CatalogTurnBudget = NonNullable<(typeof CATALOG)[number]["turn_budget"]>;

/** Catalog tool ids are migration-only data. Convert every other measured
 * field into the turn contract and leave the live offer empty until the
 * manifest-derived policy below fills it. */
function internalBudgetFromRecord(record: CatalogTurnBudget): Omit<TurnBudget, "deadlines_ms"> & { deadlines_ms: RecordedDeadlines } {
  const { tools_offered: _deprecatedToolsOffered, max_tools, ...rest } = record;
  void _deprecatedToolsOffered;
  return { ...rest, max_tools: max_tools ?? 0, tools_offered: [] } as Omit<TurnBudget, "deadlines_ms"> & { deadlines_ms: RecordedDeadlines };
}

/** Reads the household's selected chat model id (chat.model_id, the
 * same key llmSupervisor.ts already reads) and its catalog entry's
 * turn_budget. A modelId override lets a caller (U2d's second-model
 * acceptance run, a test) resolve a budget without changing the live
 * household setting.
 *
 * Age gates win (rule 0): a model with no record, a failed read of the
 * selected model, or a band that is not exactly "adult" keeps the no-tools
 * fail-safe for a child or teen. Only an adult's turn on a recordless model
 * is lifted to the reference record's tools and thinking. A band left out
 * reads as a minor. */
export function resolveTurnBudget(modelId?: string, band?: AgeBand): TurnBudget {
  return withTurnToolGates(resolveTurnBudgetBase(modelId, band), false);
}

/** The catalog budget before this turn's conditional offers are evaluated. */
export function resolveTurnBudgetBase(modelId?: string, band?: AgeBand): TurnBudget {
  let id = modelId;
  if (id === undefined) {
    try {
      id = getHouseholdSettingValue("chat.model_id") as string | undefined;
    } catch {
      return band === "adult" ? unmeasuredAdultBudget() : NO_RECORD_BUDGET;
    }
  }
  const entry = chatCatalogEntry(id);
  const base = entry?.turn_budget ? withStreamDeadlines(internalBudgetFromRecord(entry.turn_budget)) : band === "adult" ? unmeasuredAdultBudget() : NO_RECORD_BUDGET;
  // VISION-02d (rule 8): a model whose record declares no thinking mode is
  // never asked to think, whatever the person's toggle says.
  const resolved = thinkingModeFor(id) === "none" ? { ...base, thinking_budget_tokens: 0, thinking_budget_tokens_toggled: 0 } : base;
  return resolved;
}

export async function resolveTurnBudgetWithStack(modelId?: string, band?: AgeBand): Promise<TurnBudget> {
  return (await resolveTurnBudgetAndEngineModel(modelId, band)).budget;
}

/** The budget plus the chat model the Stack actually runs (the person's pick
 * when they made one). MINOR-CEILING-01: the model node reads the running
 * model's record to know whether the engine reasons on every turn, so the
 * one Stack read here serves both; no second health call per turn. */
export async function resolveTurnBudgetAndEngineModel(modelId?: string, band?: AgeBand): Promise<{ budget: TurnBudget; engineModelId?: string }> {
  const context = await chatWindowContext();
  // VOICE-REPLY-01: the budget is the RUNNING model's. `chat.model_id` is no
  // longer written (aiKeys.ts), so reading it alone gave every turn the
  // unmeasured defaults whatever the Stack ran; the model the Stack reports
  // (or the person's pick) selects the record first.
  const base = resolveTurnBudget(modelId ?? context.modelId, band);
  // VISION-02d (rule 8, a review): the model the Stack actually runs also
  // decides thinking; a chat model with no thinking mode is never asked to
  // think, whatever the household setting or the person's toggle says.
  const runs = modelId ?? context.modelId;
  const thinking = runs !== undefined && thinkingModeFor(runs) === "none" ? { thinking_budget_tokens: 0, thinking_budget_tokens_toggled: 0 } : {};
  // MINOR-DEADLINE-01: the engine that actually runs decides, as above.
  const minorAlways = band !== "adult" && runs !== undefined && thinkingModeFor(runs) === "always" && modelHasRecord(runs);
  const deadlines = minorAlways
    ? { ...base.deadlines_ms, model: Math.max(base.deadlines_ms.model, MINOR_ALWAYS_THINKING_DEADLINES_MS.model), total: Math.max(base.deadlines_ms.total, MINOR_ALWAYS_THINKING_DEADLINES_MS.total) }
    : base.deadlines_ms;
  return { budget: { ...base, ...thinking, deadlines_ms: deadlines, context_tokens: context.tokens, context_window_tokens: context.reported ? context.tokens : null }, ...(runs !== undefined ? { engineModelId: runs } : {}) };
}

function modelHasRecord(id: string): boolean {
  return catalogEntries().some((m) => m.role === "chat" && m.id === id);
}

/** MUSIC-STUDIO-EDIT: which made-music object the turn follows. null: the turn may not follow one at all; "none": it may, and none is named. */
export type MusicObjectGate = "track" | "band" | "album" | "style" | "none" | null;
/** The creation and edit tools the object decides. They never share a turn with another object's tools, so the cap holds. */
function musicObjectOffer(gate: string | undefined, object: MusicObjectGate): boolean {
  switch (gate) {
    case "musicStyleMakeAllowed": return object === "none" || object === "track";
    case "musicAlbumMakeAllowed": return object === "none" || object === "track" || object === "band" || object === "style";
    case "musicBandEditAllowed": return object === "band";
    case "musicAlbumEditAllowed": return object === "album";
    case "musicStyleEditAllowed": return object === "style";
    default: return false;
  }
}

const NO_HOUSEHOLD: ReadonlySet<string> = new Set();
function offerPassesGate(offer: { mode: string; gate?: string; bench_row?: string }, answerImagesOk: boolean, picturesOk: boolean, videosOk = false, musicOk = false, musicEditOk = false, itemRefOk = false, musicBandOk = false, videoEditOk = false, musicObject: MusicObjectGate = null, writingFormatOk = false, editPictureOk = false, voiceoverOk = false, filmOk = false, houseOk = false, uptimeOk = false, inspiredVoiceOk = false, referenceVideoOk = false, sceneOk = false, songNameOk = false, impressionOk = false, videoFrameToPictureOk = false, musicSongOk = false, musicMinorEditOk = false, mailOk = false, browserOk = false, calendarOk = false, householdIds: ReadonlySet<string> = NO_HOUSEHOLD, codeOk = false, lookNowOk = false, assistantOk = false, lookCameraOk = false, whoIsThatOk = false, identifyThingOk = false, investigateOk = false, selfKnowledgeOk = false, services: { paperlessOk?: boolean; mealieOk?: boolean } = {}): boolean {
  if (offer.mode === "base") return true;
  if (offer.mode !== "conditional" || !offer.bench_row) return false;
  // IMGGEN-HOME-01: `picturesAllowed` is decided once per turn (pictures/policy.ts and the Stack's picture engine being up).
  // CONTENT-POLICY-04: `musicSongAllowed` offers the song tool to an adult (as `musicAllowed`) and to a teen or child where the picture lane allows it;
  // `musicEditAllowed` is offered to a minor only through `musicMinorEditOk` (their own song, a remake or a variation).
  return (offer.gate === "musicSongAllowed" && (musicOk || musicSongOk)) || (offer.gate === "musicEditAllowed" && musicSongOk && musicMinorEditOk) || (offer.gate === "answerImagesAllowed" && answerImagesOk) || (offer.gate === "picturesAllowed" && picturesOk) || (offer.gate === "pictureEditAllowed" && editPictureOk) || (offer.gate === "videosAllowed" && videosOk) || (offer.gate === "videoEditAllowed" && videosOk && videoEditOk) || (offer.gate === "videoFrameToPictureAllowed" && videosOk && videoEditOk && videoFrameToPictureOk) || (offer.gate === "filmAllowed" && filmOk) || (offer.gate === "referenceVideoAllowed" && referenceVideoOk) || (offer.gate === "musicAllowed" && musicOk) || (offer.gate === "musicEditAllowed" && musicOk && musicEditOk) || (offer.gate === "itemReferenceAllowed" && itemRefOk) || (offer.gate === "writingFormatAllowed" && writingFormatOk) || (offer.gate === "voiceoverAllowed" && voiceoverOk) || (offer.gate === "inspiredVoiceAllowed" && inspiredVoiceOk) || (offer.gate === "houseAllowed" && houseOk) || (offer.gate === "uptimeAllowed" && uptimeOk) || (offer.gate === "paperlessAllowed" && services.paperlessOk === true) || (offer.gate === "mealieAllowed" && services.mealieOk === true) || (offer.gate === "mailAllowed" && mailOk) || (offer.gate === "mailListsAllowed" && mailOk) || (offer.gate === "browserAllowed" && browserOk) || (offer.gate === "calendarAllowed" && calendarOk) || (offer.gate === "codeAllowed" && codeOk) || (offer.gate === "sceneAllowed" && sceneOk) || (offer.gate === "assistantAllowed" && assistantOk) || (offer.gate === "lookNowAllowed" && lookNowOk) || (offer.gate === "lookCameraAllowed" && lookCameraOk) || (offer.gate === "whoIsThatAllowed" && whoIsThatOk) || (offer.gate === "identifyThingAllowed" && identifyThingOk) || (offer.gate === "investigateScreenAllowed" && investigateOk) || (offer.gate === "songNameAllowed" && songNameOk) || (offer.gate === "impressionAllowed" && impressionOk) || (offer.gate === "mediaWriterAllowed" && (picturesOk || videosOk)) || (offer.gate === "musicBandAllowed" && musicOk && musicBandOk && !itemRefOk) || musicObjectOffer(offer.gate, musicOk && !itemRefOk ? musicObject : null) || (offer.gate?.startsWith("household:") === true && householdIds.has(offer.gate.slice(10))) || (offer.gate === "selfKnowledgeAllowed" && selfKnowledgeOk);
}

export function toolOfferLabel(manifest: { kind?: string; args?: unknown; offer?: { mode: string; reason?: string; gate?: string } }, status: "enabled" | "disabled", usedInChat = false): string | null {
  if (manifest.kind !== "plugin") return null;
  if (status === "disabled") return "not offered: package disabled";
  if (manifest.offer?.mode === "off") return `not offered: ${manifest.offer.reason ?? "off"}`;
  if (manifest.offer?.mode === "conditional" && !usedInChat) return `not offered: ${manifest.offer.gate ?? "gate not met"}`;
  if (!manifest.offer) return "not offered: not measured";
  return null;
}

/** TOOL-OFFER-VOICEOVER-01: past the cap, after `change_voice` and the shrink orders below, these independent tools give way (in this order) so `voiceover` stays. */
/** WRITE-PROMPT-CHAT-01: the only tools that give way, one at a time, so `write_prompt` fits on a full media turn. */
const WRITE_PROMPT_SWAP_ORDER = ["make_speech", "change_voice"];
const VOICEOVER_SWAP_ORDER = "make_speech make_sound show_images edit_picture".split(" ");
/** Rarely used offers that give way to the assistant tool on a full turn. */
const ASSISTANT_SWAP_ORDER = "get_score writing_format show_images browser".split(" ");

/** Derives the one live offer set used by turns, token counting, warmup,
 * and the Customize page. Installed manifests and the virtual registry
 * are the only sources; disabled or smoke-failed packages are excluded,
 * off and unmeasured tools stay out, and exceeding the model cap is a
 * configuration error rather than a silently shortened offer. */
/** In a full media turn, these lower-priority offers give way before music and video creation/editing. `get_score` (MUSIC-SCORE-01) is the newest music tool and goes first. */
const MUSIC_SHRINK_ORDER = `get_score writing_format show_images start_project make_song_style make_album edit_band edit_album edit_song_style make_sound edit_music make_band generate_music`.split(" ");

/** Past the cap with no video clip: the creation tools go first, then the song edit when an object's own edit tool is in the set (the song is not in view then). Nothing else is dropped. */
// SHB-17: `house` goes last. It acts on the home an admin connected, and dropping it early left a full owner chat with no way to
// switch a light (the model searched the web instead), so the studio and service tools give way before it.
const STUDIO_SHRINK_ORDER = "get_score uptime browser writing_format make_song_style make_album make_sound edit_music show_images house".split(" ");

let toolCapOverride: "record" | undefined;
/** Production has no limit (TOOL-CAP-LIFT-01). `tests/preload.ts` passes "record" so the older tests of the shrink rules still run
 * against the record's own limit; a test of the lifted limit passes undefined. */
export function __setToolCapForTests(cap: "record" | undefined): void { toolCapOverride = cap; }
export const toolCapLifted = (): boolean => toolCapOverride !== "record";
export function withTurnToolGates(budget: TurnBudget, answerImagesOk: boolean, picturesOk = false, videosOk = false, musicOk = false, musicEditOk = false, itemRefOk = false, musicBandOk = false, videoEditOk = false, musicObject: MusicObjectGate = null, writingFormatOk = false, editPictureOk = false, voiceoverOk = false, filmOk = false, houseOk = false, uptimeOk = false, inspiredVoiceOk = false, referenceVideoOk = false, sceneOk = false, songNameOk = false, impressionOk = false, videoFrameToPictureOk = false, musicSongOk = false, musicMinorEditOk = false, mailOk = false, browserOk = false, calendarOk = false, householdIds: readonly string[] = [], codeOk = false, lookNowOk = false, assistantOk = false, lookCameraOk = false, whoIsThatOk = false, identifyThingOk = false, investigateOk = false, selfKnowledgeOk = false, services: { paperlessOk?: boolean; mealieOk?: boolean; notesOk?: boolean; guidedOk?: boolean } = {}, structural: { hasPicture?: boolean; songReference?: boolean; musicInConversation?: boolean } = {}): TurnBudget {
  const household = new Set(householdIds);
  // TOOL-CAP-LIFT-01 (owner decision 2027-01-01): the record's 16-tool limit no longer drops a tool whose gate passed. A full owner chat
  // (mail, calendar, pictures, music) went past 16 and lost the house tool, so "turn off the hallway light" had no tool to use. A record
  // with max_tools 0 still means "offer nothing"; any other value offers every gate-approved tool. The shrink rules below stay for a
  // test that turns the record limit back on (`__setToolCapForTests("record")`).
  const recordCap = budget.max_tools ?? 0;
  const cap = recordCap === 0 ? 0 : toolCapOverride === "record" ? recordCap : Number.POSITIVE_INFINITY;
  if (budget === NO_RECORD_BUDGET) return budget;
  if (cap === 0) return budget.tools_offered.length === 0 ? budget : { ...budget, tools_offered: [] };

  const statuses = allPackageStatuses();
  const candidates = new Map<string, { id: string; priority: number }>();
  for (const manifest of listInstalledManifests()) {
    const offer = manifest.offer;
    const forcedForMeasurement = offerOverridesForTests.has(manifest.id);
    if (!forcedForMeasurement && (!offer || !offerPassesGate(offer, answerImagesOk, picturesOk, videosOk, musicOk, musicEditOk, itemRefOk, musicBandOk, videoEditOk, musicObject, writingFormatOk, editPictureOk, voiceoverOk, filmOk, houseOk, uptimeOk, inspiredVoiceOk, referenceVideoOk, sceneOk, songNameOk, impressionOk, videoFrameToPictureOk, musicSongOk, musicMinorEditOk, mailOk, browserOk, calendarOk, household, codeOk, lookNowOk, assistantOk, lookCameraOk, whoIsThatOk, identifyThingOk, investigateOk, selfKnowledgeOk, services))) continue;
    const status = statuses.get(manifest.id);
    if (status && (status.status !== "enabled" || status.smokeOk === false)) continue;
    candidates.set(manifest.id, { id: manifest.id, priority: offer?.priority ?? 1000 });
  }
  if (services.notesOk) for (const id of NOTES_TOOL_IDS) candidates.set(id, { id, priority: 20 });
  // HOME-07: a running guided session in this chat (toolGates.ts decides); the tool is dropped before any other tool is on a full set.
  if (services.guidedOk) candidates.set(GUIDED_STEP_TOOL_ID, { id: GUIDED_STEP_TOOL_ID, priority: 20 });
  for (const tool of REGISTERED_TOOLS) {
    // PROJECT-TOOL-REFUSAL-01: start_project's `type` enum is the registered project types; with none registered every call can only fail, so the tool is not offered (rule 6).
    if (tool.id === START_PROJECT_TOOL_ID && listProjectTypes().length === 0 && !offerOverridesForTests.has(tool.id)) continue;
    if (offerOverridesForTests.has(tool.id) || offerPassesGate(tool.offer, answerImagesOk, picturesOk, videosOk, musicOk, musicEditOk, itemRefOk, musicBandOk, videoEditOk, musicObject, writingFormatOk, editPictureOk, voiceoverOk, filmOk, houseOk, uptimeOk, inspiredVoiceOk, referenceVideoOk, sceneOk, songNameOk, impressionOk, videoFrameToPictureOk, musicSongOk, musicMinorEditOk, mailOk, browserOk, calendarOk, household, codeOk, lookNowOk, assistantOk, lookCameraOk, whoIsThatOk, identifyThingOk, investigateOk, selfKnowledgeOk, services)) candidates.set(tool.id, { id: tool.id, priority: tool.offer.priority ?? 1000 });
  }

  // WRITE-PROMPT-CHAT-01: `write_prompt` is set aside while every existing shrink runs, so no existing offer set changes because of it. It is added
  // back after them: with room it simply joins; on a full media turn the two voice tools a media request never needs (`make_speech`, then `change_voice`) give way
  // one at a time to make room for it, and if that is still not enough it is the one left out. No other tool is ever displaced.
  const writerEntry = candidates.get("write_prompt");
  candidates.delete("write_prompt");
  // CHAT-ASSIST-01 (RULES rule 1): the assistant tool is set aside the same way, so no existing shrink changes because of it. It comes back
  // before `write_prompt`, and the rarely used tools in ASSISTANT_SWAP_ORDER give way to it.
  const assistantEntry = candidates.get("assistant");
  candidates.delete("assistant");
  // MONEY-01 (RULES rule 1): `money` is set aside while every other offer is placed, so it can never take an existing tool's place.
  const moneyEntry = candidates.get("money");
  candidates.delete("money");
  // VIDEO-FRAME-TO-PICTURE-01: the still capture gives way before the established video tools when a measured model has a tight tool cap.
  if (candidates.size > cap) candidates.delete("video.frame_to_picture");

  // SCENE-01c is newest and always gives way first; adding it must never
  // perturb which established conditional tool survives an overloaded set.
  if (candidates.size > cap) candidates.delete("song_name");
  // ROBOT-LOOK-NOW-01: `look_now` is the newest offer, so on an overloaded set it gives way next.
  if (candidates.size > cap) candidates.delete("look_now");
  if (candidates.size > cap) candidates.delete("scene");
  if (candidates.size > cap) candidates.delete("impression");
  // HOUSEHOLD-TOOLS-00: the household service tools are the newest offers, so they give way next, last registered first, before any older tool is touched.
  for (const id of [...household].reverse()) { if (candidates.size <= cap) break; candidates.delete(id); }
  // AUDIO-PARITY-01 V1/V2: `change_voice` is the newest tool and gives way first, before any other set. TOOL-OFFER-VOICEOVER-01: `voiceover` keeps its
  // place whenever the gate offered it; the tools in VOICEOVER_SWAP_ORDER (independent of the music and video sets) give way after the other shrinks
  // if the set is still over the cap. The person's wording never decides this (rule 1): the old VOICEOVER_INTENT swap kept `voiceover` only for a
  // message that matched a pattern. Without `voiceover` in the set, nothing here changes any existing worst case.
  for (const id of [MAKE_INSPIRED_VOICE_TOOL_ID, CHANGE_VOICE_TOOL_ID]) { if (candidates.size <= cap) break; candidates.delete(id); }
  const structuralKeep = new Set<string>();
  // rule: tools.keep_pointed_at (docs/plans/turn-rule-literals-2026-12-24.md)
  if (structural.hasPicture) for (const id of ["identify_thing", "who_is_that", "edit_picture", "investigate_screen"]) if (candidates.has(id)) structuralKeep.add(id);
  if (structural.songReference) structuralKeep.add("make_band");
  // rule: tools.keep_pointed_at (docs/plans/turn-rule-literals-2026-12-24.md)
  if (structural.musicInConversation) for (const id of ["edit_music", "edit_band", "edit_album", "edit_song_style"]) if (candidates.has(id)) structuralKeep.add(id);
  // VIDEO-CHAT-01: the video set (at most four tools) keeps its place; when the total would pass the cap, the music set shrinks first, except for a structurally pointed-at tool.
  if (candidates.size > cap && candidates.has("video.frame_to_picture")) candidates.delete("video.frame_to_picture");
  if (candidates.size > cap && (candidates.has("edit_video") || candidates.has("make_film") || candidates.has("make_reference_video"))) {
    for (const id of MUSIC_SHRINK_ORDER) { if (candidates.size <= cap) break; if (!structuralKeep.has(id)) candidates.delete(id); }
  }
  // MUSIC-STUDIO-HOME: the studio tools are the newest and the least needed, so they also give way (and only they) when the music set alone would pass the cap.
  const studioShrinkOrder = [...STUDIO_SHRINK_ORDER.slice(0, 2), "paperless", "mealie", ...STUDIO_SHRINK_ORDER.slice(2)].filter((id) => !structuralKeep.has(id));
  for (const id of studioShrinkOrder) {
    if (candidates.size <= cap) break;
    if (id === "edit_music" && !(candidates.has("edit_band") || candidates.has("edit_album") || candidates.has("edit_song_style"))) continue;
    candidates.delete(id);
  }
  if (candidates.has("voiceover")) {
    for (const id of VOICEOVER_SWAP_ORDER) { if (candidates.size <= cap) break; candidates.delete(id); }
    // A model whose cap leaves no room even then (a small cap) gives up the newest tool rather than fail the turn: the old order, kept.
    if (candidates.size > cap) candidates.delete("voiceover");
  }
  if (assistantEntry) {
    candidates.set("assistant", assistantEntry);
    for (const id of ASSISTANT_SWAP_ORDER) { if (candidates.size <= cap) break; candidates.delete(id); }
    if (candidates.size > cap) candidates.delete("assistant");
  }
  if (writerEntry) {
    candidates.set("write_prompt", writerEntry);
    for (const id of WRITE_PROMPT_SWAP_ORDER) { if (candidates.size <= cap) break; candidates.delete(id); }
    if (candidates.size > cap) candidates.delete("write_prompt");
  }
  // A picture in an adult's chat with pictures and video ready passes the cap: the screen reader gives way first (identify_thing still looks at the
  // picture), then the self-description, so a turn is answered rather than failed.
  for (const id of ["investigate_screen", "self_knowledge"]) { if (candidates.size <= cap) break; candidates.delete(id); }
  // BRIEF-CAP-01: a message that only matched the note words must not fail a full offer; the note tools give way, writing ones first.
  for (const id of [...NOTES_TOOL_IDS].reverse()) { if (candidates.size <= cap) break; candidates.delete(id); }
  if (moneyEntry && candidates.size < cap) candidates.set("money", moneyEntry);
  const ordered = [...candidates.values()].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  while (ordered.length > cap && (NOTES_TOOL_IDS.includes(ordered.at(-1)!.id as typeof NOTES_TOOL_IDS[number]) || ordered.at(-1)!.id === GUIDED_STEP_TOOL_ID)) ordered.pop();
  if (ordered.length > cap) {
    throw new Error(`Derived tool offer set (${ordered.length}) exceeds the model cap (${cap}): ${ordered.map((tool) => tool.id).join(", ")}.`);
  }
  return { ...budget, tools_offered: ordered.map(({ id }) => id) };
}

/** TOOL-ORDER-01: the order the tools block is written in. The engine resumes a request only from the end of an earlier one (or a 4,096-token
 * checkpoint), so two turns that offer different tool sets share only the bytes before their first difference. Sorted by name alone, a media tool
 * offered on one turn and not the next sat between base tools and cut the shared start short. Base tools (offered on every turn) now come first,
 * by name, and the conditional ones after them, by name: the base block is the same bytes on every turn and a conditional tool only changes the tail.
 * Same names, same specs, only the order differs; the model chooses a tool by its name, so no rule is touched. */
export function stableToolOrder(ids: readonly string[]): string[] {
  const base = new Set<string>();
  try { for (const manifest of listInstalledManifests()) if (manifest.offer?.mode === "base") base.add(manifest.id); } catch { /* an unreadable manifest list falls back to name order */ }
  for (const tool of REGISTERED_TOOLS) if (tool.offer.mode === "base") base.add(tool.id);
  return ids.slice().sort((a, b) => (base.has(a) ? 0 : 1) - (base.has(b) ? 0 : 1) || (a < b ? -1 : a > b ? 1 : 0));
}

/** AUDIT-TOOLS-01 (efficiency audit 2026-11-06, item 4): how many tools a turn offered the model and how many characters their schemas
 * (`{ id, description, args }` as `toolSpecFor` returns them, the same JSON the engine receives) came to, recorded in the turn's `stats`.
 * A turn whose budget runs no tool round (the robot's Pi, a model with no record, `rounds: 0`) offered none. `specFor` is passed in
 * so this file keeps importing no node. */
export function toolsOfferedStat(budget: Pick<TurnBudget, "tools_offered" | "model_transitions" | "rounds">, specFor: (id: string) => { id: string; description: string; args: unknown } | null): { count: number; chars: number } {
  if (!budget.model_transitions || budget.rounds <= 0) return { count: 0, chars: 0 };
  let count = 0;
  let chars = 0;
  for (const id of budget.tools_offered) {
    const spec = specFor(id);
    if (spec === null) continue;
    count += 1;
    chars += JSON.stringify({ id: spec.id, description: spec.description, args: spec.args }).length;
  }
  return { count, chars };
}
