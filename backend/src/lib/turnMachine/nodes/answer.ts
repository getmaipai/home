import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { outcomesForConversation, recentPersonOutcomes } from "@/lib/conversationHistory";
import { judgeStatusAtInsert } from "@/lib/turnShared";
import { heardMemoryRefusal } from "@/lib/heardMemoryGate";
import { markUnsourcedNames } from "../fabrication";
import { summaryFromOutcomes } from "@/lib/agentRun/summary";
import { isWrittenAdultTurn } from "@/lib/surfaceClass";
import { checkClaims, dropUnknownCitations, dropUnsupportedCredits, evidenceBySource, researchEvidence, type ClaimJudge } from "../research";
import { checkEffects, checkWriteClaims, EFFECTS } from "../effectClaim";
import { confirmWrites, markRepeatedReceipt } from "../writeConfirm";
import { checkSendClaim } from "../sendClaim";
import { listActivePeople } from "@/lib/access";
import { notificationLanguage } from "@/lib/i18nServer";
import { resolveLocale } from "@/lib/locale";
import { guardMemoryClaims, memoryClaimBacking } from "../memoryClaim";
import { partsFor, type AnalysisClaim } from "../researchPipeline";
import { completeBackground } from "@/lib/llm";
import { MUSIC_NOT_HERE_LINE, MUSIC_REFUSAL_LINE } from "@/lib/music/policy";
// U2c, the `answer` node (turn-machine-state-record-2026-09-22.md's
// state table): "the model's final text or the package reply, the
// outcomes' sources, the surface's projection (reply.speech), the
// plan's budget." Three producers feed it (the commands node's package
// reply, the model node's own text, and a second model call's text once tool
// outcomes exist - all folded to the same shape here so `output_gate`
// never has to know which one ran).
import type { Node, ToolExecutionOutcome, PolicyDecision } from "../contract";
import type { Source } from "@maipai/spec/gen/ts/source.js";
import { engineComputerAwayFromHome, failureLine, type FailureKind } from "@/lib/generationFailure";
import { COMPOSE_FAILURE_LINE, pictureForOutcomes, videoForOutcomes, musicForOutcomes, musicStartIsSound } from "@/lib/composer";
import { PICTURE_NOT_HERE_LINE, PROMPT_REFUSAL_LINE } from "@/lib/pictures/policy";
import { VIDEO_NOT_HERE_LINE, VIDEO_REFUSAL_LINE } from "@/lib/videos/policy";
import { startAnswerImages } from "@/lib/answerImages/turn";
import { cleanReplyLinks } from "../replyLinks";
import { TIMEOUTS } from "@/lib/timeouts";

/** The reasons `policy` can refuse a proposal WITHOUT parking an ask
 * (consent_needed/confirm_needed always carry one, so machine.ts's
 * `policyHasParkedAsk` guard catches those first - only these ever
 * reach `policyAllRefused` and this node). GROUND-01 split the old
 * single `ungrounded_args` into three ("1. Split the reason", state
 * record): `unknown_tool` (the manifest failed to load) carries its own name, so
 * the trace can tell it apart even though `policyRefusalLine()` below
 * still prints them all as the one honesty line. */
export type PolicyRefusedReason = Exclude<Extract<PolicyDecision, { allow: false }>["reason"], "consent_needed" | "confirm_needed">;

export type AnswerInput =
  | { kind: "immediate"; text: string; speech?: string; language?: string; outcome: ToolExecutionOutcome }
  | { kind: "model_text"; text: string }
  | { kind: "from_outcomes"; text: string; outcomes: readonly ToolExecutionOutcome[] }
  // A code review (2026-09-22) caught `policy`'s own "every proposal
  // refused, nothing parked" exit (machine.ts's policyAllRefused) with
  // no producer here at all - it fell through to the empty-text
  // fallback below, an empty reply where the state table promises "the
  // refusal line for min_role."
  | { kind: "policy_refused"; reason: PolicyRefusedReason }
  // DEADLINE-01: the model node's own generation never finished (a
  // deadline, a dead engine) on a turn where the builder row wasn't a
  // fit either (tool_choice not "required") - a real, honest line,
  // never the empty string this case used to deliver silently.
  | { kind: "model_failed"; failure?: FailureKind };

export interface AnswerOutput {
  text: string;
  speech?: string;
  language?: string;
  sources: Source[];
  /** COMMAND-FAIL-01 (dev.md "The knowledge hijack" (b)): set when
   * `text` was drawn directly from a failed outcome's own `error`/
   * `userMessage` field (the household's own custom command failing,
   * "immediate"; a tool round's own last call failing with nothing
   * else to say, "from_outcomes") - `output_gate`'s own provenance
   * check refuses to deliver it verbatim, the same place and shape as
   * the envelope catch (ENGINE-CONTRACT-03). A pattern outcome's own
   * failure never reaches this node this way any more (it returns
   * `matched: false` instead, commands.ts) - this tag is the
   * structural backstop for every OTHER producer of "immediate"/
   * "from_outcomes" text, present and future, not a single
   * enumerated list of today's callers. */
  provenance?: "outcome_error";
}

/** Three distinct lines plus one shared fallback, not a rule reading a
 * household member's words (RULES-AND-LEARNED-COMPONENTS.md's own
 * target), but the same kind of fixed internal-reason-code-to-text
 * mapping safety.ts's own refusal line and turnNext.ts's blocked line
 * already use. Individual branches, never a literal array, the same
 * reason messages.ts's windowRoleFromId() checks its four roles one at
 * a time (the rule-budget lint's word-list check is syntactic, not
 * semantic - a 3+-string array trips it whatever it holds). GROUND-01:
 * "the refusal line stays one sentence; the trace is what changes" -
 * `ungrounded_args` and `unknown_tool` both
 * fall to the same honesty line on purpose; the branch and the argument
 * name live in `stats.nodes[]`'s `policy` entry instead.
 *
 * MANIFEST-REFUSAL-01 (fixes getmaipai/home#166): `manifest_invalid`
 * (a real package whose manifest failed Zod validation - policy.ts's
 * own split from `unknown_tool`) is NOT the honesty line: the
 * conversation isn't missing anything, something on the hub itself is
 * broken, and saying "I won't guess" told the household the wrong
 * thing entirely during the live incident this fixes. `unknown_tool`
 * (no such package, the ordinary case of a model inventing a tool
 * name) keeps the honesty line - GROUND-01's ruling stands. */
/** GRANTS-01 (C10): a tool this person may not use reads as absent: no age, role or rule word, and no claim that the thing does not exist. */
export const NOT_AVAILABLE_LINE = NOT_AVAILABLE_HERE;
export const PARENT_REQUIRED_LINE = "That needs a grown-up at home to decide. Ask one of them, or ask me something else.";
export const HOUSEHOLD_SUBJECT_NEVER_LINE = "I don't search the web for people in our family. I can tell you what I already know, or you can ask me about something else.";

export const GUIDED_STEP_LOCKED_LINE = "I can't move the step on my own after reading outside content in this chat. Use the Next, Back or Start over buttons on the step card.";

export function policyRefusalLine(reason: PolicyRefusedReason): string {
  if (reason === "guided_step_locked") return GUIDED_STEP_LOCKED_LINE;
  if (reason === "background_not_allowed") return "I can't do that while running on my own; this action needs the person. Don't try it again in this run. Answer without it if you can, and tell them what they can ask you to do directly.";
  if (reason === "parent_required") return PARENT_REQUIRED_LINE;
  if (reason === "household_subject_never") return HOUSEHOLD_SUBJECT_NEVER_LINE;
  if (reason === "media_words") return "I can't search or start anything that needs a yes while I'm following what is on the television. Ask me again in a minute.";
  if (reason === "private_search_detail") return "I can't send a household member's full name or home address out to the web.";
  if (reason === "picture_not_here") return PICTURE_NOT_HERE_LINE;
  if (reason === "picture_refused_minor") return PROMPT_REFUSAL_LINE.minor_sexual;
  if (reason === "item_not_here") return "I can't open that one from here. Open it in its app and ask again from there.";
  if (reason === "format_not_here") return "I can't use that writing format here, so I'll write it in my own words.";
  if (reason === "music_not_here") return MUSIC_NOT_HERE_LINE;
  if (reason === "music_refused_minor") return MUSIC_REFUSAL_LINE.minor_sexual;
  if (reason === "video_not_here") return VIDEO_NOT_HERE_LINE;
  if (reason === "video_refused_minor") return VIDEO_REFUSAL_LINE.minor_sexual;
  if (reason === "min_role" || reason === "not_available") return NOT_AVAILABLE_LINE;
  if (reason === "declined_earlier") return "You said no to that earlier in this chat, so I haven't asked again.";
  if (reason === "temporary_mode") return "I can't save anything in a temporary chat.";
  if (reason === "anonymous_speaker") return "I don't know who's talking yet, so I can't use anyone's memories.";
  if (reason === "crisis_state") return "Let's stay with this for now. I'm here.";
  if (reason === "manifest_invalid") return "I can't do that right now. Something on my end isn't working.";
  return "I don't actually have that in this conversation, so I won't guess.";
}

/** The last-resort line when a lookup was missed and the model wrote no words at all. Says what is
 * missing and what to do (STYLE.md); never the raw error, never a made-up fact. */
/** The reply when the picture or video was started but the words about it could not be written. */
export const PICTURE_STARTED_LINE = "Your picture is being made. It will show up right below when it is ready.";
export const VIDEO_STARTED_LINE = "Your video is being made. It takes about two minutes and will show up right below when it is ready.";

export function missedLookupLine(outcomes: readonly ToolExecutionOutcome[]): string {
  const web = outcomes.some((o) => o.packageId === "websearch");
  return web
    ? "Web search isn't answering right now, so I can't check that. Try again in a little while, or ask me something I can answer without it."
    : "I couldn't look that up just now. Try again in a little while, or ask me something else.";
}

let claimJudgeOverride: ClaimJudge | undefined;
/** Tests: replaces the claim check's judge (the Stack's light model by default); undefined restores it. */
export function __setClaimJudgeForTests(judge: ClaimJudge | undefined): void { claimJudgeOverride = judge; }
/** RESEARCH-CLAIM-01: one short, non-thinking call to the Stack's light model per cited sentence. */
const lightModelJudge: ClaimJudge = async (prompt) => {
  const result = await completeBackground([{ role: "user", content: prompt }], { max_tokens: 40 });
  return result.ok ? result.text : null;
};

/** RESEARCH-COVER-01: one part of the question with the analysis claims that speak to it. */
export interface CoveragePart { part: string; claims: readonly AnalysisClaim[] }

/** The coverage judge's prompt: covered means said by meaning, so no word list in the code decides it. */
function coveragePrompt(text: string, parts: readonly string[]): string {
  return `You read an answer and decide, by meaning, whether it says something for each part of the question. A part is covered when the answer states something for it, whatever words it uses.
The answer:
"""
${text.slice(0, 6_000)}
"""
The parts:
${parts.map((p, i) => `${i + 1}. ${p.replaceAll('"', "'")}`).join("\n")}
Answer with one JSON object and nothing else: {"covered": [true, false]} - one true or false per part, in order.`;
}

/** The repair prompt: one short paragraph for one left-out part, written from the given claims only, keeping their [n] citations. */
function repairPrompt(part: string, claims: readonly AnalysisClaim[]): string {
  return `An answer left out one part of the question. Write one short paragraph for that part from these claims only; keep every [n] citation with its claim, add no other fact, write no heading.
The part: "${part.replaceAll('"', "'")}"
The claims:
${claims.map((c) => `- ${c.claim} ${c.sources.map((n) => `[${n}]`).join("")}`.trim()).join("\n")}
Answer with the paragraph and nothing else.`;
}

/** RESEARCH-COVER-01: the coverage check beside the claim check. One light-model call says which parts of the question the answer covers,
 * by meaning. For each part not covered that the analysis holds claims for, one repair call writes a short paragraph from those claims,
 * which then goes through the existing claim check before being appended. A part with no claims is left alone (no claims can mean a failed
 * extraction, so nothing is ever written as "not found" here). The whole step is capped at 10 s; any failure, a judge that throws included,
 * leaves the answer as written and never fails it. */
export async function checkCoverage(
  text: string,
  parts: readonly CoveragePart[],
  judge: ClaimJudge,
  opts: { evidence?: readonly string[]; deadlineMs?: number } = {},
): Promise<string> {
  // Nothing to gain when no part has claims behind it: the judge is not called and nothing is added.
  const workable = parts.filter((p) => p.claims.length > 0);
  if (workable.length === 0) return text;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), opts.deadlineMs ?? TIMEOUTS.claimCoverageMs); });
  const run = async (): Promise<string> => {
    const verdict = await judge(coveragePrompt(text, workable.map((p) => p.part)));
    if (verdict === null) return text;
    const flags = (() => { try { const v: unknown = (JSON.parse(verdict.slice(Math.max(verdict.indexOf("{"), 0), verdict.indexOf("}") + 1) || "{}") as { covered?: unknown }).covered; return Array.isArray(v) ? v : null; } catch { return null; } })();
    if (flags === null) return text;
    const missing = workable.filter((_, i) => flags[i] === false);
    if (missing.length === 0) return text;
    let out = text;
    for (const m of missing) {
      const paragraph = await judge(repairPrompt(m.part, m.claims));
      if (paragraph === null || paragraph.trim() === "") continue;
      // The written-in paragraph goes through the same claim check the answer went through.
      const checked = await checkClaims(paragraph.trim(), opts.evidence ?? [], judge);
      out = `${out}\n\n${checked.text}`;
    }
    return out;
  };
  try {
    return (await Promise.race([run().catch(() => null), cap])) ?? text;
  } finally { clearTimeout(timer); }
}

export const answerNode: Node<AnswerInput, AnswerOutput> = async (state, input) => {
  switch (input.kind) {
    case "policy_refused":
      return { outcome: { ok: true }, output: { text: policyRefusalLine(input.reason), sources: [] } };
    case "immediate": {
      // COMMAND-FAIL-01: a failed household custom command still
      // returns `matched: true` with its own error text (lib/commands.ts's
      // runCommand, out of this item's own scope - a Home Assistant
      // failure, never a lookup) - tagged here rather than left for a
      // later node to guess at from the text alone.
      const provenance = input.outcome.status === "failed" ? ("outcome_error" as const) : undefined;
      return { outcome: { ok: true }, output: { text: input.text, speech: input.speech, language: input.language, sources: input.outcome.sources ?? [], provenance } };
    }
    case "model_text": {
      const promiseOnly = input.text.trim().replace(/[.!?]+$/, ""); // rule: lookup.read.promise (docs/plans/turn-machine-state-record-2026-09-22.md, lookup rules, 09e25a9cc3)
      if (state.outcomes.length === 0 && // rule: lookup.read.promise (docs/plans/turn-machine-state-record-2026-09-22.md, lookup rules, 09e25a9cc3)
        /^(?:one moment|just a moment|let me (?:check|look|find|see)|i(?:'| a)m (?:checking|looking)|i(?:'| a)ll (?:check|look|find))\b/i.test(promiseOnly)) {
        return { outcome: { ok: true }, output: { text: "I couldn't look that up just now.", sources: [] } };
      }
      // CHAT-AUTO-LEAD-IMAGE-01: only start after the model has chosen a
      // text answer. A show_images call (or an earlier image pipeline) owns
      // this turn's pictures. Starting here keeps a slow picture host beside
      // output release and never delays the first answer text.
      if (state.pendingAutoLeadImage && state.answerImagesAllowed && !state.answerImages && !state.images?.length && state.outcomes.length === 0) {
        const { subject, kind } = state.pendingAutoLeadImage;
        const lead = startAnswerImages(state, subject, kind, "auto-lead-image", undefined, true);
        // The automatic picture is defined as a lead, so make it available
        // to the placer before any answer text is released. The stream placer
        // holds gated text until this bounded lookup resolves. It cannot fail
        // the answer.
        await lead.done;
        if (state.releaseAutoLeadText) state.releaseAutoLeadText(!!lead.block);
        else state.pendingAutoLeadImage = undefined;
      } else if (state.pendingAutoLeadImage && state.releaseAutoLeadText) {
        // A lead can be disqualified by a tool or another image path after
        // context selected it. Never leave the stream placer holding the
        // model's answer when the lead will not run.
        state.releaseAutoLeadText(false);
      }
      // A live acceptance run (U2d) caught this dropping every tool
      // round's own sources on the floor: the state table's own "the
      // outcomes' sources" is listed as this node's input generally,
      // not only for the "from_outcomes" case below. The common
      // budget.rounds >= 1 turn reaches this "model_text" case too
      // (the model returns to `model` for one more round after a
      // tool call, so `step` there is a fresh ModelOutput text kind),
      // so both cases need the same merge - a review caught an
      // earlier draft of this comment claiming "from_outcomes" was
      // near-unreachable, which is wrong.
      // `state.outcomes` already carries every tool this turn ran, in
      // order, across every round, so flatMap-ing it here is safe
      // either way.
      // RESEARCH-BACKBONE-01: the pinned article the writing round read is one more source of the reply, numbered after the searches' sources.
      const backboneSource = state.answerStyle !== undefined && state.answerStyle !== "instant" ? state.backbone?.source ?? null : null;
      const sources = [...state.outcomes.flatMap((o) => o.sources ?? []), ...(backboneSource ? [backboneSource] : [])];
      // SEARCH-MIXED-01 / THIN-1D: a failed or empty lookup is never handed
      // to the model (model.ts filters it out of the phrasing round and tells
      // it the failure kind only); the model's own note is part of its text,
      // so nothing is appended here.
      // SEARCH-DOWN-EMPTY-01 (rule 6): a lookup ran and the model still wrote nothing visible (its
      // regeneration came back empty too). The person never gets silence: a short plain line says
      // what is missing and what to do. It stands in only when no model words exist.
      if (input.text.trim().length === 0 && state.outcomes.length > 0) {
        // RUN-FINAL-01: an adult's written final step that wrote nothing on a turn whose tools found
        // pages gets the code-built list of those audit rows instead of the generic missed-lookup line;
        // a turn whose lookups all failed with nothing found keeps that line unchanged.
        if (state.outcomes.some((o) => (o.sources?.length ?? 0) > 0) && isWrittenAdultTurn(state.planBasis?.surfaceClass, state.plan?.age_band ?? "adult")) {
          return { outcome: { ok: true }, output: { text: summaryFromOutcomes(state.outcomes), sources } };
        }
        return { outcome: { ok: true }, output: { text: missedLookupLine(state.outcomes), sources } };
      }
      // RESEARCH-TIER-01: a Thinking or Max answer keeps only the citation numbers that name a source of this reply.
      const research = state.answerStyle !== undefined && state.answerStyle !== "instant";
      const cited = research ? dropUnknownCitations(input.text, sources.length) : { text: input.text, dropped: 0 };
      // ... and drops a sentence that credits a named person no fetched source named.
      const credited = research ? dropUnsupportedCredits(cited.text, `${researchEvidence(state.outcomes)}\n${state.backbone?.text ?? ""}\n${(state.pageNotes ?? []).map((n) => `${n.note} ${n.quote}`).join("\n")}`, state.utterance) : { text: cited.text, dropped: 0 };
      const note = credited.dropped > 0 ? "\n\nI left out a statement about who made or wrote something, because none of the sources I read named them." : "";
      // RESEARCH-CLAIM-01: a sentence its cited sources do not back is marked "not confirmed by the sources".
      // RESEARCH-FABRICATION-01: a name or title that no source, note or article gives is marked; an uncited sentence that states a fact is judged
      // against the notes' quotes and the article.
      const evidenceText = `${researchEvidence(state.outcomes)}\n${state.backbone?.text ?? ""}\n${state.entityAnchor?.text ?? ""}\n${(state.pageNotes ?? []).map((n) => `${n.note} ${n.quote}`).join("\n")}\n${sources.map((s) => `${s.site ?? ""} ${s.url}`).join("\n")}`;
      const marked = research ? markUnsourcedNames(credited.text, evidenceText, state.utterance) : { text: credited.text, marked: 0, dropped: 0 };
      const uncitedPassages = research ? `${state.backbone?.text.slice(0, 3_000) ?? ""}\n${(state.pageNotes ?? []).map((n) => n.quote).join("\n")}\n${state.entityAnchor?.lead ?? ""}\n${researchEvidence(state.outcomes)}`.trim() : "";
      const claims = research && sources.length > 0
        ? await checkClaims(marked.text, [...evidenceBySource(state.outcomes, state.pageNotes ?? []), ...(backboneSource ? [state.backbone?.text ?? ""] : [])], claimJudgeOverride ?? lightModelJudge, { uncitedPassages })
        : { text: marked.text };
      // RESEARCH-COVER-01: a part the analysis holds claims for must not be missing from the final text; a missing one gets a short
      // written-in paragraph from those claims. It cannot fail the answer: any failure leaves the text as written.
      const coverageParts: CoveragePart[] = research && state.researchAnalysis
        ? partsFor(state.researchBrief ?? null, state.researchPlan, `${state.utterance} ${state.entityAnchor?.text ?? ""}`)
          .map((p) => ({ part: p, claims: state.researchAnalysis!.claims.filter((c) => c.part === p) }))
        : [];
      const covered = coverageParts.some((p) => p.claims.length > 0)
        ? await checkCoverage(claims.text, coverageParts, claimJudgeOverride ?? lightModelJudge, { evidence: [...evidenceBySource(state.outcomes, state.pageNotes ?? []), ...(backboneSource ? [state.backbone?.text ?? ""] : [])] })
        : claims.text;
      // EFFECT-CLAIM-01: on a turn that offered mail or calendar, a reply claiming an effect (sent, moved,
      // deleted, scheduled) with no receipt this turn falls back to a code-written "Nothing was X." line.
      // Rule 6: nothing here may fail the answer, so any error keeps the text as written.
      const linkAllowedUrls = sources.map((source) => source.url);
      const linkAllowedText = [...(state.messages ?? []).map((message) => message.content), ...(state.outcomes ?? []).map((outcome) => JSON.stringify(outcome.result ?? outcome.userMessage ?? ""))];
      let replyText = `${covered}${note}`;
      // PC-CHATCODE-01: the same check once this chat has used the code tool, so a reply cannot claim a start, an apply or a run with no receipt.
      const usedCode = state.codeAllowed === true && (state.outcomes.some((o) => o.packageId === "code") || (state.conversationId ? outcomesForConversation(state.conversationId).some((t) => t.outcomes.some((o) => o.packageId === "code")) : false));
      const earlierOutcomes = state.conversationId ? outcomesForConversation(state.conversationId).flatMap((turn) => turn.outcomes) : [];
      const personOutcomes = state.temporary || !state.actor ? [] : recentPersonOutcomes(state.actor.id);
      const effectOutcomes = state.outcomes;
      const accountCheck = state.mailAllowed || state.calendarAllowed || state.accountGap || usedCode;
      const draftTalk = /\bdraft/i.test(replyText); // rule: effect.draft_talk (DRAFT-OFFER-01)
      if (accountCheck || draftTalk) {
        const mailReceipt = effectOutcomes.some((outcome) => outcome.status === "succeeded" && (
          outcome.packageId === "mail" && (outcome.args?.action === "search" || outcome.args?.action === "read") ||
          outcome.packageId === "mail_lists" && outcome.args?.action === "senders"
        ));
        const calendarTalk = /\bcalendar\b/i.test(replyText); // rule: effect.calendar_talk (RULES-AND-LEARNED-COMPONENTS)
        const only = accountCheck && mailReceipt && !calendarTalk
          ? EFFECTS.filter((effect) => effect !== "found_calendar")
          : accountCheck ? undefined : (["drafted"] as const);
        try { replyText = (await checkEffects(replyText, effectOutcomes, claimJudgeOverride ?? lightModelJudge, { code: usedCode, ...(only ? { only } : {}) })).text; } catch { /* leave the text as written */ }
        // A streamed turn's stored reply is what the gate released, so the guarded words ride on the state too.
        state.effectCheckedText = replyText;
      }
      // DRAFT-OFFER-01: a draft offer is not a completed write.
      const beforeWriteCheck = replyText;
      let memoryCaptureEligible = false;
      try {
        memoryCaptureEligible = !state.temporary && state.ephemeral !== true && judgeStatusAtInsert({ source: "model" }, state.signal, state.utterance ?? "") !== "skipped" && !heardMemoryRefusal(state.turnId);
      } catch { /* memory eligibility must never fail the answer */ }
      try { replyText = (await checkWriteClaims(replyText, state.outcomes, claimJudgeOverride ?? lightModelJudge, { automaticMemory: memoryCaptureEligible, earlierOutcomes, personOutcomes, utterance: state.utterance ?? "" })).text; } catch { /* leave the text as written */ }
      // A write is confirmed in code from its receipt; the judges above stay as the second net.
      const beforeConfirm = replyText;
      try { replyText = await confirmWrites(replyText, state.outcomes, claimJudgeOverride ?? lightModelJudge); } catch { /* leave the text as written */ }
      const beforeRepeat = replyText;
      replyText = markRepeatedReceipt(replyText, state.outcomes, earlierOutcomes);
      if (replyText === beforeRepeat && state.actor) {
        try {
          const actor = state.actor;
          const others = listActivePeople().filter((person) => person.id !== actor.id).map((person) => person.displayName);
          replyText = await checkSendClaim(replyText, { utterance: state.utterance ?? "", others, outcomes: state.outcomes, adult: (state.plan?.age_band ?? "adult") === "adult", mailAllowed: state.mailAllowed === true }, claimJudgeOverride ?? lightModelJudge);
        } catch { /* the claim check must never fail the answer */ }
      }
      if (replyText !== beforeWriteCheck || replyText !== beforeConfirm) state.effectCheckedText = replyText;
      // MEM-06: "you told me" with nothing behind it is hedged by code; counts only go on the turn's rule hits.
      try {
        const memoryClaim = guardMemoryClaims(replyText, memoryClaimBacking(state.context ?? [], state.utterance ?? ""), state.utterance ?? "");
        if (memoryClaim.softened > 0) {
          replyText = memoryClaim.text;
          state.effectCheckedText = replyText;
          state.ruleHits = [...(state.ruleHits ?? []), ...Array<string>(memoryClaim.softened).fill("mem.claim_softened")];
        }
      } catch { /* the claim check must never fail the answer */ }
      return { outcome: { ok: true }, output: { text: replyText, sources } };
    }
    case "from_outcomes": {
      // COMMAND-FAIL-01: this text is machine.ts's own last-resort
      // fallback (`answerInputFrom`), built from `outcomes.at(-1)?.
      // userMessage`, so a failed last outcome is tagged the identical way
      // "immediate" is. THIN-1D: no failed code has a stored line any more
      // (the old search_unavailable outage line is gone); the answering round
      // tells a failed lookup in the model's own words (model.ts).
      const sources = input.outcomes.flatMap((o) => o.sources ?? []);
      const lastFailed = input.outcomes.at(-1)?.status === "failed";
      const provenance = lastFailed ? ("outcome_error" as const) : undefined;
      // R2: a failed tool run carries no household-facing message (its raw error is
      // the admin-only `detail`), so the text is empty; the shared technical-failure line
      // stands in for it where no model round follows.
      return { outcome: { ok: true }, output: { text: input.text || (lastFailed ? COMPOSE_FAILURE_LINE : ""), sources, provenance } };
    }
    // DEADLINE-01: the same shared line composer.ts's own all-failed
    // batch already uses for a technical failure - the identical
    // "something broke, not a refusal" case, one level up, imported
    // rather than re-typed so the two copies can't drift.
    case "model_failed":
      state.failedGenerationReply = true;
      // A picture or video job was already started when the phrasing round failed (seen live three times: the chat
      // stream ended while the job began). "Something went wrong while writing that" would be false and would make
      // the person ask again, so a second job; the job is real and its card is coming, so say that.
      if (pictureForOutcomes(state.outcomes)) return { outcome: { ok: true }, output: { text: PICTURE_STARTED_LINE, sources: [] } };
      if (musicForOutcomes(state.outcomes)) return { outcome: { ok: true }, output: { text: musicStartIsSound(state.outcomes) ? "Your sound is being made. It will show up right below when it is ready." : "Your song is being made. It will show up right below when it is ready.", sources: [] } };
      if (videoForOutcomes(state.outcomes)) return { outcome: { ok: true }, output: { text: VIDEO_STARTED_LINE, sources: [] } };
      // RUN-FINAL-01: a turn that ran at least one tool and lost its final answer-only step writes the
      // reply by code from this turn's audit rows (sources by title and site, failures by tool id and
      // fixed kind), never a bare failure line. Adult written turns only; a spoken, child or teen turn,
      // and a turn with no outcomes, keep today's behavior above and below.
      if (state.outcomes.length > 0 && isWrittenAdultTurn(state.planBasis?.surfaceClass, state.plan?.age_band ?? "adult")) {
        return { outcome: { ok: true }, output: { text: summaryFromOutcomes(state.outcomes), sources: state.outcomes.flatMap((o) => o.sources ?? []) } };
      }
      // THIN-DL-02: the line follows the failure kind (generationFailure.ts),
      // never the generic apology.
      return { outcome: { ok: true }, output: { text: failureLine(input.failure ?? "other", state.plan?.age_band !== "adult", engineComputerAwayFromHome()), sources: [] } };
  }
};
