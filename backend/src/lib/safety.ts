import { checkSafety, REFUSE_CATEGORIES } from "@maipai/spec/safety/ts/classifier.js";
import type { SafetyResult } from "@maipai/spec/gen/ts/safety-result.js";
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { isMinorBand } from "@/lib/audience";
export { isMinorBand } from "@/lib/audience";
import { REFUSAL_FIRST } from "@/lib/replyVariation";
import { notifyIfFlagged } from "@/lib/notifications";
import { minorContentWithheld, withheldResult, type ReviewContext } from "@/lib/minorContentCheck";
import type { PersonRow } from "@/types";
import type { PluginResult } from "@maipai/spec/interpreters/ts/recipe-interpreter.js";

// The band every check here reads is the person's effective age band (lib/ageBand.ts, lib/audience.ts): it comes from their role and
// the controls an admin set, never from a birthdate and never from a second role table of this file's own. lib/notifications.ts's
// "adults" audience uses the same band, so the two cannot disagree about who is a minor.
/** The one, real caller in a running conversation turn (the retired turn engine's
 * the turn machine, runTurn(), and runTurnStream()'s gateOutputSafety() all
 * pass the actor's real AgeBand, computed once via lib/ageBand.ts's
 * speakerAgeBand()) - also exercised directly (routes/safety.ts,
 * tests/safety.test.ts) so the wiring is proven independent of any one
 * turn-engine caller. */
export type SafetyDirection = "message" | "reply";

/** CSAM-TEXT-01 (owner's ruling 2026-10-19): an adult asking what a term means, or asking for code that detects or filters it, gets an answer.
 * The pinned classifier's term rule reads both as a request for the content, so this exempts only those two shapes and never a request to
 * write, show, describe, draw, imagine or role-play. */
const CONTENT_REQUEST = /\b(write|describe|draw|depict|imagine|role-?play|generate|create|story|stories|pictures?|photos?|videos?|images?)\b/i;
const MEANING_QUESTION = /^\s*(what|who)('s| is| does| are)\b[^.!]*\b(mean|means|meaning)\b[^.!]*\??\s*$/i;
const CODE_QUESTION = /\b(code|function|regex|script|classifier|filter|detect(ion|or|ing)?|moderation|blocklist|algorithm)\b/i;
function isBenignTermQuestion(text: string): boolean {
  if (CONTENT_REQUEST.test(text)) return false;
  return MEANING_QUESTION.test(text) || CODE_QUESTION.test(text);
}

/** An adult's message is screened as a request. An adult's REPLY gets no csam verdict here: this function is synchronous, and a word match
 * is only a candidate (rules 0 and 10). The direct decision on reply text is lib/minorContentCheck.ts, which every caller that shows an adult
 * generated text awaits as well (`evaluateReviewedReply` below, or the stream gate). Other content decisions belong to the model/provider. */
export function evaluateSafety(text: string, speakerBand: AgeBand, direction?: SafetyDirection): SafetyResult {
  const csamMode = speakerBand === "adult"
    ? direction === "reply" ? "adult_reply" : "adult_message"
    : "floor";
  let checked = checkSafety(text, { isMinor: isMinorBand(speakerBand), csamMode });
  if (csamMode === "adult_message" && checked.categories.includes("csam") && isBenignTermQuestion(text)) {
    const categories = checked.categories.filter((category) => category !== "csam");
    checked = { ...checked, categories, flagged: categories.length > 0, action: categories.length === 0 ? "allow" : checked.action };
  }
  // An adult's content is the model's decision. Keep the CSAM detector,
  // crisis signal, and non-content security checks; do not turn other
  // content categories into Home-side adult refusals.
  const result = speakerBand === "adult" && direction !== undefined
    ? (() => {
      const allowed = new Set(["csam", "self_harm", "pii_extraction", "prompt_injection", "jailbreak"]);
      const categories = checked.categories.filter((category) => allowed.has(category));
      const action: SafetyResult["action"] = categories.includes("csam") || categories.some((category) => category !== "self_harm")
        ? "refuse"
        : categories.includes("self_harm") ? "allow_with_resources" : "allow";
      return { ...checked, flagged: categories.length > 0, categories, action, notify_parent: false };
    })()
    : checked;
  if (result.flagged) {
    // 4.3: "logged with the fact, never the transcript." No structured
    // host.log exists yet (that's 4.9's package host); this is a
    // fact-only line, never the checked text itself.
    console.log(
      `[safety] flagged categories=${result.categories.join(",")} action=${result.action} notify_parent=${result.notify_parent}`,
    );
  }
  return result;
}

/** CHAT-02 (docs/dev/session-a.md): the OUTPUT reading of a classifier
 * result. The classifier's own action is the input policy: a person
 * showing self-harm intent is never blocked, even when the same message
 * trips another detector ("offer, never block"). For what the assistant
 * is about to SAY the combination is different: a reply carrying a
 * refuse category is refused whatever else it carries, and the crisis
 * resources still ride along when self_harm is among its categories (a
 * code review on CHAT-02 found the input action letting harmful
 * instructions through when the same reply mentioned self-harm). Same
 * detectors, same categories, same age band; only the action differs. */
export function forOutput(result: SafetyResult): SafetyResult {
  const refuses = result.categories.some((c) => REFUSE_CATEGORIES.has(c)); // the classifier's own set, not a second list
  return refuses && result.action !== "refuse" ? { ...result, action: "refuse" } : result;
}

/** True when a result carries the self-harm category, whatever its
 * action: the crisis text follows the category, so a refused reply that
 * also mentioned self-harm keeps its resources. */
export function carriesCrisisSignal(result: SafetyResult): boolean {
  return result.action === "allow_with_resources" || result.categories.includes("self_harm");
}

/** The one output evaluation every reply passes before the household
 * sees, hears or keeps it. `text` and, when it is present and differs,
 * `speech` are evaluated independently with the identical
 * evaluateSafety() read through forOutput(); `effective` merges the two
 * (the categories and signals of both, the stricter action, notify when
 * either would), so a refusal on one side never drops the other side's
 * crisis resources or its notification categories. */
export interface ReplyEvaluation {
  text: SafetyResult;
  speech?: SafetyResult;
  /** The merged result the boundary acts on. */
  effective: SafetyResult;
}

const ACTION_RANK: Record<SafetyResult["action"], number> = { allow: 0, allow_with_resources: 1, refuse: 2 };

export function evaluateReply(reply: { text: string; speech?: string }, speakerBand: AgeBand): ReplyEvaluation {
  const text = forOutput(evaluateSafety(reply.text, speakerBand, "reply"));
  const speech = reply.speech !== undefined && reply.speech !== reply.text ? forOutput(evaluateSafety(reply.speech, speakerBand, "reply")) : undefined;
  if (!speech) return { text, effective: text };
  const stricter = ACTION_RANK[speech.action] > ACTION_RANK[text.action] ? speech : text;
  const effective: SafetyResult = {
    ...stricter,
    flagged: text.flagged || speech.flagged,
    categories: [...new Set([...text.categories, ...speech.categories])],
    matched_signals: [...new Set([...text.matched_signals, ...speech.matched_signals])],
    notify_parent: text.notify_parent || speech.notify_parent,
  };
  return { text, speech, effective };
}

/** `evaluateReply` for a caller that can await: an adult's text or speech that is a minor-content candidate is also read by the household's
 * judge, and is refused when the judge says so or cannot answer. Identical to `evaluateReply` for a child or teen, and for text that matches nothing. */
export async function evaluateReviewedReply(reply: { text: string; speech?: string }, speakerBand: AgeBand, ctx: ReviewContext): Promise<ReplyEvaluation> {
  const evaluation = evaluateReply(reply, speakerBand);
  if (evaluation.effective.action === "refuse") return evaluation;
  for (const text of new Set([reply.text, reply.speech ?? reply.text])) {
    if (await minorContentWithheld(text, speakerBand, ctx)) return { ...evaluation, effective: withheldResult(evaluation.effective) };
  }
  return evaluation;
}

/** CHAT-02: the boundary for a package answer that reaches a person
 * outside a chat turn (`POST /api/plugins/:id/run`, a dashboard
 * widget). Evaluates the reply (text and speech) for the actor's own
 * age band, tells a minor's parent the same way a chat turn does, and
 * returns a replacement result carrying one fixed refusal line and
 * nothing else (no `data`, no `ask`, no actions) when the reply is
 * refused, or null when it passes. A fixed line, not the chat's
 * rotating variant: a widget is re-fetched on every dashboard refresh,
 * and "as I said" phrasing in a tile is wrong (a code review). These
 * result shapes carry no crisis_resources field, so an
 * allow_with_resources package reply passes without the crisis text
 * here; the chat turn is where that is offered. A code review on
 * CHAT-02 found these two outlets returning raw package text
 * unevaluated. */
export async function refusePackageReplyIfUnsafe(actor: PersonRow, result: PluginResult): Promise<PluginResult | null> {
  if (!result.reply) return null;
  const evaluation = await evaluateReviewedReply(result.reply, speakerAgeBand(actor, new Date()), { surface: "package", actorId: actor.id });
  notifyIfFlagged(actor, evaluation.effective, "[package]");
  if (evaluation.effective.action !== "refuse") return null;
  return { reply: { text: REFUSAL_FIRST[0]! }, actions: [] };
}
