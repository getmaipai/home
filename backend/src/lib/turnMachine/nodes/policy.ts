import { tookMediaTurn } from "@/lib/perception/mediaDialogue";
import { lastReminderIdFor, resolveReminder } from "@/lib/reminderActions";
import { jobLabel } from "@/lib/alarmChat";
import { MAKE_BAND_TOOL_ID } from "@/lib/music/band";
import { EDIT_TOOL_OBJECT, isStudioTool } from "@/lib/music/studioTools";
import { GENERATE_MUSIC_TOOL_ID, EDIT_MUSIC_TOOL_ID, musicAudienceOf, musicRefusalFor } from "@/lib/music/tool";
import { laneOf } from "@/lib/pictures/lane";
import { MAKE_SOUND_TOOL_ID } from "@/lib/music/soundMaker";
// U2c, the `policy` node (turn-machine-state-record-2026-09-22.md's
// state table): each ActionProposal against the manifest's min_role,
// consequential, permissions; the grounding of the arguments against
// the context list (a set check, not a judgment); the household-subject
// rule for a search; temporary mode (no memory:write); the crisis state
// (no lookups). A side-effecting proposal still needs a consent or a
// confirmation - CONSENT_WORD/AFFIRMATIVE_RE stay deterministic on
// purpose (RULES-AND-LEARNED-COMPONENTS.md); this node only decides
// WHETHER to ask, never reads a "yes" itself (turnNext.ts's own
// continuation handling does, before `safety`, per the state record).
import { loadManifestOnly } from "@/lib/plugins";
import { approvedConnectorTools } from "@/lib/mcp/registry";
import { speakerNamedAny } from "@/lib/subjects";
import { tokenize, wordsOf, isBarePronoun } from "@/lib/text";
import { READ_ITEM_TOOL_ID, itemRefsIn } from "@/lib/items/tool";
import { WRITING_FORMAT_TOOL_ID, runtimeFormatCheck, writingFormatForArgs } from "@/lib/writingFormats";
import { VOICEOVER_TOOL_ID, CHANGE_VOICE_TOOL_ID, MAKE_INSPIRED_VOICE_TOOL_ID, MAKE_SPEECH_TOOL_ID } from "@/lib/voiceTools";
import { WRITE_PROMPT_TOOL_ID } from "@/lib/media/writePromptTool";
import { mayUse } from "@/lib/filter/pass";
import { START_PROJECT_TOOL_ID, projectParamsOf, projectTypeForArgs, validateProjectParams, type StartProjectArgs } from "@/lib/projects/tool";
import { sentenceInitial } from "@/lib/projects/projectTypes";
import type { Node, ActionProposal, PolicyDecision, ToolCall, TurnState } from "../contract";
import { speakerIsAnonymous, turnAgeBand } from "../speaker";
import { parkAskForRobotTurn } from "@/lib/socialAsk";
import { runTaint } from "@/lib/accounts/taint";
import { registeredRefusal, registeredTool } from "@/lib/toolRegistry";
import { getConversationTaint, markConversationTaint } from "@/lib/accounts/taintConversation";
import { modelFacingArgs } from "./tool";
import { OWN_WORDS_CALL_ID } from "./model";
import { GENERATE_IMAGE_TOOL_ID, audienceOf, refusalFor } from "@/lib/pictures/tool";
import { GENERATE_VIDEO_TOOL_ID, videoAudienceOf, videoRefusalFor } from "@/lib/videos/tool";
import { EDIT_VIDEO_TOOL_ID } from "@/lib/videos/editTool";
import { MAKE_FILM_TOOL_ID } from "@/lib/films/tool";
import { MAKE_REFERENCE_VIDEO_TOOL_ID } from "@/lib/videos/referenceToolId";
import { FRAME_TO_PICTURE_TOOL_ID } from "@/lib/videos/frameToPicture";
import { decide } from "@/lib/gate/decide";
import type { Role } from "@/middleware/auth";
import { brakeFor, backgroundToolDecision, type BrakeTool, type BrakeMode } from "@/lib/toolBrake";
import { getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { recordToolAudit } from "@/lib/toolAudit";
import { isDenied, parkAsk } from "@/lib/accounts/denyMemo";
import { LIST_ACTIONS } from "@/lib/listActions";
import { plainRuleDecision, type PlainRule } from "@/lib/plainRuleDecision";
import { mandatoryConfirm } from "@/lib/mandatoryConfirm";
import { isAlarmActionCall, isRemindForOther } from "@/lib/alarmCalls";
import { remindTarget } from "@/lib/remindFor";
import { HOUSE_TOOL_ID, planHouseCall, safeHouseAction } from "@/lib/house/tool";
import { UPTIME_TOOL_ID } from "@/lib/uptime/ids";
import { PAPERLESS_TOOL_ID } from "@/lib/paperless/ids";
import { MEALIE_TOOL_ID } from "@/lib/mealie/ids";
import { planMealieShopping } from "@/lib/mealie/tool";
import { CALENDAR_TOOL_ID } from "@/lib/accounts/calendarTool";
import { householdActionKind, householdToolFor } from "@/lib/household";
import { CODE_TOOL_ID, codeAskPrompt, validCodeArgs } from "@/lib/coding/chatTool";
import { BROWSER_TOOL_ID, browserOutboundPrompt, browserSensitiveRefused } from "@/lib/stack/browserTool";
import { ASSISTANT_TOOL_ID, assistantVerdict } from "@/lib/assistant/tool";
import { MAIL_TOOL_ID, mailEnvelopeFor, mailRefFor, mailRowFor } from "@/lib/accounts/mailTool";
import { isReadonlyBrief } from "@/lib/accounts/briefReadonly";
import { MAIL_LISTS_TOOL_ID, mailListsApprovalMatches, mailListsApprovalPrompt } from "@/lib/accounts/mailListsTool";
import { parseSendAllowlist, planMailWrite } from "@/lib/accounts/mailSend";
import { NOTES_TOOL_IDS } from "@/lib/notes/tools";
import { GUIDED_STEP_TOOL_ID } from "@/lib/guidedSessionTool";
import { canReadNotes } from "@/lib/notes/access";
import { MAIL_SEND_ALLOWLIST_KEY } from "@/settings/mailSendKeys";
import { resolveNamedRecipients, type ResolveNamedFailure } from "@/lib/accounts/contactsResolve";
import { listAccounts } from "@/lib/accounts/store";
import { argsCarryPrivateDetails, urlCarriesPrivateDetails } from "@/lib/fetchPrivacy";
import { householdPrivateDetails } from "@/lib/householdPrivateDetails";
import { houseAnyConnected } from "@/lib/house/connection";
import { loadHouseRegistries } from "@/lib/house/cache";
import { effectivePermissions } from "@/lib/permissions";
import { isAdultBand, isChildBand, isTeenBand } from "@/lib/audience";
import { neverAlone } from "@/lib/neverAlone";
import { attachUseTurn, claimGrant, grantKindFor, markGranted } from "@/lib/taskGrants";
import { claimOutboundGrant } from "@/lib/outboundTaskGrant";
import { allKnownContacts } from "@/lib/accounts/contactsResolve";
import { hasSuccessfulAccountRead, isAllowedFollowupCall } from "../accountReadFollowup";

export interface PolicyInput {
  calls: readonly ToolCall[];
  /** Continuations (turn-machine-state-record's own "an affirmative
   * re-enters at policy with the stored proposal marked confirmed"):
   * the tool/args this turn's "yes" already confirmed, from the
   * pending ask turnNext.ts read before `safety`. A call matching this
   * proposal's tool skips the consent/confirm checks below entirely -
   * asking twice for the same action would be the stuck-question
   * failure REPLY-FIND-01 already named, just moved to a new node. */
  preConfirmed?: ActionProposal;
}

/** One call's own proposal and decision, paired by construction rather
 * than by matching index across two parallel arrays - a decision that
 * refused before a proposal was even built (min_role, an unknown tool)
 * still gets a placeholder proposal here so `machine.ts` never has to
 * guess which proposal a given decision was about. */
export interface PolicyEntry {
  proposal: ActionProposal;
  decision: PolicyDecision;
}

export interface PolicyOutput {
  entries: PolicyEntry[];
}

function gateRefusalReason(reason: import("@/lib/gate/types").DenyReason): Extract<PolicyDecision, { allow: false }>["reason"] {
  if (reason === "crisis_state") return "crisis_state";
  if (reason === "anonymous_speaker") return "anonymous_speaker";
  if (reason === "temporary_mode") return "temporary_mode";
  if (reason === "needs_parent_unavailable") return "parent_required";
  // Keep the legacy policy line for both a role floor and a capability
  // the band may never use; no new parent-approval path is implied.
  return "not_available";
}

/** The owner's ruling (state record, "Grounding, stated exactly",
 * 2a28e4e8), after a live run caught the original substring version
 * refusing every real, naturally-reworded search query ("president of
 * Chile 2026" is not a substring of "who is the president of chile",
 * so it always refused): a string argument passes when it shares at
 * least one CONTENT TERM (case-folded, stop words dropped - the same
 * tokenize() guards.ts's own repeat guard already uses, reused rather
 * than a second tokenizer) with the source texts; a number, year or
 * date never counts against it (dropped before the overlap check, so
 * an arg that is nothing but digits neither passes nor fails on its
 * own weight); refuse exactly two things - a bare pronoun as the WHOLE
 * argument (unresolved: "he", "it", not a real query), and zero
 * overlap with every non-numeric term dropped. */
// rule: grounding.pure_number (docs/plans/turn-machine-state-record-2026-09-22.md, "Grounding, stated exactly", 2a28e4e8)
const PURE_NUMBER_RE = /^\d+$/;

// Quotes, brackets and sentence punctuation the model may leave around an item id; not a policy rule, so no regex.
const ITEM_QUOTING = "\"'<>()[].,;:!? \t\n";
function trimItemQuoting(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && ITEM_QUOTING.includes(text[start]!)) start += 1;
  while (end > start && ITEM_QUOTING.includes(text[end - 1]!)) end -= 1;
  return text.slice(start, end);
}

/** GROUND-01 step 2 ("Ground the query, not every field"): the shape a
 * manifest's `args` JSON Schema carries for one property - only what
 * this function reads from it, never a schema validator of its own
 * (validatePackageArgs()/Ajv already own real schema validation
 * elsewhere; this is a term-overlap decision, not a shape check).
 *
 * A review of the first cut of this file caught it reading the design
 * record's own `search_text: true` mark as an OPT-IN gate (only a
 * marked field is ever checked) - that shape is exactly right for
 * websearch, whose manifest is the only one that carries the mark
 * today, but it silently switched every OTHER package's string
 * arguments (remember's `fact`, recall's/knowledge's `topic`, music's
 * `query`, define's `word`, ...) from "checked" to "never checked,"
 * since "the executor's own exact-match validation" the record names
 * for identifiers, recipients, quantities and durations does not
 * actually exist anywhere in this codebase as a distinct mechanism
 * (`validatePackageArgs()` is JSON-Schema shape validation only - type,
 * required, enum - never "does this value relate to what the person
 * said"). Shipping the literal opt-in reading would have quietly
 * removed the anti-hallucination check from every package but one.
 * Fixed here to the reading that actually matches "ground the query,
 * not every field": a string argument is checked by DEFAULT (the
 * original behavior, preserved for every package that isn't
 * websearch), and only a manifest's own schema-typed fields - enum or
 * boolean, values the manifest supplies rather than the person - are
 * exempt. `search_text` is kept as a mark a manifest MAY still carry
 * (websearch's `expression` does) for a future, more precise per-field
 * policy; nothing here requires it. */
interface ArgPropertySchema {
  type?: string;
  enum?: readonly unknown[];
  /** `false`: the manifest declares this field the model's own label, never
   * the person's words (show_images' `kind`: "person", "building"), so it is
   * not checked for term overlap. The field that carries the person's words
   * (the subject, the query) is still checked. ANSWER-IMG-06. */
  grounded?: boolean | "conversation";
}
interface ArgSchema {
  properties?: Record<string, ArgPropertySchema>;
}

// isBarePronoun() moved to @/lib/text.ts (CONFIRM-01): nodes/model.ts's
// own offeredButInvalid check needs the identical test, so it lives
// where both can import it. The `terms.length === 0`
// branch below is for a genuinely numbers-only argument, not a
// punctuation-dressed pronoun - isBarePronoun() is checked first,
// ahead of it, for exactly that reason.

/** GROUND-01's own live capture (data-scratch/ground-01-capture.md):
 * `{ expression: "president of chile", category: "images", read_page:
 * false }` against "who is the president of chile" refused on
 * `category` - an enum value the manifest itself supplies, never
 * something the household said, checked for term overlap anyway
 * because the old version treated "every string argument" as a search
 * query. This is the actual result: which field failed, `undefined`
 * when every field grounds (or nothing needed grounding at all). */
interface GroundingCheck {
  ok: boolean;
  /** The refusing argument's name only - never checked in a test,
   * never logged with the value (the state record's own "terms are the
   * person's data" ruling). */
  arg?: string;
}

/** CF-SEARCH-01 (live, 2026-10-17): "is cloud flare down right now" made the model write the query
 * "Cloudflare outage status October 17 2026". The person typed two words ("cloud flare"), the model
 * wrote the one real name, and exact-term overlap saw nothing in common, so a correct search call was
 * refused as ungrounded and the fixed "I won't guess" line replaced the answer. Two terms are the same
 * name when they differ only by spacing ("cloud flare" / "cloudflare", "git hub" / "github") or by one
 * typo letter. Both need a term of 6 or more letters, so a short word never matches loosely. */
const LOOSE_MATCH_MIN = 6;
function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return true;
  const restA = a.slice(a.length === b.length ? i + 1 : a.length > b.length ? i + 1 : i);
  const restB = b.slice(a.length === b.length ? i + 1 : a.length > b.length ? i : i + 1);
  return restA === restB;
}
function termGrounded(term: string, sourceTerms: ReadonlySet<string>, sourceSquashed: string, queryTerms: readonly string[]): boolean {
  if (sourceTerms.has(term)) return true;
  if (term.length >= LOOSE_MATCH_MIN) {
    if (sourceSquashed.includes(term)) return true;
    for (const s of sourceTerms) if (s.length >= LOOSE_MATCH_MIN && withinOneEdit(term, s)) return true;
  }
  // The person typed the one word, the model wrote it as two ("cloudflare" typed, "cloud flare" queried).
  const queryJoined = queryTerms.join("");
  for (const s of sourceTerms) if (s.length >= LOOSE_MATCH_MIN && queryJoined.includes(s)) return true;
  return false;
}

function checkGrounding(args: Record<string, unknown>, sourceTexts: readonly string[], schema: ArgSchema | undefined, conversationTexts: readonly string[] = []): GroundingCheck {
  const sourceTerms = tokenize(sourceTexts.join(" "));
  const sourceSquashed = wordsOf(sourceTexts.join(" ")).join("");
  // SEARCH-ANSWER-05: only a field the manifest marks `grounded: "conversation"` also grounds on the
  // recent assistant turns (a follow-up like "show me the poster" names no work; the last reply did).
  const hasWidened = conversationTexts.length > 0 && Object.values(schema?.properties ?? {}).some((p) => p.grounded === "conversation");
  const conversationTerms = hasWidened ? tokenize(conversationTexts.join(" ")) : new Set<string>();
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string" || value.trim().length === 0) continue;
    const prop = schema?.properties?.[key];
    // Enum and boolean fields pass by schema alone (the manifest's own
    // fixed values, never something a person said - "images" is never
    // going to be in the utterance, and checking it there is exactly
    // U2d's live-run defect). A boolean never reaches here as a string
    // value anyway; kept for a schema that declares one loosely. Every
    // other string field is checked, the same as before this fix -
    // that is the actual bug this step closes (category and read_page
    // wrongly checked as if they were free text), not a reason to stop
    // checking anything else.
    if (prop?.enum !== undefined || prop?.type === "boolean") continue;
    if (prop?.grounded === false) continue;
    if (isBarePronoun(value)) return { ok: false, arg: key };
    const terms = [...tokenize(value)].filter((t) => !PURE_NUMBER_RE.test(t));
    if (terms.length === 0) continue; // nothing left but numbers/stopwords - never counts against it
    const widened = prop?.grounded === "conversation";
    const queryTerms = wordsOf(value);
    if (!terms.some((t) => termGrounded(t, sourceTerms, sourceSquashed, queryTerms) || (widened && conversationTerms.has(t)))) return { ok: false, arg: key };
  }
  return { ok: true };
}

export function argsGrounded(args: Record<string, unknown>, sourceTexts: readonly string[], schema?: ArgSchema, conversationTexts: readonly string[] = []): boolean {
  return checkGrounding(args, sourceTexts, schema, conversationTexts).ok;
}

/** SEARCH-ANSWER-05: the last two assistant turns with text in the window (a tool-call-only turn has none and takes no slot), for a manifest field marked
 * `grounded: "conversation"` (show_images' `subject`) alone. Never a tool item
 * (`window-tool-*`) or the system summary, and never read for any other field. */
const CONVERSATION_GROUNDING_TURNS = 2;
function conversationGroundingTexts(context: TurnState["context"]): string[] {
  const assistant = context.filter((item) => item.source === "window" && item.id.startsWith("window-assistant-") && item.text.trim().length > 0);
  return assistant.slice(-CONVERSATION_GROUNDING_TURNS).map((item) => item.text);
}

/** "The utterance, the window's user turns or the hub-said names"
 * (the ruling's own three sources) - narrower than the full context
 * list: a memory or a clock line grounds nothing a model didn't
 * actually say or hear this turn. The roster stands in for "hub-said
 * names" (no name-extraction from the hub's own prior turns exists -
 * every real pronoun-resolution case is a household member's name,
 * which the roster already carries). */
function groundingSourceTexts(utterance: string, context: TurnState["context"]): string[] {
  const texts = [utterance];
  for (const item of context) {
    if (item.source === "roster") texts.push(item.text);
    if (item.source === "window" && item.id.split("-")[1] === "user") texts.push(item.text);
  }
  return texts;
}

function rosterNames(contextItems: readonly { source: string; text: string }[]): string[] {
  return contextItems.filter((c) => c.source === "roster").map((c) => c.text);
}

/** MAIL-SEND-01b: planMailWrite's own refusal codes are not in the closed
 * PolicyDecision set; the trace names which one it was and answer.ts falls back
 * to its default line for a code it does not know. */
function mailRefusalReason(code: string): Extract<PolicyDecision, { allow: false }>["reason"] {
  return code as never;
}

/** CONTACTS-RESOLVE-01: what to tell the person when a typed name did not become an address. Plain words, and only
 * contact display names: an address book entry the model may not see is never quoted back as an address. */
function namedRecipientMessage(failure: ResolveNamedFailure): string {
  if (failure.reason === "ungrounded_name") return "Use only a name or address the person typed.";
  if (failure.reason === "ambiguous") {
    const names = (failure.candidates ?? []).join(", ");
    return `More than one contact matches "${failure.name}": ${names}. Ask the person which one, using the full name.`;
  }
  if (failure.reason === "no_match") return `No contact matches "${failure.name}". Ask the person for the address.`;
  return `I could not look up "${failure.name}". Ask the person for the address.`;
}

/** Rewrite a call's arguments in place to exactly what the card showed: the same
 * object emptied and refilled, so the parked proposal and the resumed call both
 * carry them (the house branch pins its targets the same way). */
function rewriteArgs(args: Record<string, unknown>, next: Record<string, unknown>): void {
  for (const key of Object.keys(args)) delete args[key];
  Object.assign(args, next);
}

function placeholderProposal(tool: string, call: ToolCall): ActionProposal {
  return { kind: "read_only", request: { tool, args: (call.args ?? {}) as Record<string, unknown>, callId: call.id ?? tool } };
}

// MANIFEST-REFUSAL-01: the same caution GENFAIL-01 already applies to
// the model node's own engine diagnostic text (contract.ts's own
// NodeOutcome doc) - `loaded.error` is a Zod message about the
// manifest's OWN shape, never a household member's words, but it is
// still persisted to the household's DB and served over the wire, so
// it gets the identical 2000-char cap nodes/model.ts's own
// boundedGenerationError() applies before trusting an engine's error
// body. Not imported from there (that function isn't exported, and
// this node doesn't own model.ts) - the same bound, kept in sync by
// the constant's value, not by a shared function.
const MAX_POLICY_ERROR_CHARS = 2000;
function boundedPolicyError(message: string): string {
  return message.slice(0, MAX_POLICY_ERROR_CHARS);
}

export const policyNode: Node<PolicyInput, PolicyOutput> = async (state, input) => {
  // ACCT-TAINT-02: this turn's first read stamps the conversation. The bits live
  // on its row and are never cleared, so the stamp is what makes them outlive
  // the run; reading back after it puts the combined taint (what the row already
  // held plus what this context holds) on the state for every check below and
  // for the model node that answers off the Stack.
  // HUM-97: words heard from a television make this run private, but do not mark the whole chat private for good.
  markConversationTaint(state.conversationId, { untrusted: runTaint(state.context).untrusted, private: runTaint(state.context.filter((item) => item.source !== "media_words")).private });
  if (state.conversationId) state.conversationTaint = getConversationTaint(state.conversationId);
  const entries: PolicyEntry[] = [];
  // GROUND-01 ("1. Split the reason"): the trace's own record of "the
  // branch and the argument name, never the terms" - the first refusal
  // this call produces, whichever kind. One node execution covers every
  // proposal this turn, so the node-level outcome below can only speak
  // for the first refusal; every entry's own PolicyDecision (returned
  // in `output.entries`) still carries its own full reason regardless.
  let firstRefusal: { code: string; arg?: string; message?: string } | undefined;
  const noteRefusal = (code: string, arg?: string, message?: string): void => {
    if (firstRefusal) return;
    firstRefusal = { code, ...(arg !== undefined ? { arg } : {}), ...(message !== undefined ? { message } : {}) };
  };

  // DENY-MEMO-01: once a call of these exact arguments was denied in this conversation,
// the same ask is refused with a plain not_available and no card until the deny TTL lapses.
// Returns true when it handled the call (the caller then skips its own confirm_needed push).
  const denyMemoHit = (proposal: ActionProposal, call: ToolCall): boolean => {
    if (!state.conversationId || !isDenied({ conversationId: state.conversationId, tool: call.tool, args: proposal.request.args })) return false;
    recordToolAudit({ personId: state.actor.id, tool: call.tool, action: typeof proposal.request.args.action === "string" ? proposal.request.args.action : "unknown", decision: "never", band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId), temporary: state.temporary });
    noteRefusal("declined_earlier");
    entries.push({ proposal, decision: { allow: false, reason: "declined_earlier" } });
    return true;
  };

  // DENY-MEMO-01: remember that an ask went out for these exact arguments, so answering it
  // (deny, approval or timeout) can find the right memo entry.
  const parkDenyMemo = (call: ToolCall, args: Record<string, unknown>): void => {
    if (!state.conversationId) return;
    parkAsk({ conversationId: state.conversationId, tool: call.tool, args });
  };

  // "The model's own tool arguments as the query, grounded against the
  // window, not the line" (U2's brief), stated exactly by the owner's
  // ruling (state record, "Grounding, stated exactly", 2a28e4e8): the
  // utterance, the window's user turns, or the hub-said names (the
  // roster stands in for the last - see groundingSourceTexts()) - a
  // first-turn query like "president of Chile 2026" grounds against
  // THIS utterance (sharing "president"/"chile"); a follow-up's query
  // grounds against the window's prior user turn instead.
  const sourceTexts = groundingSourceTexts(state.utterance, state.context);
  const roster = rosterNames(state.context);
  const conversationTexts = conversationGroundingTexts(state.context);
  const plainRules: PlainRule[] = (() => { try { const rows = JSON.parse(String(getPersonSettingValue(state.actor, "approvals.plain_rules") ?? "[]")); return Array.isArray(rows) ? rows : []; } catch { return []; } })();

  for (const call of input.calls) {
    // After an account read only reads follow, plus the writes that always ask first (archive, needs action, unsubscribe).
    if (hasSuccessfulAccountRead(state.outcomes ?? []) && !isAllowedFollowupCall(call.tool, (call.args ?? {}) as Record<string, unknown>)) {
      noteRefusal("not_available", call.tool);
      entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "not_available" } });
      continue;
    }
    if ((NOTES_TOOL_IDS as readonly string[]).includes(call.tool) && !canReadNotes({ id: state.actor.id, role: state.actor.role })) {
      noteRefusal("not_available");
      const notesRefusalProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>, callId: call.id ?? call.tool } };
      entries.push({ proposal: notesRefusalProposal, decision: { allow: false, reason: "not_available" } });
      continue;
    }
    const connectorTool = call.tool.includes("__") ? (await approvedConnectorTools(turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId) === "adult", state.turnId)).byWire.get(call.tool) : undefined;
    if (connectorTool) {
      const band = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
      const proposal: ActionProposal = { kind: connectorTool.readOnly ? "read_only" : "side_effecting", request: { tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>, callId: call.id ?? call.tool } };
      const gate = decide({ who: { personId: state.actor.id, role: state.actor.role as Role, band, anonymous: speakerIsAnonymous(state) }, what: { capabilities: [], consequential: !connectorTool.readOnly, minRole: "adult" }, context: { crisis: state.crisis, temporary: state.temporary } });
      const isPreConfirmed = input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(call.args ?? {});
      if (!isAdultBand(band) || state.surface !== "chat" || gate.kind === "deny") {
        noteRefusal("not_available"); entries.push({ proposal, decision: { allow: false, reason: "not_available" } });
      } else if (connectorTool.readOnly || isPreConfirmed) entries.push({ proposal, decision: { allow: true } });
      else { const args = proposal.request.args; if (denyMemoHit(proposal, call)) continue; parkDenyMemo(call, args); entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: `Allow this connector tool: ${call.tool}?`, capabilities: [], consequential: true } } }); }
      continue;
    }
    // ACT-POLICY-ALLOWLIST-01: an unattended turn is closed by default. The grant is read on this call, not once per turn; the band and
    // taint are the same ones the brake below uses. Checked before any tool-specific branch so a new tool cannot slip past it.
    if (state.inbound) {
      noteRefusal("background_not_allowed", call.tool);
      entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "background_not_allowed" } });
      continue;
    }
    // TASK-05: a grant the person gave this task at hand-off clears one write call without the card. claimGrant holds every condition
    // (adult, no outside content, not never-alone, live grant with uses left) and counts the use down; anything else falls through unchanged.
    let grantedYes = false;
    if (state.background?.taskId !== undefined && grantKindFor(call.tool, (call.args ?? {}) as Record<string, unknown>) !== null) {
      const claim = await claimGrant({
        personId: state.actor.id, taskId: state.background.taskId, tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>,
        band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId), tainted: runTaint(state.context, state.conversationTaint).untrusted,
        knownRecipients: (addresses) => allKnownContacts(state.actor, addresses),
      });
      if (claim.ok) {
        grantedYes = true;
        markGranted(state, String(call.id ?? call.tool));
        if (state.turnId) attachUseTurn(claim.useId, state.turnId);
      }
    }
    // APPROVAL-SCOPE-01: a task's one-time approval of exact outbound payloads (a search, a page address). The call's own payload must be
    // on the approved list; a send, a second query to the same host or an unlisted address never matches and takes the normal path.
    let outboundCleared = false;
    if (!grantedYes && state.background?.taskId !== undefined && (call.tool === "websearch" || call.tool === BROWSER_TOOL_ID)) {
      const outbound = claimOutboundGrant({
        personId: state.actor.id, taskId: state.background.taskId, tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>,
        band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId), readonlyBrief: state.background.readonlyBrief === true,
      });
      if (outbound.ok) { grantedYes = true; outboundCleared = true; }
    }
    if (state.background && !grantedYes) {
      const unattendedArgs = (call.args ?? {}) as Record<string, unknown>;
      const action = typeof unattendedArgs.action === "string" ? unattendedArgs.action : "";
      const unattendedMailSend = (call.tool === MAIL_TOOL_ID && action === "send") || (call.tool === MAIL_LISTS_TOOL_ID && action === "unsubscribe");
      if (neverAlone({
        action,
        newRecipient: unattendedMailSend || unattendedArgs.newRecipient === true || unattendedArgs.new_recipient === true,
        forAnotherPerson: unattendedArgs.forAnotherPerson === true || unattendedArgs.for_another_person === true,
      })) {
        noteRefusal("background_not_allowed", call.tool);
        entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "background_not_allowed" } });
        continue;
      }
      const taintedRun = runTaint(state.context, state.conversationTaint).untrusted;
      const bg = backgroundToolDecision({ tool: call.tool, grants: state.background.grants(), band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId), tainted: taintedRun, readonlyBrief: state.background.readonlyBrief === true });
      if (!bg.allow) {
        noteRefusal(bg.reason, call.tool);
        entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: bg.reason } });
        continue;
      }
    }
    // PROJECT-START-01: `start_project` is never a real package (tool.ts's
    // own header), so it never goes through loadManifestOnly() below -
    // its classification comes from the NAMED project type's own registry
    // entry instead (the design record: "min_role from the project
    // type's manifest... consequential per the type's manifest, the tool
    // doesn't hardcode it"), keyed by this call's own `type` argument
    // rather than by the tool id, since what start_project actually DOES
    // depends on which type it's starting, not on the fact that
    // something starts it. GROUND-01's own term-overlap grounding check
    // is deliberately not run here (below): it operates on top-level
    // string arguments, and a project's real parameters live nested
    // under `params`, which a future project type with a real household-
    // fact-shaped field should ground itself, inside its own `text` step
    // prompts - a gap named, not silently inherited from the generic path
    // by accident.
    // CHAT-ASSIST-01: a virtual tool, so its gates are here (no manifest): offered to this turn, decide(), taint, and a card for
    // anything that stops something or changes a rule (lib/assistant/tool.ts).
    if (call.tool === ASSISTANT_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "side_effecting", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      const band = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
      const gate = decide({ who: { personId: state.actor.id, role: state.actor.role as Role, band, anonymous: speakerIsAnonymous(state) }, what: { capabilities: ["artifact:write"], consequential: false, minRole: "adult" }, context: { crisis: state.crisis, temporary: state.temporary } });
      const verdict = gate.kind === "deny" || !state.assistantAllowed || state.temporary || state.background
        ? { allow: false as const, reason: "not_available" as const }
        : assistantVerdict({ actor: state.actor, args, tainted: runTaint(state.context, state.conversationTaint).untrusted, adult: isAdultBand(band) && !speakerIsAnonymous(state), sources: conversationTexts });
      if (verdict.allow) {
        entries.push({ proposal, decision: { allow: true } });
        continue;
      }
      if (verdict.reason === "confirm_needed") {
        if (input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args)) {
          entries.push({ proposal, decision: { allow: true } });
          continue;
        }
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: verdict.prompt, capabilities: ["artifact:write"], consequential: false } } });
        continue;
      }
      noteRefusal("not_available");
      entries.push({ proposal, decision: { allow: false, reason: "not_available" } });
      continue;
    }

    if (call.tool === START_PROJECT_TOOL_ID) {
      const projectType = projectTypeForArgs(call.args ?? {});
      if (!projectType) {
        noteRefusal("unknown_project_type", call.tool);
        entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "unknown_project_type" } });
        continue;
      }
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: projectType.consequential ? "side_effecting" : "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      const gate = decide({ who: { personId: state.actor.id, role: state.actor.role as Role, band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId), anonymous: speakerIsAnonymous(state) }, what: { capabilities: ["artifact:write"], consequential: projectType.consequential, minRole: projectType.minRole }, context: { crisis: state.crisis, temporary: state.temporary } });
    if (gate.kind === "deny") {
        const reason = gateRefusalReason(gate.reason);
        noteRefusal(reason);
        entries.push({ proposal, decision: { allow: false, reason } });
        continue;
      }
      // Live 2026-10-06: a runaway generation sent { title, author } for a
      // type whose schema requires `topic`, and the household was asked
      // "Want me to create it?" for a call that a yes could only fail. A
      // call whose params fail the type's own schema is never parked as a
      // confirm: it is let through to run, where runStartProjectTool()'s
      // identical check fails it as invalid_params before anything starts,
      // so the T5 retry round still gives the model one chance to fix it.
      const paramsValid = validateProjectParams(projectType, projectParamsOf(args as StartProjectArgs)) === null;
      // No temporary_mode refusal here (unlike an ordinary
      // memory:write-permissioned package below): the design record's
      // own ruling is that a project started from an incognito or
      // temporary thread is ALLOWED ("its artifact is the point and is
      // durably wanted"), never blocked the way saving a fact is.
      const isPreConfirmed = input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args);
      if (gate.kind === "ask_parent") {
        noteRefusal("parent_required");
        entries.push({ proposal, decision: { allow: false, reason: "parent_required" } });
        continue;
      }
    const writtenDecision = plainRuleDecision(plainRules, call.tool, { mustAsk: gate.kind === "ask_self", role: String(state.actor.role) });
      if (writtenDecision === "block") { noteRefusal("not_available"); entries.push({ proposal, decision: { allow: false, reason: "not_available" } }); continue; }
      if (!isPreConfirmed && gate.kind === "ask_self" && paramsValid) {
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        // Jesse found live (2026-09-27): "Start Bedtime storybook?" reads
        // as a bare yes/no with no reason given - `consequential` is
        // exactly "spends real compute for minutes" (this file's own
        // ProjectType doc comment), so the ask should say that plainly,
        // the actual reason a project asks at all (an instant project
        // type would never reach this branch). No precise number here on
        // purpose: the params passed the schema check above, but the plan
        // is only built when the project starts, and tool.ts's own real,
        // ceiling-backed `durationLabel()` names the honest number then.
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: `${sentenceInitial(projectType.title)} can take a few minutes to put together. Want me to create it?`, capabilities: ["artifact:write"], consequential: projectType.consequential } } });
        continue;
      }
      if (!isPreConfirmed && writtenDecision === "ask" && paramsValid) {
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: `${sentenceInitial(projectType.title)} can take a few minutes to put together. Want me to create it?`, capabilities: ["artifact:write"], consequential: projectType.consequential } } });
        continue;
      }
      entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // IMGGEN-HOME-01 / IMGGEN-SAFE-01: the picture tool's gates run first and are not a grounding or a consent question.
    // A person who may not make a picture here, or a prompt over the minor line, is refused with a fixed
    // reply before any job exists; the Stack is never asked.
    if (call.tool === GENERATE_IMAGE_TOOL_ID) {
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const pictureProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: callArgs, callId: call.id ?? call.tool } };
      const refusal = !state.picturesAllowed ? { kind: "denied" as const } : refusalFor(audienceOf(state, false), callArgs);
      // CONTENT-POLICY-03: a child's request held only for being scary or a pretend fight goes on to the tool, which rewrites it once or gives the fixed line.
      if (refusal && !("rewritable" in refusal && refusal.rewritable)) {
        const reason = refusal.kind === "denied" ? "picture_not_here" as const : "picture_refused_minor" as const;
        noteRefusal(reason);
        entries.push({ proposal: pictureProposal, decision: { allow: false, reason } });
        continue;
      }
    }

    if (call.tool === "edit_picture") {
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>, callId: call.id ?? call.tool } };
      if (!state.editPictureAllowed) {
        noteRefusal("picture_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "picture_not_here" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // A registered tool (lib/toolRegistry.ts) declares who may call it and what running it needs.
    const registered = registeredTool(call.tool);
    if (registered) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: registered.access === "read" ? "read_only" : "side_effecting", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      const reason = registeredRefusal(registered, state, args);
      if (reason) {
        noteRefusal(reason);
        entries.push({ proposal, decision: { allow: false, reason } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // NEWS-DISCUSS-TOOL-2026-10-27: `read_item` reads only a reference the person typed in this very message, and only on a turn
    // that was offered it; a guessed or invented reference is refused here, before any reader runs.
    if (call.tool === READ_ITEM_TOOL_ID) {
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const itemProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: callArgs, callId: call.id ?? call.tool } };
      // The model may quote the reference with punctuation around it or pass only the id; both name what the person typed.
      const given = typeof callArgs.ref === "string" ? callArgs.ref.trim() : "";
      const typed = itemRefsIn(state.utterance);
      const asked = given ? (typed.find((item) => item.ref === (itemRefsIn(given)[0]?.ref ?? given)) ?? typed.find((item) => item.id === trimItemQuoting(given))) : undefined;
      if (asked) callArgs.ref = asked.ref;
      if (!state.itemReferenceAllowed || !asked) {
        noteRefusal("item_not_here");
        entries.push({ proposal: itemProposal, decision: { allow: false, reason: "item_not_here" } });
        continue;
      }
      entries.push({ proposal: itemProposal, decision: { allow: true } });
      continue;
    }

    // WRITING-FORMATS-03: `writing_format` is refused when the turn was not offered it or when the person's role is below the named
    // format's min_role (a child's call for format-email); the model then writes without it (machine.ts drops the call, rule 6).
    // A name that is no installed format is let through: the tool returns a plain error string and the turn continues.
    if (call.tool === WRITING_FORMAT_TOOL_ID) {
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const formatProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: callArgs, callId: call.id ?? call.tool } };
      const format = writingFormatForArgs(callArgs);
      // HOME-10: a runtime skill is checked the same way (stored, visible to this person, and for a child only when an adult allowed it).
      const runtime = runtimeFormatCheck(callArgs, state.actor, state.trySkill);
      if (!state.writingFormatAllowed || (format && !mayUse(state.actor, format.manifest.id)) || (runtime.named && !runtime.allowed)) {
        noteRefusal("format_not_here");
        entries.push({ proposal: formatProposal, decision: { allow: false, reason: "format_not_here" } });
        continue;
      }
      entries.push({ proposal: formatProposal, decision: { allow: true } });
      continue;
    }

    if (call.tool === VOICEOVER_TOOL_ID || call.tool === CHANGE_VOICE_TOOL_ID || call.tool === MAKE_SPEECH_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.voiceoverAllowed) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // WRITE-PROMPT-CHAT-01: read-only (it makes nothing); only on a turn that may make a picture or a clip. The tool itself runs `promptCheck` on the idea and the written text.
    if (call.tool === WRITE_PROMPT_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      const taintedRun = runTaint(state.context, state.conversationTaint).untrusted;
      if (!state.writePromptAllowed || taintedRun) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    if (call.tool === MAKE_INSPIRED_VOICE_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.inspiredVoiceAllowed) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // PERCEPT-54: read-only facts about the companion itself from Home's own pages and settings; nothing to confirm, and nothing a search result could steer.
    // HOME-07: reading the step and asking to advance change nothing until the answer is stored, so no confirmation or brake; the tool refuses when no session is running.
    // Reading the step ("current") is allowed on any turn; the actions that move it (advance, back, restart) never run on a tainted turn, so a search result or a page cannot move a person's step.
    if (call.tool === GUIDED_STEP_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (args.action !== "current" && runTaint(state.context, state.conversationTaint).untrusted) {
        noteRefusal("guided_step_locked");
        entries.push({ proposal, decision: { allow: false, reason: "guided_step_locked" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // AGENT-SVC-01: read-only, so no confirmation or brake; a tainted run (search results or a page in view) never reaches a service.
    if (call.tool === UPTIME_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      const tainted = runTaint(state.context, state.conversationTaint).untrusted;
      if (!state.uptimeAllowed || tainted) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    if (call.tool === PAPERLESS_TOOL_ID || call.tool === MEALIE_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      const tainted = runTaint(state.context, state.conversationTaint).untrusted;
      const allowed = call.tool === PAPERLESS_TOOL_ID ? state.paperlessAllowed : state.mealieAllowed;
      if (!allowed || tainted) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else if (call.tool === MEALIE_TOOL_ID && args.action === "add_to_list") {
        // MEAL-TO-LIST: a write. The card names the exact lines, and the parked call carries them, so the yes writes what was shown.
        const write: ActionProposal = { kind: "side_effecting", request: proposal.request };
        const yes = String(call.id ?? "").startsWith("resumed:") && input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args);
        if (yes) entries.push({ proposal: write, decision: { allow: true } });
        else {
          const plan = await planMealieShopping(typeof args.query === "string" ? args.query : undefined);
          if (!plan.ok) {
            noteRefusal("ungrounded_args", "query", plan.line);
            entries.push({ proposal: write, decision: { allow: false, reason: "ungrounded_args", say: plan.line } });
          } else {
            rewriteArgs(args, { action: "add_to_list", ...(typeof args.query === "string" ? { query: args.query } : {}), items: plan.items });
            if (denyMemoHit(write, call)) continue;
            parkDenyMemo(call, args);
            noteRefusal("confirm_needed");
            const rest = plan.more ? `\n(${plan.more} more do not fit and are left off.)` : "";
            entries.push({ proposal: write, decision: { allow: false, reason: "confirm_needed", ask: { prompt: `Add these to the shopping list?\n${plan.items.join("\n")}${rest}`, capabilities: ["lists:write"], consequential: false } } });
          }
        }
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // MAIL-READ-01: a read is read-only, so no confirmation or brake. Unlike uptime, a tainted run is not refused here: a mail
    // read after a mail read is fine, and the mail tool itself keeps the mail text untrusted.
    // MAIL-SEND-01b: a draft or send goes through planMailWrite before anything opens a session, so the card parks on exactly
    // the arguments the tool then runs with; a refused send is never put to the person.
    if (call.tool === MAIL_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const action = args.action;
      if (action !== "draft" && action !== "send" && action !== "archive" && action !== "needs_action") {
        const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
        if (!state.mailAllowed) {
          noteRefusal("format_not_here");
          entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
        } else entries.push({ proposal, decision: { allow: true } });
        continue;
      }
      const proposal: ActionProposal = { kind: "side_effecting", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.mailAllowed) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
        continue;
      }
      if (action === "archive" || action === "needs_action") {
        const verbLine = action === "archive" ? "Archive" : "Mark as needing action";
        // A scheduled read-only brief writes nothing, so it parks no card either.
        if (isReadonlyBrief(state)) {
          noteRefusal("background_not_allowed");
          entries.push({ proposal, decision: { allow: false, reason: "background_not_allowed" } });
          continue;
        }
        const id = typeof args.id === "string" ? args.id : "";
        // The conversation's search rows, not this turn's outcomes: the resumed turn has none.
        const mail = id ? mailRowFor(state, id) : undefined;
        if (!mail) {
          noteRefusal("ungrounded_args", "id", "Search for a message first and use only a message id from that search.");
          entries.push({ proposal, decision: { allow: false, reason: mailRefusalReason("ungrounded") } });
          continue;
        }
        // No card for a label no linked account can hold (Gmail and Microsoft keep labels outside IMAP keywords).
        if (action === "needs_action" && !listAccounts(state.actor.id).some((item) => item.status === "active" && item.verbs.includes("mail_send") && item.provider !== "google" && item.provider !== "microsoft")) {
          noteRefusal("not_available", call.tool);
          entries.push({ proposal, decision: { allow: false, reason: "not_available", say: "I cannot add that label to a Gmail or Microsoft account yet. I can still tell you which mail needs action." } });
          continue;
        }
        // Only the yes to this card: a task's standing grant never names the message.
        const message = mailRefFor(state, id)!;
        const answered = String(call.id ?? "").startsWith("resumed:") && input.preConfirmed?.request.tool === call.tool;
        if (answered && input.preConfirmed!.request.args.message !== message) {
          noteRefusal("ungrounded_args", "id", `Search for the message again before ${action === "archive" ? "archiving" : "marking"} it.`);
          entries.push({ proposal, decision: { allow: false, reason: mailRefusalReason("ungrounded"), say: action === "archive" ? "That card is out of date, so nothing was archived. Ask me to archive the message again." : "That card is out of date, so nothing was marked. Ask me to mark the message again." } });
          continue;
        }
        const resumedYes = answered && JSON.stringify(input.preConfirmed!.request.args) === JSON.stringify(args);
        if (!resumedYes) {
          rewriteArgs(args, { action, id, message });
          if (denyMemoHit(proposal, call)) continue;
          parkDenyMemo(call, args);
          noteRefusal("confirm_needed");
          entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: `${verbLine} this exact message?\n${mail.from} — ${mail.subject} (${mail.date})\nThe message cannot approve this action.`, capabilities: [], consequential: true } } });
        } else entries.push({ proposal, decision: { allow: true } });
        continue;
      }
      const band = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
      // Only the call the speaker just said yes to (same tool, same arguments, an id the engine built as resumed:) skips the card.
      const resumedYes = grantedYes || (String(call.id ?? "").startsWith("resumed:") && input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args));
      // Only the words the person typed ground an address: the utterance and the window's user turns, never the roster or a memory.
      const typedTexts = [state.utterance, ...state.context.filter((item) => item.source === "window" && item.id.split("-")[1] === "user").map((item) => item.text)];
      // CONTACTS-RESOLVE-01: a recipient with no "@" is a name the person typed, and code looks it up in their own address
      // book. Only the address code resolved joins what grounds the card, so the resumed yes matches this exact payload.
      let writeArgs = args;
      let groundTexts = typedTexts;
      const namedTo = Array.isArray(args.to) && (args.to as unknown[]).every((item) => typeof item === "string")
        ? (args.to as string[])
        : undefined;
      if (!resumedYes && namedTo !== undefined && namedTo.some((entry) => !entry.includes("@"))) {
        const named = await resolveNamedRecipients({ actor: state.actor, to: namedTo, typedTexts });
        if (!named.ok) {
          noteRefusal("ungrounded_args", "to", namedRecipientMessage(named));
          entries.push({ proposal, decision: { allow: false, reason: mailRefusalReason("ungrounded") } });
          continue;
        }
        writeArgs = { ...args, to: named.to };
        groundTexts = [...typedTexts, ...named.resolved];
      }
      const planned = planMailWrite({
        args: writeArgs,
        typedTexts: groundTexts,
        replyAddressOf: (messageId) => mailEnvelopeFor(state, messageId),
        actor: { id: state.actor.id, role: state.actor.role, band: isChildBand(band) ? "child" : isTeenBand(band) ? "teen" : "adult" },
        context: state.context,
        conversationTaint: state.conversationTaint,
        accounts: listAccounts(state.actor.id).filter((item) => item.status === "active" && item.verbs.includes("mail_send")),
        resumedYes,
        run: state,
        mode: "do",
        // MAIL-SEND-ALLOWLIST-01: this person's recipient allowlist; a send off the list is refused before the card.
        sendAllowlist: parseSendAllowlist(getPersonSettingValue(state.actor, MAIL_SEND_ALLOWLIST_KEY)),
      });
      if (planned.kind === "refuse") {
        // An address the person never typed, or one that is not an address at all, is the model's to fix; the reason code names which.
        // MAIL-SEND-ALLOWLIST-01: an off-list address is blocked by the person's send list; trying another address will not help.
        if (planned.reason === "not_allowed") {
          noteRefusal("ungrounded_args", "to", "That address is not on this person's send list. Tell the person it is blocked by their send list and do not try another address.");
          entries.push({ proposal, decision: { allow: false, reason: mailRefusalReason(planned.reason) } });
          continue;
        }
        noteRefusal(planned.reason === "ungrounded" || planned.reason === "no_recipient" || planned.reason === "bad_address" || planned.reason === "too_many" || planned.reason === "unknown_reply" ? "ungrounded_args" : "format_not_here", "to");
        entries.push({ proposal, decision: { allow: false, reason: mailRefusalReason(planned.reason) } });
      } else if (planned.kind === "never") {
        noteRefusal("parent_required");
        entries.push({ proposal, decision: { allow: false, reason: "parent_required" } });
      } else if (planned.kind === "ask") {
        // The parked call carries exactly the card's arguments, so the resumed "yes" matches it and runs what was shown.
        rewriteArgs(args, planned.args);
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: planned.prompt, capabilities: [], consequential: true } } });
      } else {
        rewriteArgs(args, planned.args);
        entries.push({ proposal, decision: { allow: true } });
      }
      continue;
    }

    if (call.tool === MAIL_LISTS_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const action = args.action;
      const proposal: ActionProposal = { kind: action === "unsubscribe" ? "side_effecting" : "read_only", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.mailListsAllowed) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else if (isReadonlyBrief(state) && (action === "unsubscribe" || action === "rule_add" || action === "rule_remove" || action === "rule_undo")) {
        noteRefusal("background_not_allowed");
        entries.push({ proposal, decision: { allow: false, reason: "background_not_allowed" } });
      } else if (action === "unsubscribe" || action === "rule_add") {
        const resumedYes = grantedYes || (String(call.id ?? "").startsWith("resumed:") && input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args));
        if (resumedYes && mailListsApprovalMatches(state.actor, args, String(call.id ?? ""), state.conversationId ?? "")) entries.push({ proposal, decision: { allow: true } });
        else {
          if (denyMemoHit(proposal, call)) continue;
          const preview = mailListsApprovalPrompt(state.actor, args, String(call.id ?? ""), true, state.conversationId ?? "");
          if (preview.valid) {
            parkDenyMemo(call, args);
            entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: preview.prompt, capabilities: [], consequential: true } } });
          } else {
            // The model reads why (stale or missing ids) and can list the senders again.
            noteRefusal("ungrounded_args", "ids", preview.prompt);
            entries.push({ proposal, decision: { allow: false, reason: "ungrounded_args", say: preview.prompt } });
          }
        }
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // HOUSEHOLD-TOOLS-00: a household tool reads or changes by its action; the tool itself parks its asks (print, start, request), so an allowed call is never confirmed twice here.
    if (householdToolFor(call.tool) !== undefined) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: householdActionKind(call.tool, args.action), request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.householdAllowed?.includes(call.tool)) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // CAL-TOOL-01: a list is read-only; add, change and remove are side-effecting. The tool itself parks its asks,
    // so an allowed call is never confirmed twice here.
    if (call.tool === CALENDAR_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: args.action === "list" || args.action === "family_free" ? "read_only" : "side_effecting", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.calendarAllowed) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // BROWSER-TOOL-01b: a browser act is side-effecting. After a page put untrusted private data in front of the model,
    // an open with a url or a typed text asks first; the call the person just said yes to (resumed:, same tool and args) runs.
    // A browser act is never approved on a chat card: the Stack holds a captcha or sign-in step for the viewer itself.
    if (call.tool === BROWSER_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "side_effecting", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.browserAllowed) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
        continue;
      }
      // SAFE-06: an address the model built from a household name or street never leaves.
      if (argsCarryPrivateDetails(args, householdPrivateDetails(), [state.utterance])) {
        noteRefusal("private_search_detail", "url");
        entries.push({ proposal, decision: { allow: false, reason: "private_search_detail" } });
        continue;
      }
      const browserTaint = runTaint(state.context, state.conversationTaint);
      if (browserSensitiveRefused(args, browserTaint)) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
        continue;
      }
      const prompt = browserOutboundPrompt(args, browserTaint);
      const resumedYes = String(call.id ?? "").startsWith("resumed:") && input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args);
      if (prompt && !resumedYes && !outboundCleared) {
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt, capabilities: [], consequential: true } } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // PC-CHATCODE-01: places, status, read and stop only look or reduce; start (and send once the chat holds outside text) parks a card only a tap answers.
    if (call.tool === CODE_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const action = args.action;
      const reads = action === "places" || action === "status" || action === "read";
      const proposal: ActionProposal = { kind: reads ? "read_only" : "side_effecting", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.codeAllowed || !validCodeArgs(args)) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
        continue;
      }
      const needsTap = action === "start" || (action === "send" && runTaint(state.context, state.conversationTaint).untrusted);
      const resumedYes = String(call.id ?? "").startsWith("resumed:") && input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args);
      const prompt = needsTap && !resumedYes ? codeAskPrompt(state.actor, args) : null;
      // A call with nothing to show (no task, no such place or session) runs on to the tool, which says why and changes nothing without the tap.
      if (prompt) {
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt, capabilities: [], consequential: false, tapOnly: true } } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    if (call.tool === HOUSE_TOOL_ID) {
      const args = (call.args ?? {}) as Record<string, unknown>;
      const proposal: ActionProposal = { kind: "side_effecting", request: { tool: call.tool, args, callId: call.id ?? call.tool } };
      if (!state.houseAllowed || !state.houseContext) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
        continue;
      }
      const band = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
      const tainted = runTaint(state.context, state.conversationTaint).untrusted;
      const registry = houseAnyConnected() ? await loadHouseRegistries() : { ok: false as const, kind: "unreachable" as const };
      if (!registry.ok) {
        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
        continue;
      }
      const permissions = effectivePermissions(state.actor.id);
      const rawMode = getHouseholdSettingValue("tools.house.mode");
      const mode: BrakeMode = rawMode === "do" || rawMode === "never" ? rawMode : "ask";
      // Only the call the speaker just said yes to (same tool, same arguments, an id the engine built as resumed:) runs without asking again.
      const resumedYes = String(call.id ?? "").startsWith("resumed:") && input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args);
      const planned = planHouseCall({ actor: state.actor, band, args, tainted, approved: resumedYes || grantedYes, registry, permissions, mode });
      const action = safeHouseAction(args.action);
      const hardRefusal = planned.kind === "refuse" && (planned.reason === "unknown_speaker" || planned.reason === "mode_never");
      // SOCIAL-ROBUST-04: an unrecognized voice never completes a home change from a spoken yes; the owner's own screen gets one limited ask
      // (one per robot per action per 10 minutes, so repeating the request changes nothing).
      if (state.surface === "robot" && !state.temporary && speakerIsAnonymous(state) && (planned.kind === "ask" || (planned.kind === "refuse" && planned.reason === "unknown_speaker"))) {
        await parkAskForRobotTurn({ actor: { id: state.actor.id, displayName: state.actor.displayName }, deviceId: state.deviceId, basis: state.speakerEvidence?.basis, action });
      }
      if (planned.kind === "refuse" && !hardRefusal) {
        // A name that matched nothing, matched several, or asked for too much is the model's to correct: the tool node re-plans and
        // answers in plain words (no names it may not see), so the call is allowed through to say so.
        entries.push({ proposal, decision: { allow: true } });
      } else if (planned.kind === "refuse") {
        recordToolAudit({ personId: state.actor.id, tool: "house", action, decision: "never", band, count: planned.count, temporary: state.temporary });

        noteRefusal("format_not_here");
        entries.push({ proposal, decision: { allow: false, reason: "format_not_here" } });
      } else if (planned.kind === "ask") {
        const minor = isChildBand(band) || isTeenBand(band);
        recordToolAudit({ personId: state.actor.id, tool: "house", action, decision: minor ? "never" : "ask", band, count: planned.count, temporary: state.temporary });
        if (minor) {
          noteRefusal("parent_required");
          entries.push({ proposal, decision: { allow: false, reason: "parent_required" } });
          continue;
        }
        // The card names what will change (up to three, then a count) so a vague request can never act on something unseen.
        const verb = action.replaceAll("_", " ");
        const named = planned.labels.slice(0, 3).join(", ");
        const more = planned.labels.length > 3 ? ` and ${planned.labels.length - 3} more` : "";
        const prompt = planned.prompt ?? `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${named}${more}?`;
        // SCHED-02: the parked call is rewritten to exactly the devices the card names (one explicit target each), so a device that joins an
        // area between the ask and the yes is never included; the resumed call carries these arguments and must match them to run.
        if (planned.pinned) { for (const key of Object.keys(args)) delete args[key]; Object.assign(args, planned.pinned); }
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt, capabilities: [], consequential: true } } });
      } else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // MUSIC-LIKE-01: `make_band` reads only a music reference the person sent in this message, on a turn offered it.
    if (call.tool === MAKE_BAND_TOOL_ID) {
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const bandProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: callArgs, callId: call.id ?? call.tool } };
      const typed = itemRefsIn(state.utterance).filter((item) => item.app === "audio" && item.kind === "track");
      const given = typeof callArgs.ref === "string" ? callArgs.ref.trim() : "";
      const asked = given ? (typed.find((item) => item.ref === (itemRefsIn(given)[0]?.ref ?? given)) ?? typed.find((item) => item.id === trimItemQuoting(given))) : typed[0];
      if (asked) callArgs.ref = asked.ref;
      const reason = !state.musicBandAllowed ? "music_not_here" as const : !asked ? "item_not_here" as const : musicRefusalFor(musicAudienceOf(state, false), {}) ? "music_not_here" as const : null;
      if (reason) {
        noteRefusal(reason);
        entries.push({ proposal: bandProposal, decision: { allow: false, reason } });
        continue;
      }
      entries.push({ proposal: bandProposal, decision: { allow: true } });
      continue;
    }

    // MUSIC-STUDIO-EDIT: the five Music Studio tools. An edit tool follows the one object the turn follows (a message reference or the card in
    // the thread), never an id the model wrote; a creation tool needs the turn to be offered it and music to be allowed here.
    if (isStudioTool(call.tool)) {
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const studioProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: callArgs, callId: call.id ?? call.tool } };
      const editKind = EDIT_TOOL_OBJECT[call.tool];
      const offered = editKind ? state.musicObject?.kind === editKind && Boolean(state.musicObject.id) : Boolean(state.musicAllowed) && (call.tool === "make_song_style" ? ["none", "track"].includes(state.musicObject?.kind ?? "") : state.musicObject?.kind !== "album");
      const reason = !state.musicAllowed || !offered ? "music_not_here" as const : musicRefusalFor(musicAudienceOf(state, false), {}) ? "music_not_here" as const : null;
      if (reason) {
        noteRefusal(reason);
        entries.push({ proposal: studioProposal, decision: { allow: false, reason } });
        continue;
      }
      if (editKind) callArgs.id = state.musicObject!.id;
      entries.push({ proposal: studioProposal, decision: { allow: true } });
      continue;
    }

    // MUSIC-GEN-03: the music offer and the minor line bind forged calls too.
    if (call.tool === GENERATE_MUSIC_TOOL_ID || call.tool === EDIT_MUSIC_TOOL_ID || call.tool === MAKE_SOUND_TOOL_ID) {
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const musicProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: callArgs, callId: call.id ?? call.tool } };
      // CONTENT-POLICY-04: a teen or child (the stricter lane of the turn's band and the person's own) is offered only the song tool and, with a song of
      // their own in the chat, the edit tool, each by its own flag; a forged call to any other music tool is refused whatever flags are set.
      const musicAudience = musicAudienceOf(state, false);
      const minorLane = laneOf(musicAudience) !== "adult";
      const offered = minorLane
        ? (call.tool === GENERATE_MUSIC_TOOL_ID ? state.musicSongAllowed : call.tool === EDIT_MUSIC_TOOL_ID ? state.musicMinorEditAllowed : false)
        : call.tool === EDIT_MUSIC_TOOL_ID ? state.musicEditAllowed : state.musicAllowed;
      const refusal = !offered ? { kind: "denied" as const } : musicRefusalFor(musicAudience, callArgs, { newSong: call.tool === GENERATE_MUSIC_TOOL_ID, ownEdit: call.tool === EDIT_MUSIC_TOOL_ID });
      if (refusal) {
        const reason = refusal.kind === "denied" ? "music_not_here" as const : "music_refused_minor" as const;
        noteRefusal(reason);
        entries.push({ proposal: musicProposal, decision: { allow: false, reason } });
        continue;
      }
    }

    if (call.tool === GENERATE_VIDEO_TOOL_ID || call.tool === EDIT_VIDEO_TOOL_ID) {
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const videoProposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: callArgs, callId: call.id ?? call.tool } };
      const offered = call.tool === EDIT_VIDEO_TOOL_ID ? state.videoEditAllowed : state.videosAllowed;
      const refusal = !offered ? { kind: "denied" as const } : videoRefusalFor(videoAudienceOf(state, false), callArgs);
      // CONTENT-POLICY-03: as for pictures, a rewritable child clip request goes on to the tool.
      if (refusal && !("rewritable" in refusal && refusal.rewritable && call.tool === GENERATE_VIDEO_TOOL_ID)) {
        const reason = refusal.kind === "denied" ? "video_not_here" as const : "video_refused_minor" as const;
        noteRefusal(reason);
        entries.push({ proposal: videoProposal, decision: { allow: false, reason } });
        continue;
      }
    }
    if (call.tool === MAKE_FILM_TOOL_ID) {
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>, callId: call.id ?? call.tool } };
      if (!state.filmAllowed) { noteRefusal("video_not_here"); entries.push({ proposal, decision: { allow: false, reason: "video_not_here" } }); }
      else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    // REFVIDEO-01: the same floor as make_film plus pictures attached (or an earlier reference video in this chat), decided at offer time.
    if (call.tool === MAKE_REFERENCE_VIDEO_TOOL_ID) {
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>, callId: call.id ?? call.tool } };
      if (!state.referenceVideoAllowed) { noteRefusal("video_not_here"); entries.push({ proposal, decision: { allow: false, reason: "video_not_here" } }); }
      else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    if (call.tool === FRAME_TO_PICTURE_TOOL_ID) {
      const proposal: ActionProposal = { kind: "read_only", request: { tool: call.tool, args: (call.args ?? {}) as Record<string, unknown>, callId: call.id ?? call.tool } };
      if (!state.videoFrameToPictureAllowed) { noteRefusal("video_not_here"); entries.push({ proposal, decision: { allow: false, reason: "video_not_here" } }); }
      else entries.push({ proposal, decision: { allow: true } });
      continue;
    }

    const loaded = loadManifestOnly(call.tool);
    if (!loaded.ok) {
      // MANIFEST-REFUSAL-01 (fixes #166): a manifest that EXISTS but
      // failed Zod validation (loadManifestOnly's own `code:
      // "manifest_invalid"` on its 400) is a real, diagnosable defect,
      // split from every other loader failure - no such package (404),
      // an unreadable/malformed manifest.json (also 404), or a
      // syntactically invalid id (a DIFFERENT 400, checked before this
      // node ever touches the filesystem) - which all stay
      // `unknown_tool` exactly as before: the ordinary case of a model
      // inventing a tool name, or an infrastructure edge case that
      // isn't "a package's own content is broken." Matched on `code`,
      // never bare `status`, since a syntactically invalid id is ALSO a
      // 400 and must not become `manifest_invalid`. `loaded.error` is
      // the loader's own Zod message - bounded the same way
      // nodes/model.ts's own boundedGenerationError() bounds the
      // engine's diagnostic text before it lands on a NodeOutcome (that
      // function isn't exported and this node doesn't own model.ts, so
      // the same 2000-char cap is applied here directly rather than
      // imported).
      if (loaded.code === "manifest_invalid") {
        noteRefusal("manifest_invalid", call.tool, boundedPolicyError(loaded.error));
        entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "manifest_invalid" } });
        continue;
      }
      noteRefusal("unknown_tool", call.tool);
      entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "unknown_tool" } });
      continue;
    }
    const manifest = loaded.value;
    // GRANTS-01 (C5, C10): the one feature access check. A package this person may not use is refused as not available here.
    if (!mayUse(state.actor, manifest.id)) {
      noteRefusal("not_available", call.tool);
      entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "not_available" } });
      continue;
    }
    // An alarm action (or a reminder cancel or list) is private to the identified person; a plain timer or reminder is not.
    if (isAlarmActionCall(manifest.id, call.args as Record<string, unknown> | undefined) && speakerIsAnonymous(state)) {
      noteRefusal("anonymous_speaker");
      entries.push({ proposal: placeholderProposal(call.tool, call), decision: { allow: false, reason: "anonymous_speaker" } });
      continue;
    }
    const args = (call.args ?? {}) as Record<string, unknown>;
    // FORM-CHAT-HUB-01: the Home-set flags count only when this call is exactly the turn's own pre-confirmed proposal
    // (same tool, same args); a model's call can never carry them.
    const matchesPre = input.preConfirmed?.request.tool === call.tool && JSON.stringify(input.preConfirmed.request.args) === JSON.stringify(args);
    const resumedForm = matchesPre && call.formResume === true && input.preConfirmed?.formResume === true;
    const redactArgs = matchesPre && call.redactArgs === true && input.preConfirmed?.redactArgs === true;
    const proposal: ActionProposal = {
      kind: manifest.consequential ? "side_effecting" : "read_only",
      request: { tool: call.tool, args, callId: call.id ?? call.tool },
      ...(resumedForm ? { formResume: true } : {}),
      ...(redactArgs || resumedForm ? { redactArgs: true } : {}),
    };

    // FORM-CHAT-HUB-01: a package re-run with a form's values is never pre-confirmed: the same role, band, consent and confirm
    // checks as a model call apply (a consequential package parks its own confirm). Only the grounding check is skipped below,
    // because the person's typed values are not in the conversation text by design.
    // Pre-confirmation belongs to the Home-built call only: a later model round that re-issues the same tool and args is not it.
    const isPreConfirmed = !resumedForm && matchesPre && input.preConfirmed?.formResume !== true && (input.preConfirmed?.redactArgs !== true || call.redactArgs === true);
    if (!isPreConfirmed) {
      const householdSubject = call.tool === "websearch" && roster.length > 0 && speakerNamedAny(JSON.stringify(args), roster);
      const gate = decide({ who: { personId: state.actor.id, role: state.actor.role as Role, band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId), anonymous: speakerIsAnonymous(state) }, what: { capabilities: householdSubject ? ["search.household_subject"] : manifest.permissions ?? [], summary: "Search the web for this request.", consequential: manifest.consequential, minRole: manifest.min_role }, context: { crisis: state.crisis, temporary: state.temporary } });
      if (gate.kind === "deny") {
        // MINOR-SEARCH-01b: a child naming a household member in a web search
        // is never allowed; it gets its own line, not the role-floor one.
        const reason = householdSubject && gate.reason === "never_for_band" ? "household_subject_never" as const : gateRefusalReason(gate.reason);
        noteRefusal(reason);
        entries.push({ proposal, decision: { allow: false, reason } });
        continue;
      }
      if (gate.kind === "ask_parent") {
        noteRefusal("parent_required");
        entries.push({ proposal, decision: { allow: false, reason: "parent_required" } });
        continue;
      }
      if (householdSubject && gate.kind === "ask_self") {
        noteRefusal("consent_needed");
        entries.push({ proposal, decision: { allow: false, reason: "consent_needed", ask: { prompt: `Want me to look that up?`, capabilities: ["search.household_subject"], consequential: false } } });
        continue;
      }
      // Grounded on the arguments the call will actually run with: a stray
      // model-set field the tool node strips (websearch's retired
      // `category`, ANSWER-IMG-02) never blocks the call.
      const grounding = resumedForm ? { ok: true as const } : checkGrounding(modelFacingArgs(call.tool, args), sourceTexts, manifest.args as ArgSchema | undefined, conversationTexts);
      if (!grounding.ok) {
        // GROUND-01: the trace records the branch and the argument name, never the terms.
        noteRefusal("ungrounded_args", grounding.arg);
        entries.push({ proposal, decision: { allow: false, reason: "ungrounded_args" } });
        continue;
      }
      // SAFE-06: check the web search payload before the package can send it.
      // Only full names and a stored street address are sensitive here; the
      // person's own words remain an explicit exception.
      if (call.tool === "websearch") {
        const privateDetails = householdPrivateDetails();
        const query = typeof args.expression === "string" ? args.expression : "";
        if (urlCarriesPrivateDetails(`https://search.invalid/?q=${encodeURIComponent(query)}`, privateDetails, [state.utterance])) {
          noteRefusal("private_search_detail", "expression");
          entries.push({ proposal, decision: { allow: false, reason: "private_search_detail" } });
          continue;
        }
      }
      // ACCT-TAINT-01: a search after an account read always asks - the account text
      // (a mail or a calendar entry) might leave the home in the query or its results.
      // ACCT-TAINT-02: it keys on the combined taint (this context plus what the chat
      // has ever held), never on grounding: a query made of the person's own earlier
      // words still goes out to the web, so it still asks.
      if (call.tool === "websearch" && !outboundCleared && runTaint(state.context, state.conversationTaint).private) {
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: "Search the web for that?", capabilities: manifest.permissions ?? [], consequential: false } } });
        continue;
      }
      if (call.tool === "remind" || call.tool === "timer" || call.tool === "lists") {
        const action = typeof args.action === "string" ? args.action : "";
        const scope = args.scope === "household" || args.list_scope === "household" ? "household" : args.scope === "person" || args.list_scope === "person" ? "person" : undefined;
        const listActions: ReadonlySet<string> = new Set(LIST_ACTIONS);
        const brakeTool: BrakeTool = call.tool === "remind" && listActions.has(action) ? "lists" : call.tool as BrakeTool;
        const rawMode = getHouseholdSettingValue(`tools.${brakeTool}.mode`);
        let mode: BrakeMode = rawMode === "ask" || rawMode === "never" ? rawMode : "do";
        const itemCount = typeof args.itemCount === "number" ? args.itemCount : typeof args.item_count === "number" ? args.item_count : Array.isArray(args.items) ? args.items.length : undefined;
        // Keyed on the package's own name plus the action ("lists.add_items"), the same key brakeFor() uses, so a
        // written rule about buying matches a reminder package carrying a list action.
        const written = plainRuleDecision(plainRules, `${brakeTool}.${action}`, { mustAsk: mode === "ask", role: String(state.actor.role) });
        if (written === "block") {
          noteRefusal("not_available");
          entries.push({ proposal, decision: { allow: false, reason: "not_available" } });
          continue;
        }
        // STEER-09: a stored "always allow" is not honored for a mandatory-confirm action; read at call time, the stored row stays.
        if (written === "ask" || (written === "allow" && mandatoryConfirm(action, brakeTool))) mode = "ask";
        // REMIND-OTHER: a reminder for another member always asks the sender, whatever a stored "always allow" says.
        const other = call.tool === "remind" && isRemindForOther(args) && isAdultBand(turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId)) ? remindTarget(state.actor, args.for) : undefined;
        const sendTo = other?.kind === "other" ? other.person.displayName : undefined;
        if (sendTo) mode = "ask";
        const brake = brakeFor({ tool: brakeTool, action, args, itemCount, plainRules: sendTo ? plainRules.filter((rule) => rule.decision !== "allow") : plainRules, actor: { id: state.actor.id, role: String(state.actor.role), band: turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId) }, listScope: scope, tainted: runTaint(state.context, state.conversationTaint).untrusted, mode });
        const auditBand = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
        recordToolAudit({ personId: state.actor.id, tool: brakeTool, action, decision: brake.decision, band: auditBand, temporary: state.temporary });
        if (brake.reason === "parent_required") {
          noteRefusal("parent_required");
          entries.push({ proposal, decision: { allow: false, reason: "parent_required" } });
          continue;
        }
        if (brake.decision === "never") {
          noteRefusal(brake.reason ?? "min_role");
          entries.push({ proposal, decision: { allow: false, reason: "not_available" } });
          continue;
        }
        // REMIND-NAG-03: making an existing reminder keep coming back asks first, naming the reminder that would change. When the
        // words match none or several, nothing is written: the call runs and answers with that.
        const nagWords = call.tool === "remind" && action === "edit_reminder" && args.until_done === true && !speakerIsAnonymous(state)
          ? resolveReminder(state.actor, String(args.reminder ?? args.expression ?? ""), { lastReminderId: lastReminderIdFor(state.actor.id) }) : undefined;
        const nagTask = nagWords?.ok ? jobLabel(nagWords.job.inputs) : undefined;
        if (brake.decision === "ask" || nagTask) {
          const prompt = nagTask ? `Keep reminding you about "${nagTask}" until it is done?` : sendTo ? `Set a reminder for ${sendTo}?` : action === "delete_list" || action === "clear_list"
            ? `Delete this list and its ${itemCount ?? 0} items?`
            : action === "delete_reminder" || action === "cancel_reminder"
            ? "Delete this reminder?"
            : itemCount !== undefined && itemCount > 5
              ? `Change ${itemCount} items?`
              : `Go ahead and ${manifest.display.toLowerCase()}?`;
          // FORM-CHAT-HUB-01: a form the person already submitted carries its own yes, so the same ask is not raised twice.
          if (resumedForm || grantedYes) {
            entries.push({ proposal, decision: { allow: true } });
            continue;
          }
          if (denyMemoHit(proposal, call)) continue;
          parkDenyMemo(call, args);
          noteRefusal("confirm_needed");
          entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt, capabilities: manifest.permissions ?? [], consequential: manifest.consequential } } });
          continue;
        }
      }
      // The written rule is keyed on the package plus the action it will run ("remind.add_items"), so a rule about
      // buying also covers a reminder package carrying a list action.
      const writtenAction = typeof args.action === "string" && args.action.length > 0 ? `${call.tool}.${args.action}` : call.tool;
      const writtenDecision = plainRuleDecision(plainRules, writtenAction, { mustAsk: gate.kind === "ask_self", role: String(state.actor.role) });
      if (writtenDecision === "block") {
        noteRefusal("not_available");
        entries.push({ proposal, decision: { allow: false, reason: "not_available" } });
        continue;
      }
      const storedAllowOverridden = writtenDecision === "allow" && mandatoryConfirm(typeof args.action === "string" ? args.action : "", call.tool);
      if (!isPreConfirmed && !grantedYes && (gate.kind === "ask_self" || writtenDecision === "ask" || storedAllowOverridden)) {
        if (denyMemoHit(proposal, call)) continue;
        parkDenyMemo(call, args);
        noteRefusal("confirm_needed");
        entries.push({ proposal, decision: { allow: false, reason: "confirm_needed", ask: { prompt: `Go ahead and ${manifest.display.toLowerCase()}?`, capabilities: manifest.permissions ?? [], consequential: manifest.consequential } } });
        continue;
      }
    }

    entries.push({ proposal, decision: { allow: true } });
  }

  // HUM-97 (I1, "never stored"): on a turn given heard words, no search runs and nothing asks, because a saved ask would hold them.
  if (tookMediaTurn(state.turnId)) {
    for (const [i, entry] of entries.entries()) {
      if (entry.proposal.request.tool === "websearch" || (!entry.decision.allow && entry.decision.ask)) {
        noteRefusal("media_words");
        entries[i] = { proposal: entry.proposal, decision: { allow: false, reason: "media_words" } };
      }
    }
  }
  const retried = input.calls.some((c) => c.id === OWN_WORDS_CALL_ID);
  const outcome = firstRefusal ? { ok: false as const, code: firstRefusal.code, arg: firstRefusal.arg, message: firstRefusal.message } : { ok: true as const, ...(retried ? { retried_with_user_words: true } : {}) };
  return { outcome, output: { entries } };
};
