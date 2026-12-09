// GROUNDED-ANSWERS-01 (docs/design/grounded-answers-2026-12-09.md): the quote-backed support verdict.
//
// After a search the model's draft is held, and ONE schema-constrained call returns the reply's three most specific
// claims, each with a source number, a verbatim quote and whether that source is about the exact subject asked. The
// model only reads and copies; code decides. A claim is backed when its source exists, the quote is a substring of that
// source's text and the source is the exact subject. Nothing here reads open-ended wording to decide whether to search
// (rule 1); the model chooses whether to search again when a claim is not backed.
import { evidenceBySource } from "./research";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

/** The reply's most specific claims the verdict covers. */
export const VERDICT_MAX_CLAIMS = 3;
/** A quote shorter than this proves nothing (a single word is a substring of almost any page). */
export const VERDICT_MIN_QUOTE_CHARS = 15;
/** Output budget: three claims of about 35 tokens each, with room for the object around them. */
export const VERDICT_MAX_TOKENS = 260;

export const SUPPORT_VERDICT_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "support_verdict",
    schema: {
      type: "object",
      properties: {
        claims: {
          type: "array",
          maxItems: VERDICT_MAX_CLAIMS,
          items: {
            type: "object",
            properties: {
              claim: { type: "string", maxLength: 60 },
              source: { type: "integer", minimum: 0 },
              quote: { type: "string", maxLength: 160 },
              same_subject: { type: "boolean" },
              labeled_unverified: { type: "boolean" },
            },
            required: ["claim", "source", "quote", "same_subject", "labeled_unverified"],
            additionalProperties: false,
          },
        },
      },
      required: ["claims"],
      additionalProperties: false,
    },
  },
} as const;

export const SUPPORT_VERDICT_PROMPT =
  `Check your reply above against the numbered sources. List its ${VERDICT_MAX_CLAIMS} most specific factual claims (names, numbers, versions, ports, dates, capabilities). For each give: "claim" (six words or fewer); "source" (the number of the source that states it, or 0 if no source does); "quote" (words copied exactly from that source's text, as short as possible, or "" if there is none); "same_subject" (true only if that source is about the exact subject the person asked about: the same product variant, person, edition or version, not a sibling or a generic relative); "labeled_unverified" (true if your reply itself says this part is from memory, a guess or unverified). Answer with the JSON object only.`;

export interface VerdictClaim {
  claim: string;
  source: number;
  quote: string;
  same_subject: boolean;
  labeled_unverified: boolean;
}

export type UnbackedReason = "no_source" | "no_quote" | "quote_not_in_source" | "other_subject";
export interface UnbackedClaim { claim: string; reason: UnbackedReason }

/** Whitespace-normalized, case-folded text for a substring comparison: curly quotes and dashes fold to plain ones, every run of
 * whitespace (non-breaking spaces and zero-width characters included) becomes one space. */
export function normalizeForQuote(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, "\"")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** The verdict's claims from the engine's text, or null when it is not the object asked for (the caller keeps the draft). */
export function parseVerdict(text: string): VerdictClaim[] | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const claims = (parsed as { claims?: unknown } | null)?.claims;
  if (!Array.isArray(claims)) return null;
  const out: VerdictClaim[] = [];
  for (const raw of claims.slice(0, VERDICT_MAX_CLAIMS)) {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.claim !== "string" || typeof item.quote !== "string" || typeof item.source !== "number" || !Number.isFinite(item.source)) return null;
    out.push({ claim: item.claim.trim(), source: Math.trunc(item.source), quote: item.quote, same_subject: item.same_subject === true, labeled_unverified: item.labeled_unverified === true });
  }
  return out;
}

/** Code's decision on the model's claims. `evidence[n - 1]` is source n's text, the same numbering the reply cited. A source whose
 * text is empty is not checkable, so a claim citing only such a source is left out rather than called unbacked. */
export function unbackedClaims(claims: readonly VerdictClaim[], evidence: readonly string[]): UnbackedClaim[] {
  const normalized = evidence.map(normalizeForQuote);
  const out: UnbackedClaim[] = [];
  for (const claim of claims) {
    if (claim.labeled_unverified) continue;
    const label = claim.claim || "a claim in the reply";
    if (claim.source < 1 || claim.source > normalized.length) {
      out.push({ claim: label, reason: "no_source" });
      continue;
    }
    const text = normalized[claim.source - 1]!;
    if (text.length === 0) continue;
    // A quote the model shortens with an ellipsis is checked piece by piece: every piece must be in the source, and what is left after the
    // ellipses must still be long enough to mean something.
    const pieces = claim.quote.split(/\.{3}|\u2026/).map((piece) => normalizeForQuote(piece).replace(/^["'`]+|["'`]+$/g, "").trim()).filter((piece) => piece.length > 0);
    if (pieces.join(" ").length < VERDICT_MIN_QUOTE_CHARS) out.push({ claim: label, reason: "no_quote" });
    else if (!pieces.every((piece) => text.includes(piece))) out.push({ claim: label, reason: "quote_not_in_source" });
    else if (!claim.same_subject) out.push({ claim: label, reason: "other_subject" });
  }
  return out;
}

/** The text of each numbered source the model read, in citation order (page text where a page was read, else the snippet). */
export function verdictEvidence(outcomes: readonly ToolExecutionOutcome[]): string[] {
  return evidenceBySource(outcomes);
}

/** Whether any source has text a quote could be checked against. Without it the verdict is skipped (the draft stands). */
export function hasQuotableEvidence(outcomes: readonly ToolExecutionOutcome[]): boolean {
  return verdictEvidence(outcomes).some((text) => normalizeForQuote(text).length >= VERDICT_MIN_QUOTE_CHARS);
}

/** Whether a page was read for any source: the page text itself, not the snippet. */
export function anyPageRead(outcomes: readonly ToolExecutionOutcome[]): boolean {
  return outcomes.some((outcome) => {
    const pages = (outcome.result?.data as { pages?: unknown } | undefined)?.pages;
    return Array.isArray(pages) && pages.some((page) => typeof (page as { text?: unknown })?.text === "string" && (page as { text: string }).text.trim().length > 0);
  });
}

const REASON_WORDS: Record<UnbackedReason, string> = {
  no_source: "no source states it",
  no_quote: "no quote from a source backs it",
  quote_not_in_source: "the quoted words are not in that source",
  other_subject: "the source is about a different variant or subject than the one asked about",
};

/** The re-ask: tools stay on `auto`, so the model may search again. It names the claims and the reason; it carries no fixed wording for the reply. */
export function groundingReaskInstruction(unbacked: readonly UnbackedClaim[], pageRead: boolean): string {
  const list = unbacked.map((u) => `- ${u.claim}: ${REASON_WORDS[u.reason]}`).join("\n");
  return `Some claims in your previous reply are not backed by the sources:\n${list}\n${pageRead ? "" : "No page was read for this search; every source is only a short snippet.\n"}Check them. If a better search would settle them, search again for the exact subject the person named. Otherwise answer again using only what a source states about that exact subject. If a source contradicts the person, say so and name the source; concede only what a source shows. Say in your own words which parts come from memory and are unverified. If you cannot tell which exact subject the person means, ask them which one.`;
}

/** The last step, tools off: state what the sources say, label the rest. Never judged again. */
export function groundingRewriteInstruction(unbacked: readonly UnbackedClaim[]): string {
  const list = unbacked.map((u) => `- ${u.claim}: ${REASON_WORDS[u.reason]}`).join("\n");
  return `These claims in your previous reply are still not backed by the sources:\n${list}\nWrite the reply again. State only what the sources say about the exact subject the person named. Say in your own words that anything else is from memory and unverified, or leave it out. If a source contradicts the person, say so and name the source. If you cannot tell which exact subject the person means, ask them which one instead of guessing.`;
}
