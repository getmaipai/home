// MAIL-ANALYZE-05: the seam behind the mail tool's analyze and organize actions.
// Composes the sweep, the unsubscribe plan and the organize plan into one report
// plus one approved apply. Report text uses only counts and plan sizes, so no
// mail text (subject, sender, snippet, link) ever reaches the model.
import { approvedItems, type PlanApproval } from "./mailPlan";
import {
  planOrganize,
  applyOrganizePlan,
  suggestContacts,
  type OrganizeAdapter,
  type OrganizeItem,
  type OrganizeSuggestion,
} from "./mailOrganizeApply";
import {
  planUnsubscribe,
  applyUnsubscribePlan,
  type UnsubscribeCandidate,
  type UnsubscribeDeps,
  type UnsubscribePlan,
} from "./mailUnsubscribe";
import { runSweep, type Classified, type HeaderRecord, type HeaderSource, type SweepContext, type WeakSignal } from "./mailAnalyzeSweep";
import { parseAuthResults } from "./mailSignals";
import type { RunTaint } from "./taint";

/** Background mailbox sweeps stay off; per the integrations design note 4.4
 * ("Background runs: none in v1") background work is allowed only as the read-only brief
 * (briefReadonly.ts), mail triggers (mailTrigger.ts) and approved local rules, none scheduled yet. */
export const MAIL_BACKGROUND_ENABLED = false as boolean;

/** Scheduler entry point for periodic mailbox sweeps. While the flag is off it
 * returns { status: "disabled" } without touching the mailbox; a future
 * scheduler would run analyzeMailbox when the flag is on. */
export async function runScheduledMailSweep(source: HeaderSource): Promise<{ status: "disabled" }> {
  if (!MAIL_BACKGROUND_ENABLED) return { status: "disabled" };
  void source;
  throw new Error("background mail sweeps are not allowed yet");
}

/** A contact or VIP tip from reply counts. */
export type ContactSuggestion = ReturnType<typeof suggestContacts>[number];

/** Shape returned by planOrganize. */
type OrganizePlan = ReturnType<typeof planOrganize>;

/** Everything one analysis run produces: classifications, plans and a safe digest. */
export interface AnalyzeReport {
  results: Classified[];
  cursor: string | null;
  done: boolean;
  taint: RunTaint;
  /** Messages per category. */
  counts: Record<string, number>;
  plans: {
    unsubscribe: UnsubscribePlan;
    organize: OrganizePlan;
    contacts: ContactSuggestion[];
  };
  /** Short plain digest made only from counts and plan sizes; never contains mail text. */
  text: string;
}

/** Input for one analyze run. */
export interface AnalyzeMailboxOptions {
  source: HeaderSource;
  ctx: SweepContext;
  maxPerRun: number;
  maxBodies: number;
  cursor: string | null;
  trashFolder: string;
  senders: { address: string; name?: string; replies: number; inContacts: boolean }[];
  weakSignals?: WeakSignal[];
}

/** Friendly plural nouns per category, for the digest only. */
const CATEGORY_NOUNS: Record<string, string> = {
  scam: "scams",
  promo: "newsletters",
  receipt: "receipts",
  travel: "trips",
  bill: "bills",
  social: "social notices",
  personal: "personal messages",
  vip: "VIP",
  other: "other",
};

/** One count as "N noun", singular when the count is 1. */
function countPhrase(count: number, noun: string): string {
  const singular = count === 1 && noun.endsWith("s") ? noun.slice(0, -1) : noun;
  return `${count} ${singular}`;
}

/** Analyze one capped batch: sweep, then build the three plans and a plain digest. */
export async function analyzeMailbox(options: AnalyzeMailboxOptions): Promise<AnalyzeReport> {
  const remembered = new Map<string, HeaderRecord>();
  const wrapped: HeaderSource = {
    page: async (cursor, limit) => {
      const page = await options.source.page(cursor, limit);
      for (const rec of page.records) remembered.set(rec.id, rec);
      return page;
    },
    readBody: (id) => options.source.readBody(id),
  };
  const sweep = await runSweep({
    source: wrapped,
    ctx: options.ctx,
    maxPerRun: options.maxPerRun,
    maxBodies: options.maxBodies,
    cursor: options.cursor,
    weakSignals: options.weakSignals,
  });

  // Unsubscribe candidates: every scam, promo or social message, headers from the remembered record.
  const candidates: UnsubscribeCandidate[] = [];
  for (const classified of sweep.results) {
    if (classified.category !== "scam" && classified.category !== "promo" && classified.category !== "social") continue;
    const rec = remembered.get(classified.id);
    if (!rec) continue;
    candidates.push({
      id: classified.id,
      address: rec.address ?? "",
      category: classified.category,
      listUnsubscribe: rec.headers.listUnsubscribe,
      listUnsubscribePost: rec.headers.listUnsubscribePost,
      dkim: parseAuthResults(rec.headers.authResults).dkim,
    });
  }
  const unsubscribe = planUnsubscribe(candidates);

  // Organize suggestions: trash scams, move unsubscribable newsletters, flag VIPs. Nothing else.
  const scamIds: string[] = [];
  const scamReasons: string[] = [];
  const promoIds: string[] = [];
  const vipIds: string[] = [];
  for (const classified of sweep.results) {
    if (classified.category === "scam") {
      scamIds.push(classified.id);
      for (const reason of classified.reasons) if (!scamReasons.includes(reason)) scamReasons.push(reason);
    } else if (classified.category === "promo" && classified.unsubscribable) {
      promoIds.push(classified.id);
    } else if (classified.category === "vip") {
      vipIds.push(classified.id);
    }
  }
  const suggestions: OrganizeSuggestion[] = [];
  if (scamIds.length > 0) suggestions.push({ kind: "trash", messageIds: scamIds, why: `scam: ${scamReasons.join(", ")}` });
  if (promoIds.length > 0) suggestions.push({ kind: "move", messageIds: promoIds, to: "Promotions", why: "newsletters you can unsubscribe from" });
  if (vipIds.length > 0) suggestions.push({ kind: "flag", messageIds: vipIds, flag: "\\Flagged", why: "from someone you write to often" });
  const organize = planOrganize(suggestions, { trashFolder: options.trashFolder });

  const contacts = suggestContacts(options.senders);

  const counts: Record<string, number> = {};
  for (const classified of sweep.results) counts[classified.category] = (counts[classified.category] ?? 0) + 1;

  // Digest uses counts and plan sizes only, so it can carry no mail text.
  const total = sweep.results.length;
  const parts = Object.entries(counts).map(([category, count]) => countPhrase(count, CATEGORY_NOUNS[category] ?? category));
  const changes = organize.items.length + unsubscribe.items.length;
  const text = `Looked at ${total} messages${parts.length > 0 ? `: ${parts.join(", ")}` : ""}. ${changes} changes are ready for your yes.`;

  return {
    results: sweep.results,
    cursor: sweep.cursor,
    done: sweep.done,
    taint: sweep.taint,
    counts,
    plans: { unsubscribe, organize, contacts },
    text,
  };
}

/** Input for the approved apply. Approvals are only an argument; nothing in the report can produce one. */
export interface ApplyAnalyzePlansInput {
  personId: string;
  actionId: string;
  batchId: string;
  taint: RunTaint;
  account: string;
  report: AnalyzeReport;
  approvals: { organize?: PlanApproval; unsubscribe?: PlanApproval };
  adapter: OrganizeAdapter;
  unsubscribeDeps: UnsubscribeDeps;
  batchSize?: number;
}

/** Result of the approved apply; null when that plan had no approval. */
export interface ApplyAnalyzePlansResult {
  organize: { entryIds: string[]; applied: number; skipped: { id: string; reason: string }[] } | null;
  unsubscribe: { done: string[]; refused: { id: string; reason: string }[] } | null;
}

/** Check both approval hashes first, so a stale hash throws before any write or request,
 * then run the organized moves and the unsubscribes that were approved. */
export async function applyAnalyzePlans(input: ApplyAnalyzePlansInput): Promise<ApplyAnalyzePlansResult> {
  // Hash checks come first: a stale unsubscribe approval blocks the moves too.
  const approvedOrganize = input.approvals.organize
    ? approvedItems<OrganizeItem>("organize", input.report.plans.organize.items, input.approvals.organize)
    : null;
  const approvedUnsubscribe = input.approvals.unsubscribe
    ? approvedItems("unsubscribe", input.report.plans.unsubscribe.items, input.approvals.unsubscribe)
    : null;

  const organize =
    approvedOrganize && input.approvals.organize
      ? await applyOrganizePlan({
          personId: input.personId,
          actionId: input.actionId,
          batchId: input.batchId,
          taint: input.taint,
          account: input.account,
          plan: input.report.plans.organize,
          approval: input.approvals.organize,
          adapter: input.adapter,
          batchSize: input.batchSize,
        })
      : null;

  const unsubscribe =
    approvedUnsubscribe && input.approvals.unsubscribe
      ? await applyUnsubscribePlan(input.report.plans.unsubscribe, input.approvals.unsubscribe, input.unsubscribeDeps)
      : null;

  return { organize, unsubscribe };
}
