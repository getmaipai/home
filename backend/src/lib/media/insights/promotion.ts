// Promotion reads for any media item. The check is signal based: every reason it finds is listed, and the label names the
// product when one is known. A person picks how strong the treatment is (label, lower or hide) with their own choice.
import type { PersonRow } from "@/types";
import { setYouTubeChoice, youtubeChoice } from "@/lib/media/youtubeBrowse";
import { generated, parseJson } from "./generate";
import { worthRows } from "./mediaInsights";

const MODE_KEY = "media.promotion.mode";
export type PromotionMode = "label" | "lower" | "hide";
export type PromotionReasons = string[];
export type PromotionCheck = { product: string | null; label: string; reasons: PromotionReasons };
type Cue = { start_s: number; end_s: number; text: string };

export function promotionChoice(personId: string): PromotionMode {
  const mode = youtubeChoice<string>(personId, MODE_KEY, "label");
  return mode === "lower" || mode === "hide" ? mode : "label";
}
export function setPromotionChoice(personId: string, mode: PromotionMode): void {
  setYouTubeChoice(personId, MODE_KEY, mode);
}

const urlsOf = (description: string): URL[] => {
  const out: URL[] = [];
  for (const match of description.match(/https?:\/\/\S+/gi) ?? []) {
    try { out.push(new URL(match)); } catch { /* skip a broken link */ }
  }
  return out;
};

/** True when a link carries an affiliate or referral query, or points at Amazon's shortener. */
function hasAffiliateLink(description: string): boolean {
  return urlsOf(description).some((url) => url.hostname.toLowerCase().endsWith("amzn.to") || ["aff", "affiliate", "ref", "tag"].some((key) => url.searchParams.has(key)));
}

function discountCode(description: string): string | null {
  const match = description.match(/\b(?:promo|discount|coupon|offer)?\s*code\b[:\s]+([A-Za-z0-9][A-Za-z0-9_-]{2,})/i);
  return match?.[1] ?? null;
}

function sponsorShare(segments: Array<{ kind: string; start_s: number; end_s: number }> | undefined, duration: number): number | null {
  if (!segments?.length || !Number.isFinite(duration) || duration <= 0) return null;
  const kinds = new Set(["sponsor", "selfpromo"]);
  const covered = segments.filter((segment) => kinds.has(segment.kind.toLowerCase()) && Number.isFinite(segment.start_s) && Number.isFinite(segment.end_s) && segment.end_s > segment.start_s);
  if (!covered.length) return null;
  let seconds = 0;
  for (const segment of covered) {
    const start = Math.max(0, segment.start_s);
    const end = Math.min(duration, segment.end_s);
    if (end > start) seconds += end - start;
  }
  return Math.round((seconds / duration) * 100);
}

export async function promotionCheck(input: { person: PersonRow; source: { title: string; description?: string | null; duration: number; cues: Cue[] }; paidDisclosure?: boolean; segments?: Array<{ kind: string; start_s: number; end_s: number }> }): Promise<PromotionCheck | null> {
  const { person, source } = input;
  const description = source.description ?? "";
  const reasons: PromotionReasons = [];
  if (input.paidDisclosure) reasons.push("Paid promotion disclosed.");
  const share = sponsorShare(input.segments, source.duration);
  if (share !== null && share >= 10) reasons.push(`Sponsor or self-promotion segments cover ${share}% of the item.`);
  if (hasAffiliateLink(description)) reasons.push("Description has an affiliate or referral link.");
  const code = discountCode(description);
  if (code) reasons.push(`Description has a discount code (${code}).`);
  const data = [`Title: ${source.title}`, `Duration seconds: ${source.duration}`, ...(description ? [`Description: ${description}`] : []), ...source.cues.map((cue) => `[${cue.start_s}-${cue.end_s}] ${cue.text}`)].join("\n");
  const text = await generated(person, "Does this exist to sell one product? Name that product if so. Return JSON {sells_one_product, product}.", data, 300);
  let product: string | null = null;
  if (text) {
    try {
      const parsed = parseJson(text) as { sells_one_product?: unknown; product?: unknown };
      if (parsed.sells_one_product === true && typeof parsed.product === "string" && parsed.product.trim()) product = parsed.product.trim();
      if (product) reasons.push("The local model says this exists to sell one product.");
    } catch { /* no model signal */ }
  }
  if (!reasons.length) return null;
  return { product, label: product ? `Promotes ${product}` : "Contains promotion", reasons };
}

// Which items a person has seen promoted, bounded per person so a long session never grows without limit.
const PROMOTED_LIMIT = 500;
const promoted = new Map<string, Set<string>>();

export function __resetPromotionForTests(): void { promoted.clear(); }

function rememberPromoted(personId: string, itemKey: string): void {
  let seen = promoted.get(personId);
  if (!seen) { seen = new Set(); promoted.set(personId, seen); }
  seen.add(itemKey);
  while (seen.size > PROMOTED_LIMIT) seen.delete(seen.values().next().value as string);
}

/** Worth rows for the watch page, plus one promotion row when the check finds a signal. */
export async function worthWithPromotion(person: PersonRow, itemKey: string, source: { title: string; description?: string | null; duration: number; cues: Cue[] }, extra?: { paidDisclosure?: boolean; segments?: Array<{ kind: string; start_s: number; end_s: number }> }): Promise<Array<{ id: string; title: string; text: string }>> {
  const rows = await worthRows(person, source);
  return [...rows, ...await promotionRows(person, itemKey, source, extra)];
}

/** The promotion row on its own, for a video with no words to judge: a declared promotion shows without a transcript. */
export async function promotionRows(person: PersonRow, itemKey: string, source: Parameters<typeof promotionCheck>[0]["source"], extra?: { paidDisclosure?: boolean; segments?: Array<{ kind: string; start_s: number; end_s: number }> }): Promise<Array<{ id: string; title: string; text: string }>> {
  const check = await promotionCheck({ person, source, ...(extra?.paidDisclosure !== undefined ? { paidDisclosure: extra.paidDisclosure } : {}), ...(extra?.segments ? { segments: extra.segments } : {}) });
  if (!check) return [];
  rememberPromoted(person.id, itemKey);
  return [{ id: "promotion", title: check.label, text: check.reasons.join(" ") }];
}

/** Applies the person's promotion choice to a list of rows: label keeps order, lower moves promoted rows last, hide drops them. */
export function applyPromotionChoice<T extends { id: string }>(person: PersonRow, rows: T[], keyOf: (row: T) => string): T[] {
  const mode = promotionChoice(person.id);
  if (mode === "label") return rows;
  const seen = promoted.get(person.id) ?? new Set<string>();
  const isPromoted = (row: T): boolean => seen.has(keyOf(row));
  if (mode === "hide") return rows.filter((row) => !isPromoted(row));
  return [...rows.filter((row) => !isPromoted(row)), ...rows.filter(isPromoted)];
}
