/** MAIL-SEND-01b part 2: the mail draft/send policy and orchestration on top of the MailSession seam.
 * Pure policy plus one write path: recipient grounding, a once-only send ledger, the intent table,
 * the brake decision, the approval card text and Undo. Audit and undo rows never carry arguments,
 * addresses, subject or body (rule 6a), and nothing here writes the approvals table: the next slice
 * wires this into the chat tool. */

import { guardOutboundText, SENSITIVE_REFUSED_REASON } from "@/lib/sensitiveGuard";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mailSendIntents, people, toolUndo } from "@/db/schema";
import { brakeFor, type BrakeMode } from "@/lib/toolBrake";
import { plainRuleDecision, type PlainRule } from "@/lib/plainRuleDecision";
import { recordToolAudit, recordToolIntent, recordToolResult } from "@/lib/toolAudit";
import { purgeExpiredUndo, recordUndo } from "@/lib/toolUndo";
import { runTaint, type RunTaint } from "./taint";
import { CANNOT_UNDO_LABEL } from "./changeJournal";
import { checkAddress, MailError, type MailFailureKind, type MailSession, type SendIntentStore } from "./mailSession";
import type { LinkedAccountWire } from "./store";
import { sharedKeyFor } from "./runMemory";

const MINOR_ROLES = new Set(["child", "teen"]);

/** Per run object: at most this many mail writes (drafts or sends) for one question. */
// One initial draft, two revisions, then one final send in a single assistant turn.
export const MAIL_WRITE_BUDGET = 4;
/** One send takes at most this many recipients; more than that is refused before any prompt. */
export const MAIL_MAX_RECIPIENTS = 5;

const writeBudgets = new WeakMap<object, { used: number }>();
type OwnedDraft = { draftId: string; undoId: string; to: string[]; subject: string; body: string };
const ownedDrafts = new WeakMap<object, Map<string, OwnedDraft[]>>();
/** The drafts a new one replaces: same recipients and the same subject or body, plus the latest to those recipients when the
 * caller says it revises it. Anything else is another draft, and Home never removes it. */
function replacedDrafts(kept: readonly OwnedDraft[], next: { to: string[]; subject: string; body: string; revises?: boolean }): OwnedDraft[] {
  const latest = next.revises === true ? [...kept].reverse().find((draft) => sameRecipients(draft.to, next.to)) : undefined;
  return kept.filter((draft) => draft === latest || isRevisionOf(draft, next));
}
function sameRecipients(a: string[], b: string[]): boolean {
  const key = (to: string[]) => to.map((address) => address.toLowerCase()).sort().join("\n");
  return key(a) === key(b);
}
function isRevisionOf(draft: OwnedDraft, next: { to: string[]; subject: string; body: string }): boolean {
  return sameRecipients(draft.to, next.to) && (draft.subject.trim().toLowerCase() === next.subject.trim().toLowerCase() || draft.body.trim() === next.body.trim());
}
function ownedDraftMap(run: object): Map<string, OwnedDraft[]> {
  const key = sharedKeyFor(run);
  let drafts = ownedDrafts.get(key);
  if (!drafts) { drafts = new Map(); ownedDrafts.set(key, drafts); }
  return drafts;
}

/** This run's write counter, created on first use; keyed by the run object itself, like mailBudgetFor. */
export function mailWriteBudgetFor(run: object): { used: number } {
  let used = writeBudgets.get(run);
  if (used === undefined) { used = { used: 0 }; writeBudgets.set(run, used); }
  return used;
}

const parkedCounts = new WeakMap<object, { n: number }>();

/** How many writes this run has already parked at a card; counts against the same budget as completed writes. */
export function parkedFor(run: object): { n: number } {
  let parked = parkedCounts.get(run);
  if (parked === undefined) { parked = { n: 0 }; parkedCounts.set(run, parked); }
  return parked;
}

/** A whole address inside typed words: not preceded or followed by an address character. */
function groundedIn(text: string, addressLower: string): boolean {
  const pattern = new RegExp(`(?<![A-Za-z0-9._%+-])${escapeRegex(addressLower)}(?![A-Za-z0-9._%+-])`, "i");
  return pattern.test(text);
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface ResolveRecipientsInput {
  to?: readonly string[];
  replyTo?: string;
  /** The bare address read from that message's envelope by the caller; required for a reply. */
  replyAddress?: string;
  /** Only the words the person typed this turn. Mail text never grounds an address. */
  typedTexts: readonly string[];
}

export type ResolveRecipientsResult =
  | { ok: true; to: string[]; viaReply: boolean }
  | { ok: false; reason: "no_recipient" | "ungrounded" | "bad_address" | "too_many" | "unknown_reply" };

/** Who the mail goes to. A reply uses the envelope address the caller read; a new mail takes 1 to 5 addresses,
 * each a bare address the person actually typed. An invented address, or one only seen in mail text, is ungrounded. */
export function resolveRecipients(i: ResolveRecipientsInput): ResolveRecipientsResult {
  if (i.replyTo !== undefined) {
    const reply = i.replyAddress;
    if (reply === undefined || reply === "") return { ok: false, reason: "unknown_reply" };
    if (i.to !== undefined && (i.to.length !== 1 || i.to[0]!.toLowerCase() !== reply.toLowerCase())) {
      return { ok: false, reason: "unknown_reply" };
    }
    return { ok: true, to: [reply], viaReply: true };
  }
  const list = i.to ?? [];
  if (list.length === 0) return { ok: false, reason: "no_recipient" };
  if (list.length > MAIL_MAX_RECIPIENTS) return { ok: false, reason: "too_many" };
  const checked = list.map((addr) => {
    try {
      return checkAddress(addr);
    } catch (err) {
      if (err instanceof MailError) return null;
      throw err;
    }
  });
  if (checked.some((addr) => addr === null)) return { ok: false, reason: "bad_address" };
  const seen = new Set<string>();
  const to: string[] = [];
  for (const addr of checked as string[]) {
    const lower = addr.toLowerCase();
    if (seen.has(lower)) continue;
    // Rule: the address must appear in what the person typed, as a whole address.
    if (!i.typedTexts.some((text) => groundedIn(text, lower))) return { ok: false, reason: "ungrounded" };
    seen.add(lower);
    to.push(addr);
  }
  if (to.length === 0) return { ok: false, reason: "no_recipient" };
  if (to.length > MAIL_MAX_RECIPIENTS) return { ok: false, reason: "too_many" };
  return { ok: true, to, viaReply: false };
}

/** Stable fingerprint of one outgoing mail: `to` lowercased and sorted, so the same mail always hashes alike. */
export function sendArgsHash(a: { account: string; to: readonly string[]; subject: string; body: string }): string {
  const payload = JSON.stringify({
    account: a.account,
    to: [...a.to].map((addr) => addr.toLowerCase()).sort(),
    subject: a.subject,
    body: a.body,
  });
  return createHash("sha256").update(payload).digest("hex");
}

/** How long a parked send stays claimable: after that the person's yes has gone stale. */
const SEND_LEDGER_TTL_MS = 30 * 60_000;

interface LedgerEntry { expiresAt: number; claimed: boolean; }
const sendLedger = new Map<string, LedgerEntry>();

/** Park one exact outgoing mail so its approval can be claimed exactly once. */
export function parkSend(hash: string, now = Date.now()): void {
  sendLedger.set(hash, { expiresAt: now + SEND_LEDGER_TTL_MS, claimed: false });
}

/** True only for a parked, unexpired, never-claimed hash; claiming marks it spent. Everything else is false. */
export function claimSend(hash: string, now = Date.now()): boolean {
  const entry = sendLedger.get(hash);
  if (entry === undefined || entry.claimed || entry.expiresAt <= now) return false;
  entry.claimed = true;
  return true;
}

export function resetSendLedger(): void {
  sendLedger.clear();
}

/** True when this person has never actually mailed this address: no "sent" or "unknown" intent row names it. */
export function isFirstTimeCorrespondent(personId: string, address: string): boolean {
  const lower = address.toLowerCase();
  const rows = db.select({ toJson: mailSendIntents.toJson, outcome: mailSendIntents.outcome }).from(mailSendIntents)
    .where(eq(mailSendIntents.personId, personId)).all();
  return !rows.some((row) => {
    if (row.outcome !== "sent" && row.outcome !== "unknown") return false;
    let addresses: unknown;
    try {
      addresses = JSON.parse(row.toJson);
    } catch {
      return false;
    }
    return Array.isArray(addresses) && addresses.some((addr) => typeof addr === "string" && addr.toLowerCase() === lower);
  });
}

/** The intent store for one linked account: the row exists before the transport runs, so a crash mid-send leaves
 * an unsettled row. Only bare addresses are stored: no subject, no body (rule 6a). */
export function createSendIntentStore(personId: string, accountId: string): SendIntentStore {
  return {
    async begin(intent) {
      await db.insert(mailSendIntents).values({
        id: intent.id === "" ? randomUUID() : intent.id,
        personId,
        accountId,
        messageId: intent.messageId,
        toJson: JSON.stringify(intent.to),
        startedAt: intent.startedAt,
        outcome: null,
        settledAt: null,
      }).run();
    },
    async settle(id, outcome) {
      await db.update(mailSendIntents).set({ outcome, settledAt: new Date().toISOString() }).where(eq(mailSendIntents.id, id)).run();
    },
  };
}

export type MailAction = "draft" | "send";
export type MailEffect = "write_own" | "send";

export interface DecideMailWriteInput {
  action: MailAction;
  actor: { id: string; role: string; band: "child" | "teen" | "adult" };
  context: readonly { source: string }[];
  conversationTaint?: RunTaint;
  mode: BrakeMode;
  sendAccountId?: string;
  readAccountId?: string;
  plainRules?: readonly PlainRule[];
}

export interface DecideMailWriteResult {
  decision: "do" | "ask" | "never";
  effect: MailEffect;
  reason?: string;
  /** Both taint bits set and the send account differs from the account that was read: only changes the card. */
  crossAccount: boolean;
}

/** Sending is never automatic: a minor is refused outright, every other speaker gets a card whatever the mode or taint.
 * Drafting follows the calendar own-write path: the remind brake decides, and a minor never drafts. */
export function decideMailWrite(i: DecideMailWriteInput): DecideMailWriteResult {
  const taint = runTaint(i.context, i.conversationTaint);
  const crossAccount = taint.untrusted && taint.private
    && (i.readAccountId === undefined || i.readAccountId !== i.sendAccountId);
  const minor = MINOR_ROLES.has(i.actor.band) || MINOR_ROLES.has(i.actor.role);
  if (i.action === "send") {
    if (minor) return { decision: "never", effect: "send", reason: "parent_required", crossAccount };
    if (plainRuleDecision(i.plainRules ?? [], "send_message") === "block") return { decision: "never", effect: "send", reason: "mode_never", crossAccount };
    return { decision: "ask", effect: "send", reason: "confirmation_required", crossAccount };
  }
  if (minor) return { decision: "never", effect: "write_own", reason: "parent_required", crossAccount };
  const written = plainRuleDecision(i.plainRules ?? [], "change");
  if (written === "block") return { decision: "never", effect: "write_own", reason: "mode_never", crossAccount };
  const brake = brakeFor({
    tool: "remind",
    action: "add",
    args: {},
    actor: i.actor,
    tainted: taint.untrusted,
    mode: written === "ask" ? "ask" : i.mode,
  });
  return { decision: brake.decision, effect: "write_own", ...(brake.reason !== undefined ? { reason: brake.reason } : {}), crossAccount };
}

/** What the approval card shows: the account, the recipients, a first-time warning per new address,
 * the cross-account line, the subject and the ENTIRE body. Never shortened, never summarized. */
export function mailCardPrompt(i: {
  account: string;
  to: readonly string[];
  subject: string;
  body: string;
  firstTime: readonly string[];
  crossAccount: boolean;
  /** "draft" asks to save a draft and drops the cross-account line; default "send", byte-identical to before. */
  action?: MailAction;
  /** SENSITIVE-02: names the kind of number the text carries, never the value. */
  sensitive?: string;
}): string {
  const action = i.action ?? "send";
  const head = action === "draft" ? `Save this draft in ${i.account}?` : `Send this email from ${i.account}?`;
  const lines = [head];
  // A sent mail has left the account: no restore recipe can call it back, so the card says so up front.
  if (action === "send") lines.push(`Sent mail ${CANNOT_UNDO_LABEL}.`);
  lines.push(`To: ${i.to.join(", ")}`);
  for (const address of i.firstTime) lines.push(`First email to: ${address}`);
  if (i.crossAccount && action !== "draft") lines.push("This is a different account than the one I read.");
  if (i.sensitive) lines.push(i.sensitive);
  lines.push(`Subject: ${i.subject}`, "");
  return `${lines.join("\n")}\n${i.body}`;
}

/** MAIL-SEND-ALLOWLIST-01: parse the person's send allowlist setting into entries.
 * Accepts a string split on newlines and commas, or an array of strings. Lowercased,
 * trimmed, deduplicated in first-seen order. Keeps full addresses (exactly one "@"
 * with a dot after it) and domain entries stored as "@domain"; drops everything else. */
export function parseSendAllowlist(raw: unknown): string[] {
  const items = typeof raw === "string" ? raw.split(/[\n,]+/) : Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const entry = item.trim().toLowerCase();
    if (entry === "") continue;
    let kept: string | null = null;
    if (entry.startsWith("@")) {
      if (isDomainEntry(entry.slice(1))) kept = entry;
    } else if (entry.includes("@")) {
      const [local, domain] = entry.split("@");
      if (entry.indexOf("@") === entry.lastIndexOf("@") && local !== undefined && domain !== undefined
        && /^[A-Za-z0-9._%+-]+$/.test(local) && isDomainEntry(domain)) kept = entry;
    } else if (isDomainEntry(entry)) kept = `@${entry}`;
    if (kept !== null && !seen.has(kept)) { seen.add(kept); out.push(kept); }
  }
  return out;
}

/** A bare domain for an allowlist entry: dots allowed, no spaces or symbols, at least one dot. */
function isDomainEntry(value: string): boolean {
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(value);
}

/** True when this recipient passes the allowlist: an empty list allows everyone, a full
 * address matches exactly (case-insensitive), a "@domain" entry matches only that exact domain, never a subdomain. */
export function isAllowedRecipient(address: string, list: readonly string[]): boolean {
  if (list.length === 0) return true;
  const lower = address.trim().toLowerCase();
  const at = lower.indexOf("@");
  const domain = at === -1 ? "" : lower.slice(at + 1);
  return list.some((entry) => entry.startsWith("@") ? entry.slice(1) === domain : entry === lower);
}

export type PlanMailWriteInput = {
  args: Record<string, unknown>;
  typedTexts: readonly string[];
  replyAddressOf: (id: string) => string | undefined;
  actor: { id: string; role: string; band: "child" | "teen" | "adult" };
  context: readonly { source: string }[];
  conversationTaint?: RunTaint;
  /** The person's active accounts carrying verb "mail_send". */
  accounts: readonly LinkedAccountWire[];
  readAccountId?: string;
  resumedYes: boolean;
  run: object;
  mode: BrakeMode;
  /** MAIL-SEND-ALLOWLIST-01: this person's parsed send allowlist; empty or absent means no extra limit. */
  sendAllowlist?: readonly string[];
};

export type PlanMailWriteResult =
  | { kind: "refuse"; reason: "bad_args" | "no_account" | "budget" | "no_recipient" | "ungrounded" | "bad_address" | "too_many" | "unknown_reply" | "not_allowed"; arg?: string }
  | { kind: "never"; reason: string }
  | { kind: "allow"; args: Record<string, unknown> }
  | { kind: "ask"; prompt: string; args: Record<string, unknown> };

/** One gate for a draft or send before anything touches the session: shape, account, budget, recipient grounding,
 * the brake decision, then either allow, a parked ask (card text plus rewritten args) or never. A resumed "yes"
 * skips the checks because the card already showed these exact args; the tool claims the once-only hash. */
export function planMailWrite(i: PlanMailWriteInput): PlanMailWriteResult {
  const raw = i.args;
  const action = raw.action;
  const subject = raw.subject;
  const body = raw.body;
  const toListOk = raw.to === undefined || (Array.isArray(raw.to) && raw.to.every((item) => typeof item === "string"));
  const replyOk = raw.reply_to === undefined || typeof raw.reply_to === "string";
  if (action !== "draft" && action !== "send") return { kind: "refuse", reason: "bad_args" };
  if (typeof subject !== "string" || subject.length < 1 || subject.length > 120) return { kind: "refuse", reason: "bad_args" };
  if (typeof body !== "string" || body.length < 1 || body.length > 4000) return { kind: "refuse", reason: "bad_args" };
  if (!toListOk || !replyOk) return { kind: "refuse", reason: "bad_args" };
  const sendable = i.accounts.filter((item) => item.status === "active" && item.verbs.includes("mail_send"));
  if (sendable.length === 0) return { kind: "refuse", reason: "no_account" };
  const named = typeof raw.account === "string" ? sendable.find((item) => item.id === raw.account) : undefined;
  const account = named ?? sendable[0]!;
  if (mailWriteBudgetFor(i.run).used + parkedFor(i.run).n >= MAIL_WRITE_BUDGET) return { kind: "refuse", reason: "budget" };
  // Resumed yes: the args were rewritten and shown at the card already; claim happens in the tool.
  if (i.resumedYes) return { kind: "allow", args: raw };
  const resolved = resolveRecipients({
    ...(raw.to === undefined ? {} : { to: raw.to as string[] }),
    ...(raw.reply_to === undefined ? {} : { replyTo: raw.reply_to as string }),
    ...(raw.reply_to === undefined ? {} : { replyAddress: i.replyAddressOf(raw.reply_to as string) }),
    typedTexts: i.typedTexts,
  });
  if (!resolved.ok) return { kind: "refuse", reason: resolved.reason, arg: "to" };
  // MAIL-SEND-ALLOWLIST-01: a send to anyone off the list is refused here, before the card exists: nothing parked, nothing counted.
  const allowlist = i.sendAllowlist ?? [];
  if (action === "send" && allowlist.length > 0 && resolved.to.some((addr) => !isAllowedRecipient(addr, allowlist))) {
    return { kind: "refuse", reason: "not_allowed", arg: "to" };
  }
  const decided = decideMailWrite({
    action,
    actor: i.actor,
    context: i.context,
    ...(i.conversationTaint === undefined ? {} : { conversationTaint: i.conversationTaint }),
    mode: i.mode,
    sendAccountId: account.id,
    ...(i.readAccountId === undefined ? {} : { readAccountId: i.readAccountId }),
  });
  if (decided.decision === "never") return { kind: "never", reason: decided.reason ?? "parent_required" };
  // SENSITIVE-02: a card, bank or ID number in the text is refused on a tainted turn and otherwise always asks, draft or send.
  const sensitive = guardOutboundText({ text: `${subject}\n${body}`, tainted: runTaint(i.context, i.conversationTaint).untrusted });
  if (sensitive.decision === "never") return { kind: "never", reason: SENSITIVE_REFUSED_REASON };
  const rewritten: Record<string, unknown> = { action, account: account.id, to: resolved.to, subject, body, ...(action === "draft" && raw.revises === true ? { revises: true } : {}) };
  if (action === "draft" && decided.decision === "do" && sensitive.decision === "pass") return { kind: "allow", args: rewritten };
  parkedFor(i.run).n += 1;
  if (action === "send") parkSend(sendArgsHash({ account: account.id, to: resolved.to, subject, body }));
  const prompt = mailCardPrompt({
    account: account.label ?? account.account,
    to: resolved.to,
    subject,
    body,
    firstTime: resolved.to.filter((addr) => isFirstTimeCorrespondent(i.actor.id, addr)),
    crossAccount: decided.crossAccount,
    action,
    ...(sensitive.decision === "ask" ? { sensitive: sensitive.line } : {}),
  });
  return { kind: "ask", prompt, args: rewritten };
}

export type PerformMailWriteInput = {
  session: MailSession;
  action: MailAction;
  personId: string;
  band: string;
  turnId?: string;
  stepId: string;
  accountId: string;
  to: string[];
  subject: string;
  body: string;
  /** The model says this draft replaces the one it just saved. */
  revises?: boolean;
  decision: "do" | "ask" | "never";
  approved?: boolean;
  claimedHash?: string;
  temporary?: boolean;
  run?: object;
};

export type PerformMailWriteOutcome =
  | { status: "never" }
  | { status: "needs_approval" }
  | { status: "refused"; reason: "already_used" }
  | { status: "sent"; messageId: string; sentCopy: string; recovery?: string }
  | { status: "unknown" }
  | { status: "failed"; kind: MailFailureKind }
  | { status: "drafted"; draftId: string; undoId: string; recovery?: string };

/** One write path for both actions. A send that needs a card never touches the session, an approved send claims
 * its hash and calls the transport exactly once, and an unclear failure is reported as "unknown" without a resend. */
export async function performMailWrite(i: PerformMailWriteInput): Promise<PerformMailWriteOutcome> {
  const audit = (d: "never" | "ask" | "answered_yes") => recordToolAudit({ personId: i.personId, tool: "mail", action: i.action, decision: d, band: i.band, count: 1, temporary: i.temporary });
  if (i.decision === "never") {
    audit("never");
    return { status: "never" };
  }
  if (i.decision === "ask" && i.approved !== true) {
    audit("ask");
    return { status: "needs_approval" };
  }
  if (i.action === "send") {
    // Approved: the exact mail must still be parked and unclaimed, so one yes can never send twice.
    if (i.claimedHash === undefined || !claimSend(i.claimedHash)) {
      return { status: "refused", reason: "already_used" };
    }
    audit("answered_yes");
    recordToolIntent({ personId: i.personId, tool: "mail", stepId: i.stepId, band: i.band });
    let result: Awaited<ReturnType<MailSession["send"]>>;
    try {
      result = await i.session.send({ to: i.to, subject: i.subject, text: i.body });
    } catch (err) {
      recordToolResult({ personId: i.personId, tool: "mail", stepId: i.stepId, band: i.band });
      if (err instanceof MailError) {
        if (err.kind === "unknown_outcome") return { status: "unknown" };
        return { status: "failed", kind: err.kind };
      }
      return { status: "failed", kind: "failed" };
    }
    recordToolResult({ personId: i.personId, tool: "mail", stepId: i.stepId, band: i.band });
    const drafts = i.run ? ownedDraftMap(i.run) : undefined;
    const ownershipKey = `${i.personId}\u0000${i.accountId}`;
    let kept = drafts?.get(ownershipKey) ?? [];
    let recovery: string | undefined;
    for (const owned of kept.filter((draft) => isRevisionOf(draft, i))) {
      try {
        await i.session.deleteDraft(owned.draftId);
        kept = kept.filter((draft) => draft !== owned);
      } catch {
        recovery = "The email was sent, but Home could not remove its saved draft. The draft remains in Drafts; delete it there.";
      }
    }
    drafts?.set(ownershipKey, kept);
    return { status: "sent", messageId: result.messageId, sentCopy: result.sentCopy, ...(recovery ? { recovery } : {}) };
  }
  recordToolIntent({ personId: i.personId, tool: "mail", stepId: i.stepId, band: i.band });
  let saved: { draftId: string };
  try {
    saved = await i.session.saveDraft({ to: i.to, subject: i.subject, text: i.body });
  } catch (err) {
    recordToolResult({ personId: i.personId, tool: "mail", stepId: i.stepId, band: i.band });
    if (err instanceof MailError) return { status: "failed", kind: err.kind };
    return { status: "failed", kind: "failed" };
  }
  recordToolResult({ personId: i.personId, tool: "mail", stepId: i.stepId, band: i.band });
  const receipt = recordUndo({
    personId: i.personId,
    turnId: i.turnId,
    tool: "mail",
    action: "draft",
    inverse: { kind: "mail_draft_undo", accountId: i.accountId, draftId: saved.draftId },
  });
  const drafts = i.run ? ownedDraftMap(i.run) : undefined;
  const ownershipKey = `${i.personId}\u0000${i.accountId}`;
  let kept = drafts?.get(ownershipKey) ?? [];
  let recovery: string | undefined;
  for (const previous of replacedDrafts(kept, i)) {
    try {
      await i.session.deleteDraft(previous.draftId);
    } catch {
      recovery = "The new draft was saved, but the earlier Home draft could not be removed. Both drafts remain in Drafts; keep the newer one and delete the earlier one there.";
    }
    kept = kept.filter((draft) => draft !== previous);
  }
  drafts?.set(ownershipKey, [...kept, { draftId: saved.draftId, undoId: receipt.id, to: [...i.to], subject: i.subject, body: i.body }]);
  return { status: "drafted", draftId: saved.draftId, undoId: receipt.id, ...(recovery ? { recovery } : {}) };
}

export type MailUndoResult = { ok: true } | { ok: false; status: 404 | 409; error: string };

/** Runs a draft Undo row this person owns: the same claim checks as undoCalendar, then session.deleteDraft. */
export async function undoMailDraft(i: { session: MailSession; personId: string; undoId: string; now?: Date }): Promise<MailUndoResult> {
  const now = i.now ?? new Date();
  purgeExpiredUndo(now);
  const row = db.select().from(toolUndo).where(eq(toolUndo.id, i.undoId)).get();
  if (!row || row.personId !== i.personId) return { ok: false, status: 404, error: "no such undo" };
  if (row.usedAt || Date.parse(row.expiresAt) <= now.getTime()) return { ok: false, status: 409, error: "undo expired or already used" };
  const claimed = db.update(toolUndo).set({ usedAt: now.toISOString() }).where(and(eq(toolUndo.id, i.undoId), isNull(toolUndo.usedAt))).returning({ id: toolUndo.id }).all();
  if (claimed.length !== 1) return { ok: false, status: 409, error: "undo expired or already used" };
  let inverse: { kind?: string; draftId?: string };
  try {
    inverse = JSON.parse(row.inverseJson) as { kind?: string; draftId?: string };
  } catch {
    return { ok: false, status: 409, error: "invalid undo" };
  }
  if (inverse.kind !== "mail_draft_undo" || typeof inverse.draftId !== "string") return { ok: false, status: 409, error: "invalid undo" };
  await i.session.deleteDraft(inverse.draftId);
  db.update(toolUndo).set({ inverseJson: JSON.stringify({ kind: "spent" }) }).where(eq(toolUndo.id, i.undoId)).run();
  const person = db.select({ role: people.role }).from(people).where(eq(people.id, i.personId)).get();
  recordToolAudit({ personId: i.personId, tool: "mail", action: row.action, decision: "undo", band: person?.role ?? "unknown" });
  return { ok: true };
}
