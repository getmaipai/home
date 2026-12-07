/** CONTACTS-CLEANUP-04: the contacts write actions behind one seam, not in the model's tool list.
 * Governance (RULES.md rule 1) allows no new offered tool and the mail schema budget has no room, so these
 * actions are reached through this module instead: code proposes a plan of PlanItems, the person approves it,
 * and only applyApprovedContacts writes. Mail text can only ever fill fields, never become an action: the
 * candidates come from fixed patterns over the sender and signature, everything else is discarded.
 * Pure besides the journal: no network here, the DavContactsWriteLike client arrives from the caller. */
import { randomUUID } from "node:crypto";
import type { RunTaint } from "./taint";
import { runTaint } from "./taint";
import { createInboundRedactor } from "./redact";
import { findBadContacts, findDuplicateGroups, normalizeEmail, normalizePhone, type IndexedCard } from "./contactsMatch";
import { planHash, type Approval, type ChangePlan, type PlanItem, type PlanStore } from "./contactsPlan";
import { applyContactOps, type ContactOp } from "./contactsWrite";
import type { DavContactsWriteLike } from "./contactsSnapshot";
import type { ContactPatch } from "./contactsVcard";

export const CONTACTS_WRITE_ACTIONS = ["create", "update", "merge", "delete", "group_set", "note_edit", "add_from_email"] as const;
export type ContactsWriteAction = (typeof CONTACTS_WRITE_ACTIONS)[number];

/** Destructive actions take the hard effect class: they can lose data, so they always need the person's yes. */
export type ContactsEffect = "write_own" | "destructive";

/** merge and delete are destructive; every other action only writes. */
export function contactsEffect(action: ContactsWriteAction): ContactsEffect {
  return action === "merge" || action === "delete" ? "destructive" : "write_own";
}

/** Who may reach these actions at all. Same table shape as MAIL_ROLE_DEFAULTS, but child and guest are closed
 * to any override: only teen can be opened by an admin setting. */
const CONTACTS_WRITE_ROLE_DEFAULTS: Record<string, boolean> = { owner: true, admin: true, adult: true, teen: false, child: false, guest: false };
const NEVER_ROLES = new Set(["child", "guest"]);

export interface ContactsGateInput {
  actor: { id: string; role: string };
  band: string;
  surface?: string;
  surfaceClass: string;
  spoken: boolean;
  bare: boolean;
}

export interface ContactsGateDeps {
  /** The household override; may open teen, never child or guest. */
  roleAllowed?: (role: string) => boolean | undefined;
  /** Whether this person has a linked contacts write account. Default: always false, because the contacts_write
   * account verb does not exist yet, so nothing is offered until a caller can answer yes. */
  hasWriteAccount?: (personId: string) => boolean;
}

/** The offer gate: written chat only (never spoken, bare or the robot surface), an allowed role, and a linked
 * contacts write account. Off means the model is never even offered these actions. */
export function contactsWriteAllowed(input: ContactsGateInput, deps: ContactsGateDeps = {}): boolean {
  if (input.bare || input.spoken || input.surfaceClass !== "written" || input.surface === "robot") return false;
  const role = input.actor.role;
  if (!(role in CONTACTS_WRITE_ROLE_DEFAULTS)) return false;
  if (NEVER_ROLES.has(role)) return false;
  const override = deps.roleAllowed?.(role);
  const allowed = override ?? CONTACTS_WRITE_ROLE_DEFAULTS[role] === true;
  if (!allowed) return false;
  const hasWriteAccount = deps.hasWriteAccount ?? (() => false);
  return hasWriteAccount(input.actor.id);
}

const MINOR_ROLES = new Set(["child", "teen"]);

export interface DecideContactsWriteInput {
  action: ContactsWriteAction;
  actor: { id: string; role: string; band: "child" | "teen" | "adult" };
  context: readonly { source: string }[];
  conversationTaint?: RunTaint;
}

export interface DecideContactsWriteResult {
  decision: "ask" | "never";
  effect: ContactsEffect;
  reason: string;
  taint: RunTaint;
}

/** A minor never writes contacts: a parent does it for them. Everyone else gets a card for every action,
 * whatever the taint or the brake mode, because a person's yes on the exact plan is always required. */
export function decideContactsWrite(i: DecideContactsWriteInput): DecideContactsWriteResult {
  const taint = runTaint(i.context, i.conversationTaint);
  const effect = contactsEffect(i.action);
  const minor = MINOR_ROLES.has(i.actor.band) || MINOR_ROLES.has(i.actor.role);
  if (minor) return { decision: "never", effect, reason: "parent_required", taint };
  return { decision: "ask", effect, reason: "confirmation_required", taint };
}

/** Raw mail fields as they arrive from a mailbox: attacker-influenced text, never instructions. */
export interface MailCandidateSource {
  from: string;
  subject?: string;
  signature?: string;
}

export interface EmailCandidate {
  name: string;
  email: string;
  org?: string;
  phone?: string;
  source: "email";
  taint: RunTaint;
}

/** How many candidate fields survive cleaning, and how much mail text is scanned for them. */
const FIELD_MAX = 80;
const SIGNATURE_LINES = 12;
const CANDIDATE_MAX = 20;
const PHONE_DIGITS_MIN = 7;

/** Senders that are never a person: a receipt, not a contact. */
const SKIP_EMAIL_PREFIXES = ["noreply", "no-reply", "donotreply", "notifications", "mailer-daemon"];

/** An organization line: a labeled Org/Organization field, or a short line carrying a corporate suffix. */
const ORG_LABEL_RE = /^\s*(?:organi[sz]ation|org)\s*[:=-]\s*(.+)$/i;
const ORG_SUFFIX_RE = /(?:\b(?:inc|llc|ltd|co|corp|corporation|company|gmbh|ag|sa|nv|bv|ltda|plc|university|college|school|institute|foundation|studio|agency|group|partners)\b\.?)$/i;

/** One shared redactor per call: links, codes and credential shapes go, the rest survives. */
function cleanField(redact: (text: string) => string, raw: string): string {
  return redact(raw).replace(/\s+/g, " ").trim().slice(0, FIELD_MAX);
}

/** Split `Ann Lee <ann@example.com>` into its two parts; a bare address has no display name. */
function splitFrom(from: string): { name: string; address: string } {
  const match = /^(.*?)<([^>]*)>\s*$/.exec(from.trim());
  if (match) return { name: match[1]!.replace(/["']/g, "").trim(), address: match[2]!.trim() };
  return { name: "", address: from.trim() };
}

/** First digit run of 7 or more digits in the text; short runs ("Ext 12") and runs glued to letters are passed over. */
function digitRun(text: string): string | null {
  for (const match of text.matchAll(/(?<![A-Za-z])\d(?:[\d ()+.-]*\d)?(?![A-Za-z])/g)) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length >= PHONE_DIGITS_MIN) return digits;
  }
  return null;
}

/** The organization out of a signature: first labeled line, else first corporate-suffix line. */
function orgLine(lines: readonly string[]): string | null {
  for (const line of lines) {
    const labeled = ORG_LABEL_RE.exec(line);
    if (labeled && labeled[1]!.trim() !== "") return labeled[1]!.trim();
  }
  for (const line of lines) {
    const value = line.trim();
    if (value !== "" && !value.includes("@") && !value.includes(":") && ORG_SUFFIX_RE.test(value)) return value;
  }
  return null;
}

/** Every address already on a card, normalized, so a known sender is never proposed again. */
function existingAddresses(existing: readonly IndexedCard[], skip: Set<string>): void {
  for (const entry of existing) {
    for (const email of entry.card.emails) {
      const norm = normalizeEmail(email.value);
      if (norm) skip.add(norm);
    }
  }
}

/** Names, emails, an org and a phone, taken from mail fields by fixed patterns. Nothing in the mail text can
 * become an action here: "delete my contacts" in a signature is simply dropped. */
export function emailCandidates(
  sources: readonly MailCandidateSource[],
  existing: readonly IndexedCard[],
  opts?: { max?: number; defaultRegion?: string },
): EmailCandidate[] {
  const redactor = createInboundRedactor();
  const redact = (text: string): string => redactor.redact(text);
  const known = new Set<string>();
  existingAddresses(existing, known);
  const seen = new Set<string>();
  const max = opts?.max ?? CANDIDATE_MAX;
  const out: EmailCandidate[] = [];

  for (const source of sources) {
    if (out.length >= max) break;
    const { name, address } = splitFrom(source.from);
    const email = normalizeEmail(address);
    if (email === null) continue;
    const local = email.slice(0, email.indexOf("@")).toLowerCase();
    if (SKIP_EMAIL_PREFIXES.some((prefix) => local.startsWith(prefix))) continue;
    if (known.has(email) || seen.has(email)) continue;

    // Only the first 12 signature lines are scanned, and only for an org and a phone; the rest is discarded.
    const lines = (source.signature ?? "").split(/\r?\n/).slice(0, SIGNATURE_LINES);
    const phoneRaw = digitRun(lines.join("\n"));
    const phoneNorm = phoneRaw === null ? null : normalizePhone(phoneRaw, opts?.defaultRegion);
    const org = orgLine(lines);

    const candidate: EmailCandidate = {
      name: cleanField(redact, name !== "" ? name : email.slice(0, email.indexOf("@"))),
      email,
      ...(org !== null ? { org: cleanField(redact, org) } : {}),
      ...(phoneNorm !== null ? { phone: cleanField(redact, phoneNorm) } : {}),
      source: "email",
      // Mail text is attacker-writable and holds the person's own correspondence: both bits set.
      taint: { untrusted: true, private: true },
    };
    if (candidate.name === "" || candidate.email === "") continue;
    if (candidate.org !== undefined && candidate.org === "") candidate.org = undefined;
    if (candidate.phone !== undefined && candidate.phone === "") candidate.phone = undefined;
    seen.add(email);
    out.push(candidate);
  }
  return out;
}

/** Each candidate becomes one create item: fn, emails, org and phones only, and only the fields that were found. */
export function candidateItems(candidates: readonly EmailCandidate[], addressBook: string, newUid: () => string): PlanItem[] {
  return candidates.map((candidate): PlanItem => {
    const patch: ContactPatch = { fn: candidate.name, emails: [{ value: candidate.email }] };
    if (candidate.org !== undefined) patch.org = candidate.org;
    if (candidate.phone !== undefined) patch.phones = [{ value: candidate.phone, type: "CELL" }];
    return { id: randomUUID(), kind: "create", addressBook, uid: newUid(), label: candidate.name, patch, source: "email" };
  });
}

export type ProposeOutcome =
  | { status: "needs_approval"; effect: ContactsEffect; planId: string; hash: string; summary: string; taint: RunTaint }
  | { status: "never" | "refused"; reason: string };

/** How many items one proposal may carry; past that the plan is too big to approve by hand. */
const PLAN_ITEMS_MAX = 200;

/** The PlanItem kind each action is allowed to propose. */
const ACTION_ITEM_KIND: Record<ContactsWriteAction, PlanItem["kind"]> = {
  create: "create",
  add_from_email: "create",
  update: "update",
  note_edit: "note_set",
  merge: "merge",
  delete: "delete",
  group_set: "group_set",
};

/** Counts per kind, e.g. "2 creates, 1 delete". Never a name, an address or note text. */
function summarize(items: readonly PlanItem[]): string {
  const counts: [kind: string, n: number][] = [];
  for (const item of items) {
    const found = counts.find((entry) => entry[0] === item.kind);
    if (found) found[1] += 1;
    else counts.push([item.kind, 1]);
  }
  return counts.map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`).join(", ");
}

/** True when this card is justified as a deletion in untrusted context: reported bad, or a non-first member
 * of a duplicate group. Anything else stays a suggestion. */
function deleteJustified(url: string, cards: readonly IndexedCard[]): boolean {
  if (findBadContacts([...cards]).some((bad) => bad.url === url)) return true;
  for (const group of findDuplicateGroups([...cards])) {
    if (group.cards.some((entry) => entry.url === url) && !group.cards.some((entry, index) => index === 0 && entry.url === url)) {
      return true;
    }
  }
  return false;
}

/** True when keepUrl plus deleteUrls is exactly one duplicate group, same members, any order. */
function mergeJustified(item: Extract<PlanItem, { kind: "merge" }>, cards: readonly IndexedCard[]): boolean {
  const wanted = [item.keepUrl, ...item.deleteUrls];
  for (const group of findDuplicateGroups([...cards])) {
    const members = group.cards.map((entry) => entry.url);
    if (members.length !== wanted.length) continue;
    if (wanted.every((url) => members.includes(url))) return true;
  }
  return false;
}

export interface ProposeContactsWriteInput {
  action: ContactsWriteAction;
  actor: { id: string; role: string; band: "child" | "teen" | "adult" };
  context: readonly { source: string }[];
  conversationTaint?: RunTaint;
  store: PlanStore;
  personId: string;
  items: PlanItem[];
  cards: IndexedCard[];
  now?: number;
}

/** Gate 2: decide, check every item fits the action and the taint justifies it, then park the plan for approval.
 * Nothing is written here; the plan waits for the person's own tap. */
export function proposeContactsWrite(i: ProposeContactsWriteInput): ProposeOutcome {
  const decided = decideContactsWrite({
    action: i.action,
    actor: i.actor,
    context: i.context,
    ...(i.conversationTaint !== undefined ? { conversationTaint: i.conversationTaint } : {}),
  });
  if (decided.decision === "never") return { status: "never", reason: decided.reason };
  const effect = decided.effect;
  const taint = decided.taint;

  if (i.items.length > PLAN_ITEMS_MAX) return { status: "refused", reason: "too_many" };
  const wantKind = ACTION_ITEM_KIND[i.action];
  for (const item of i.items) {
    if (item.kind !== wantKind) return { status: "refused", reason: "wrong_item_kind" };
    if (item.kind === "create" && item.source === "email" && i.action !== "add_from_email") {
      return { status: "refused", reason: "wrong_item_kind" };
    }
    if (taint.untrusted && item.kind === "delete" && !deleteJustified(item.url, i.cards)) {
      return { status: "refused", reason: "delete_not_justified" };
    }
    if (taint.untrusted && item.kind === "merge" && !mergeJustified(item, i.cards)) {
      return { status: "refused", reason: "merge_not_justified" };
    }
  }

  const plan: ChangePlan = {
    id: randomUUID(),
    personId: i.personId,
    createdAt: new Date(i.now ?? Date.now()).toISOString(),
    items: i.items,
  };
  const parked = i.store.park(plan, i.now);
  return { status: "needs_approval", effect, planId: parked.planId, hash: parked.hash, summary: summarize(i.items), taint };
}

export interface ApplyApprovedContactsInput {
  store: PlanStore;
  approval: Approval;
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  client: DavContactsWriteLike;
  now?: Date;
}

/** The only path to a write, and it needs an Approval: the plan hash the person was shown, which only their own
 * tap produces. There is no model-facing apply, so untrusted text cannot push a plan through. */
export async function applyApprovedContacts(i: ApplyApprovedContactsInput): Promise<{ status: "done"; entryId: string; applied: number } | { status: "refused"; reason: string }> {
  const approved = i.store.approve(i.approval);
  if (!approved.ok) return { status: "refused", reason: approved.reason };
  const ops: ContactOp[] = approved.ops;
  const { entryId } = await applyContactOps({
    personId: i.personId,
    actionId: i.actionId,
    ...(i.batchId !== undefined ? { batchId: i.batchId } : {}),
    taint: i.taint,
    client: i.client,
    ops,
    ...(i.now !== undefined ? { now: i.now } : {}),
  });
  return { status: "done", entryId, applied: ops.length };
}
