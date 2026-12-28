// MAIL-LISTS-01: separate from the capped mail tool schema. List rows come only
// from List-Unsubscribe headers in the local index; writes bind to one exact
// plan and are claimed once after the person's yes.
import { z } from "zod";
import { createHash } from "node:crypto";
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { recordToolAudit } from "@/lib/toolAudit";
import { dataDir } from "@/lib/paths";
import { defaultAccountFor, listAccounts, secretFor, type LinkedAccountWire } from "./store";
import { openMailSessionFor } from "./sessions";
import { type MailCreds, type MailSession } from "./mailSession";
import { mailIndexComplete, openMailIndex, listMailingLists, type MailingListRow } from "./mailIndex";
import { planUnsubscribe, applyUnsubscribePlan, defaultPostOneClick, type UnsubscribeCandidate, type UnsubscribePlan } from "./mailUnsubscribe";
import { isReadonlyBrief, briefVerbAllowed } from "./briefReadonly";
import { isBlocked, markBlocked } from "./toolFix";
import { claimSend, createSendIntentStore, decideMailWrite, isAllowedRecipient, parseSendAllowlist, parkSend, performMailWrite, resetSendLedger, sendArgsHash } from "./mailSend";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { MAIL_SEND_ALLOWLIST_KEY, MAIL_VIPS_KEY } from "@/settings/mailSendKeys";
import { isChildBand, isGuestRole, isTeenBand } from "@/lib/audience";

export const MAIL_LISTS_TOOL_ID = "mail_lists";
export const MAIL_LISTS_ACTIONS = ["senders", "unsubscribe", "vips", "vip_add", "vip_remove"] as const;
const Args = z.object({ action: z.enum(MAIL_LISTS_ACTIONS), ids: z.array(z.string().max(8)).max(50).optional(), address: z.string().max(254).email().optional() }).strict();
type Deps = {
  accounts?: (personId: string) => LinkedAccountWire[];
  openSession?: (creds: MailCreds, account: LinkedAccountWire) => Promise<MailSession>;
  rows?: (account: LinkedAccountWire) => MailingListRow[];
  rowsState?: (account: LinkedAccountWire) => { rows: MailingListRow[]; building: boolean };
  postOneClick?: typeof defaultPostOneClick;
  audit?: typeof recordToolAudit;
  sendMail?: (account: LinkedAccountWire, to: string, subject: string, approved: boolean, callId: string, context: readonly { source: string; text: string }[], tainted: boolean, run: object) => Promise<unknown>;
  personSetting?: (personId: string) => unknown;
  setPersonSetting?: (personId: string, value: string) => void;
};
export function resetMailListsLedger(): void { resetSendLedger(); approvalHashes.clear(); }
function approvalHash(account: string, plan: UnsubscribePlan): string { return sendArgsHash({ account, to: plan.items.map((x) => `${x.id}:${x.method}:${x.target ?? ""}`), subject: plan.hash, body: "unsubscribe" }); }
function defaultRows(account: LinkedAccountWire): MailingListRow[] {
  const index = openMailIndex({ dataDir, personId: account.person_id, accountId: account.id });
  try { return listMailingLists(index); } finally { index.close(); }
}
function defaultRowsState(account: LinkedAccountWire): { rows: MailingListRow[]; building: boolean } {
  const index = openMailIndex({ dataDir, personId: account.person_id, accountId: account.id });
  try {
    const unchecked = Number((index.db.query("SELECT count(*) AS n FROM mail WHERE list_checked=0").get() as { n: number }).n);
    return { rows: listMailingLists(index), building: !mailIndexComplete(index) || unchecked > 0 };
  } finally { index.close(); }
}
function candidates(rows: MailingListRow[]): UnsubscribeCandidate[] {
  return rows.map((row) => ({ id: `l${createHash("sha256").update(row.address).digest("hex").slice(0, 6)}`, address: row.address, category: "promo", listUnsubscribe: row.listUnsubscribe, listUnsubscribePost: row.listUnsubscribePost, dkim: /(?:^|[;\s])dkim=pass(?:[;\s]|$)/i.test(row.authResults) ? "pass" : "none" }));
}
function chosenRows(rows: MailingListRow[], ids: readonly string[]): MailingListRow[] | null {
  if (!ids.length) return null;
  const byId = new Map(candidates(rows).map((candidate, i) => [candidate.id, rows[i]!]));
  const chosen = ids.map((id) => byId.get(id));
  return chosen.some((row) => row === undefined) || new Set(ids).size !== ids.length ? null : chosen as MailingListRow[];
}
function targetWhere(item: { method: string; target?: string }): string {
  if (item.method === "one_click" && item.target) { try { return new URL(item.target).host; } catch { return "the listed host"; } }
  if (item.method === "mailto" && item.target) { try { return decodeURIComponent(new URL(item.target).pathname.replace(/^\/+/, "")); } catch { return "the listed address"; } }
  return "no request target is ready";
}
function approvalDestination(item: { method: string; target?: string }, name: string): string {
  if (item.method === "one_click") return `${name}: ${targetWhere(item)}`;
  if (item.method === "mailto") return `${name}: Home will send an email from your account to ${targetWhere(item)}`;
  return `${name}: copy is not ready`;
}
const approvalHashes = new Map<string, string>();
function approvalKey(callId: string): string { return callId.startsWith("resumed:") ? callId.slice("resumed:".length) : callId; }
export function mailListsApprovalPrompt(actor: { id: string }, args: Record<string, unknown>, callId = "mail_lists", record = true): { prompt: string; valid: boolean; hash?: string } {
  const parsed = Args.safeParse(args);
  if (!parsed.success || parsed.data.action !== "unsubscribe") return { prompt: "Request mailing list unsubscribes?", valid: false };
  const account = (listAccounts(actor.id).find((x) => x.person_id === actor.id && x.status === "active" && x.verbs.includes("mail_read")) ?? null);
  if (!account) return { prompt: "No connected mail account is ready for this request.", valid: false };
  let rows: MailingListRow[];
  try { rows = defaultRows(account); } catch { return { prompt: "Mailing list information could not be read. Nothing was sent.", valid: false }; }
  const selected = parsed.data.ids ?? [];
  const chosen = chosenRows(rows, selected);
  if (!chosen) return { prompt: selected.length ? "The mailing list ids changed. List the senders again." : "Which senders should I unsubscribe? List the senders and choose at least one id.", valid: false };
  const plan = planUnsubscribe(candidates(chosen));
  const rowById = new Map(plan.items.map((item, i) => [item.id, chosen[i]]));
  const hash = approvalHash(account.id, plan);
  if (record) { parkSend(hash); approvalHashes.set(approvalKey(callId), hash); }
  return { valid: true, hash, prompt: `Request unsubscribe for every sender below?\n${plan.items.map((item) => approvalDestination(item, rowById.get(item.id)?.name || item.sender)).join("\n")}\nThis request cannot be undone. Nothing will be sent until you say yes.` };
}
export function mailListsApprovalMatches(actor: { id: string }, args: Record<string, unknown>, callId: string): boolean {
  const key = approvalKey(callId);
  const oldHash = approvalHashes.get(key);
  if (!oldHash) return false;
  const preview = mailListsApprovalPrompt(actor, args, callId, false);
  if (!preview.valid || oldHash !== preview.hash) { if (preview.valid) mailListsApprovalPrompt(actor, args, callId, true); return false; }
  approvalHashes.delete(key);
  return true;
}
export function mailListsToolSpec(): ToolSpec {
  return { id: MAIL_LISTS_TOOL_ID, description: "List senders, manage VIP addresses, or request unsubscribes with approval.", args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: [...MAIL_LISTS_ACTIONS] }, ids: { type: "array", items: { type: "string", maxLength: 8 }, maxItems: 50 }, address: { type: "string", maxLength: 254, format: "email" } }, additionalProperties: false } };
}
export async function runMailListsTool(input: { actor: { id: string; role: string }; band: string; args: Record<string, unknown>; callId: string; run: object; allowed: boolean; approved?: boolean; context?: readonly { source: string; text: string }[]; conversationTaint?: { untrusted: boolean; private: boolean }; deps?: Deps }): Promise<ToolExecutionOutcome> {
  const { actor, band, callId, run } = input; const deps = input.deps ?? {}; const audit = deps.audit ?? recordToolAudit;
  const emit = (decision: "do" | "never" | "ask" | "answered_yes", count = 0) => audit({ personId: actor.id, tool: MAIL_LISTS_TOOL_ID, action: String(input.args.action ?? "unknown"), decision, band, count });
  const fail = (text: string, errorCode = "mail_lists") => outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "failed", via: "tool_call", args: { action: String(input.args.action ?? "unknown") }, durationMs: 0, errorCode, actions: [], userMessage: text } as Parameters<typeof outcomeOf>[0]);
  const done = (text: string, action = String(input.args.action), count = 0) => outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "succeeded", via: "tool_call", args: { action }, durationMs: 0, result: { actions: [], reply: { text }, data: { count, taint: { untrusted: true, private: true } } } } as Parameters<typeof outcomeOf>[0]);
  const parsed = Args.safeParse(input.args); if (!parsed.success) { emit("never"); return fail("That mailing list request is not valid.", "bad_arguments"); }
  if (!input.allowed || isGuestRole(actor.role)) { emit("never"); return fail("Mailing lists are not available for this speaker.", "rejected"); }
  if (isReadonlyBrief(run) && !briefVerbAllowed(MAIL_LISTS_TOOL_ID, parsed.data.action)) { emit("never"); return fail("That action is not available in this note.", "rejected"); }
  const settingValue = (): string[] => {
    let raw: unknown;
    try { raw = deps.personSetting ? deps.personSetting(actor.id) : getPersonSettingValue(db.select().from(people).where(eq(people.id, actor.id)).get()!, MAIL_VIPS_KEY); } catch { raw = undefined; }
    try { const parsedValue = typeof raw === "string" ? JSON.parse(raw) : raw; const values = Array.isArray(parsedValue) ? parsedValue : parsedValue && typeof parsedValue === "object" ? (parsedValue as { vips?: unknown }).vips : []; return Array.isArray(values) ? values.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
  };
  if (parsed.data.action === "vips" || parsed.data.action === "vip_add" || parsed.data.action === "vip_remove") {
    if (isGuestRole(actor.role)) { emit("never"); return fail("VIP sender lists are not available for guests.", "rejected"); }
    const current = settingValue();
    if (parsed.data.action === "vips") { emit("do", current.length); return done(current.length ? current.join("\n") : "No VIP senders are saved.", "vips", current.length); }
    if (!parsed.data.address) { emit("never"); return fail("A valid email address is needed.", "bad_arguments"); }
    const address = parsed.data.address.trim().toLowerCase();
    const next = parsed.data.action === "vip_add" ? [...new Set([...current.map((x) => x.toLowerCase()), address])] : current.filter((x) => x.toLowerCase() !== address);
    try {
      if (deps.setPersonSetting) deps.setPersonSetting(actor.id, JSON.stringify(next));
      else {
        const person = db.select().from(people).where(eq(people.id, actor.id)).get();
        if (!person) throw new Error("person missing");
        const saved = setValue(person, `person:${actor.id}`, MAIL_VIPS_KEY, JSON.stringify({ vips: next }));
        if (!saved.ok) throw new Error("settings refused");
      }
    } catch { emit("never"); return fail("The VIP sender list could not be saved.", "unavailable"); }
    emit("do", next.length); return done(parsed.data.action === "vip_add" ? `Added ${address} to your VIP senders.` : `Removed ${address} from your VIP senders.`, parsed.data.action, next.length);
  }
  const accounts = (deps.accounts ?? listAccounts)(actor.id).filter((x) => x.person_id === actor.id && x.status === "active" && x.verbs.includes("mail_read"));
  if (!accounts.length) { emit("never"); return fail("There is no connected mail account to check.", "unavailable"); }
  const account = accounts[0] ?? null; if (!account) { emit("never"); return fail("There is no connected mail account to check.", "unavailable"); }
  if (isBlocked(run, MAIL_LISTS_TOOL_ID)) { emit("never"); return fail("That mail account is not connected. Reconnect it in Settings.", "unavailable"); }
  let rows: MailingListRow[]; let building = false;
  try {
    if (parsed.data.action === "senders") {
      const open = deps.openSession ?? ((creds: MailCreds, acct: LinkedAccountWire) => openMailSessionFor(actor, acct, "mail_read"));
      const secret = secretFor(actor, account.id, "mail_read");
      if (secret !== null || deps.openSession) {
        try { const session = await open({ user: account.account, secret: secret ?? "" }, account); session.refreshIndex?.(); await session.close().catch(() => {}); } catch { /* local cached rows remain usable if sync cannot start */ }
      }
    }
    if (deps.rowsState) { const state = deps.rowsState(account); rows = state.rows; building = state.building; }
    else if (deps.rows) rows = deps.rows(account);
    else { const state = defaultRowsState(account); rows = state.rows; building = state.building; }
  } catch { emit("never"); return fail("I could not read mailing list information from that mail copy.", "unavailable"); }
  if (parsed.data.action === "senders") {
    emit("do", rows.length);
    const listing = rows.length ? rows.map((row) => { const candidate = candidates([row])[0]!; const item = planUnsubscribe([candidate]).items[0]; const method = item?.method === "one_click" || item?.method === "mailto" ? `unsubscribe request goes to ${targetWhere(item)}` : "unsubscribe copy is not ready"; return `${candidate.id}. ${row.name || row.address} (${row.address}), ${row.count} messages, newest ${row.newestDate}; ${method}.`; }).join("\n") : building ? "No senders are indexed yet." : "No mailing lists with unsubscribe details were found.";
    return done(`${listing}${building ? `${listing ? "\n" : ""}This is a partial sender list; the mail copy is still being built and may be missing senders.` : ""}`);
  }
  const selected = parsed.data.ids ?? [];
  const chosen = chosenRows(rows, selected);
  if (!chosen) { emit("never"); return fail(selected.length ? "I could not match every mailing list id. List the senders again." : "Which senders should I unsubscribe? List the senders and choose at least one id.", "bad_arguments"); }
  const plan = planUnsubscribe(candidates(chosen));
  const rowById = new Map(plan.items.map((item, i) => [item.id, chosen[i]]));
  const validTargets = plan.items.filter((x) => x.method === "one_click" || x.method === "mailto");
  if (!validTargets.length) { emit("never", plan.items.length); return done(plan.items.map((item) => `${rowById.get(item.id)?.name || item.sender}: not done, ${item.method === "none" ? "unsubscribe copy is not ready" : "no request was sent"}.`).join("\n"), "unsubscribe", plan.items.length); }
  const hash = approvalHash(account.id, plan);
  if (input.approved !== true) {
    parkSend(hash); emit("ask", plan.items.length);
    return outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "failed", via: "tool_call", args: { action: "unsubscribe" }, durationMs: 0, errorCode: "confirm_needed", userMessage: `Request unsubscribe for:\n${plan.items.map((item) => approvalDestination(item, rowById.get(item.id)?.name || item.sender)).join("\n")}\nThis request cannot be undone. Nothing will be sent until you say yes.` } as Parameters<typeof outcomeOf>[0]);
  }
  if (!claimSend(hash)) { emit("ask", plan.items.length); return outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "failed", via: "tool_call", args: { action: "unsubscribe" }, durationMs: 0, errorCode: "confirm_needed", userMessage: `The unsubscribe destinations changed or this approval was already used. Please approve the current list:\n${plan.items.map((item) => `${rowById.get(item.id)?.name || item.sender}: ${item.method === "one_click" || item.method === "mailto" ? targetWhere(item) : "copy is not ready"}`).join("\n")}` } as Parameters<typeof outcomeOf>[0]); }
  emit("answered_yes", plan.items.length);
  const writeDecision = decideMailWrite({ action: "send", actor: { id: actor.id, role: actor.role, band: isChildBand(band) ? "child" : isTeenBand(band) ? "teen" : "adult" }, context: input.context ?? [], ...(input.conversationTaint ? { conversationTaint: input.conversationTaint } : {}), mode: "do", sendAccountId: account.id });
  const refused = plan.items.flatMap((item) => item.method !== "one_click" && item.method !== "mailto"
    ? [{ id: item.id, reason: "unsubscribe copy is not ready" }]
    : item.method === "one_click" && writeDecision.decision === "never"
      ? [{ id: item.id, reason: "this speaker may not send mail" }] : []);
  const result = await applyUnsubscribePlan(plan, { hash: plan.hash, optOut: refused.map((item) => item.id) }, { postOneClick: deps.postOneClick ?? defaultPostOneClick, sendUnsubscribeMail: async (to, subject) => {
    if (writeDecision.decision === "never") throw new Error("mail_send policy did not permit this request");
    const sendable = (deps.accounts ?? listAccounts)(actor.id).filter((x) => x.status === "active" && x.verbs.includes("mail_send"));
    const sender = sendable.length ? defaultAccountFor(actor.id, "mail_send") ?? sendable[0] ?? null : null;
    if (!sender) throw new Error("mail_send is not permitted");
    let allowlist: readonly string[] = [];
    try { const person = db.select().from(people).where(eq(people.id, actor.id)).get(); if (person) allowlist = parseSendAllowlist(getPersonSettingValue(person, MAIL_SEND_ALLOWLIST_KEY)); } catch { allowlist = []; }
    if (allowlist.length && !isAllowedRecipient(to, allowlist)) throw new Error("address is not on the send list");
    if (deps.sendMail) { await deps.sendMail(sender, to, subject, true, callId, input.context ?? [], Boolean(input.conversationTaint?.untrusted || input.conversationTaint?.private), run); return; }
    const secret = secretFor(actor, sender.id, "mail_send"); if (secret === null) throw new Error("mail_send unavailable");
    const open = deps.openSession ?? ((creds: MailCreds, acct: LinkedAccountWire) => openMailSessionFor(actor, acct, "mail_send", { write: true, intents: createSendIntentStore(actor.id, acct.id) }));
    const session = await open({ user: sender.account, secret }, sender);
    const toList = [to]; const body = "Please unsubscribe this address from your mailing list.";
    try {
      const sentHash = sendArgsHash({ account: sender.id, to: toList, subject, body });
      parkSend(sentHash);
      const sent = await performMailWrite({ session, action: "send", personId: actor.id, band, stepId: callId, accountId: sender.id, to: toList, subject, body, decision: writeDecision.decision, approved: true, claimedHash: claimSend(sentHash) ? sentHash : undefined });
      if (sent.status !== "sent") throw new Error("mail_send did not complete");
    } finally { await session.close().catch(() => {}); }
  } });
  const doneIds = new Set(result.done); const refusedById = new Map([...refused, ...result.refused].map((x) => [x.id, x.reason]));
  const text = plan.items.map((item) => { const row = rowById.get(item.id); const name = row?.name || item.sender; return doneIds.has(item.id) ? `${name}: unsubscribe request sent to ${targetWhere(item)}.` : `${name}: not done, ${refusedById.get(item.id) ?? "request not sent"}.`; }).join("\n");
  if (doneIds.size === 0) return fail(text, "unsubscribe_not_sent");
  return done(text, "unsubscribe", doneIds.size);
}
