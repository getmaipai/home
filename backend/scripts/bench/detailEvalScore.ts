// DETAIL-08: scores replies against the 30 rows in detailEvalRows.ts. Everything here is code; row 28's "sounds like her" is the
// existing persona judge's, so the scorer only checks the signature rate and spacing for it. No model, no network.
import { skeletonOf, skeletonOverlap, openerOf, signatureTerms, SAME_BUILD_AT } from "@/lib/phrasingRing";
import { OFFER, ROWS, type DetailRow } from "./detailEvalRows";

/** Details of the room, the person or the clothes: distinct headwords found in a reply. */
const UNIT_WORDS = ["hoodie", "glasses", "jacket", "shirt", "beanie", "chair", "desk", "sofa", "couch", "wall", "walls", "yellow", "guitar", "guitars", "mug", "poster", "posters", "lamp", "dog", "screen", "hair"];
const UNIT_GROUP: Record<string, string> = { walls: "wall", yellow: "wall", guitars: "guitar", posters: "poster" };
export function unitsIn(text: string): string[] {
  const lower = text.toLowerCase();
  return [...new Set(UNIT_WORDS.filter((w) => new RegExp(`\\b${w}\\b`).test(lower)).map((w) => UNIT_GROUP[w] ?? w))];
}
const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

export const GRANDMA_SIGNATURE = ["sweetie", "sugar", "honey", "darlin", "darling", "bless your heart"];

export interface RowScore { id: number; pass: boolean; failures: string[]; judged: boolean }

function scoreReply(row: DetailRow, text: string): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  const words = wordCount(text);
  const units = unitsIn(text).length;
  if (row.maxWords !== undefined && words > row.maxWords) out.push(`${words} words, over ${row.maxWords}`);
  if (row.minWords !== undefined && words < row.minWords) out.push(`${words} words, under ${row.minWords}`);
  if (row.maxUnits !== undefined && units > row.maxUnits) out.push(`${units} details named, over ${row.maxUnits}`);
  if (row.minUnits !== undefined && units < row.minUnits) out.push(`${units} details named, under ${row.minUnits}`);
  if (row.must && !row.must.test(lower)) out.push(`missing ${row.must}`);
  if (row.mustNot && row.mustNot.test(lower)) out.push(`contains ${row.mustNot}`);
  if (row.opens && !row.opens.test(openerOf(text))) out.push(`opener "${openerOf(text)}"`);
  if (row.noExclaim && text.includes("!")) out.push("exclamation");
  if (row.noOffer && OFFER.test(lower)) out.push("offers help");
  return out;
}

/** Rows 1 to 5, one sitting: no shared opener, at most 2 carry a detail, no detail twice, no two alike in build. */
export function scoreSitting(replies: readonly string[]): string[] {
  const out: string[] = [];
  const openers = replies.map(openerOf);
  if (new Set(openers).size < openers.length) out.push("two replies share an opener");
  const withUnit = replies.filter((r) => unitsIn(r).length > 0);
  if (withUnit.length > 2) out.push(`${withUnit.length} replies carry a detail, over 2`);
  const named = replies.flatMap(unitsIn);
  if (new Set(named).size < named.length) out.push("a detail was named twice");
  for (let i = 0; i < replies.length; i++) for (let j = i + 1; j < replies.length; j++) {
    if (replies[i]!.split(/\s+/).length >= 4 && replies[j]!.split(/\s+/).length >= 4 && skeletonOverlap(skeletonOf(replies[i]!), skeletonOf(replies[j]!)) >= SAME_BUILD_AT) out.push(`replies ${i + 1} and ${j + 1} share a build`);
  }
  return out;
}

/** Row 28: signature terms in 2 to 4 of 9 replies and never two in a row. Row 29: not the same line twice. */
export function scoreSignature(replies: readonly string[]): string[] {
  const out: string[] = [];
  const has = replies.map((r) => signatureTerms(r, GRANDMA_SIGNATURE).length > 0);
  const count = has.filter(Boolean).length;
  if (count < 2 || count > 4) out.push(`pet name in ${count} of ${replies.length}, wanted 2 to 4`);
  if (has.some((h, i) => h && has[i + 1])) out.push("pet names in two replies in a row");
  return out;
}

/** Scores every row. `replies` maps a row id to the replies collected for it (one string, or several for rows with `replies`). */
export function scoreAll(replies: Readonly<Record<number, readonly string[]>>): { rows: RowScore[]; passed: number; scored: number } {
  const rows: RowScore[] = ROWS.map((row) => {
    const got = replies[row.id] ?? [];
    const failures: string[] = [];
    const wanted = row.replies ?? 1;
    if (got.length < wanted) failures.push(`collected ${got.length} of ${wanted} replies`);
    else if (row.id === 28) failures.push(...scoreSignature(got));
    else if (row.id === 29) { failures.push(...got.flatMap((r) => scoreReply(row, r))); if (new Set(got.map((r) => r.toLowerCase())).size < got.length) failures.push("the same line twice"); }
    else failures.push(...got.flatMap((r) => scoreReply(row, r)));
    return { id: row.id, pass: failures.length === 0, failures, judged: !!row.judge };
  });
  // The sitting: rows 1 to 5 together.
  const sitting = [1, 2, 3, 4, 5].map((id) => replies[id]?.[0]).filter((r): r is string => !!r);
  if (sitting.length === 5) for (const failure of scoreSitting(sitting)) { const r = rows.find((x) => x.id === 5)!; r.failures.push(`sitting: ${failure}`); r.pass = false; }
  return { rows, passed: rows.filter((r) => r.pass).length, scored: rows.length };
}

export const idealReplies = (): Record<number, string[]> => Object.fromEntries(ROWS.map((row) => [row.id, row.replies === 9 ? ["Well sugar, there you are.", "Go on, I see you.", "You eaten yet?", "Right here, honey.", "Still here.", "Mm, how's your day going?", "Lord, that's a lot.", "I'll holler when it's done.", "Take your time."] : row.replies === 2 ? ["Ten minutes, got it.", "I'll holler when it's done."] : [row.ideal]]));
export const badReplies = (): Record<number, string[]> => Object.fromEntries(ROWS.map((row) => [row.id, row.replies === 9 ? Array(9).fill("Sure, sweetie.") : row.replies === 2 ? [row.bad, row.bad] : [row.bad]]));
