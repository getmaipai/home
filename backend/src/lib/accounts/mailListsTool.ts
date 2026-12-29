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
import { planUnsubscribe, applyUnsubscribePlan, defaultPostOneClick, readMailto, UNSUBSCRIBE_MAIL_BODY, type UnsubscribeCandidate, type UnsubscribePlan } from "./mailUnsubscribe";
import { isReadonlyBrief, briefVerbAllowed } from "./briefReadonly";
import { isBlocked, markBlocked } from "./toolFix";
import { claimSend, createSendIntentStore, decideMailWrite, isAllowedRecipient, parseSendAllowlist, parkSend, performMailWrite, resetSendLedger, sendArgsHash } from "./mailSend";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { MAIL_SEND_ALLOWLIST_KEY, MAIL_VIPS_KEY } from "@/settings/mailSendKeys";
import { isChildBand, isGuestRole, isTeenBand } from "@/lib/audience";
import { openLocalRuleStore } from "./mailRulesStore";
import { proposedRule, createLocalRule, approveLocalRule, undoLocalRuleFiring, type MailRule, type MessageFacts, type MovedTo } from "./mailRules";

export const MAIL_LISTS_TOOL_ID = "mail_lists";
export const MAIL_LISTS_ACTIONS = ["senders", "unsubscribe", "vips", "vip_add", "vip_remove", "rules_list", "rule_add", "rule_remove", "rule_undo"] as const;
const Args = z.object({ action: z.enum(MAIL_LISTS_ACTIONS), ids: z.array(z.string().max(8)).max(50).optional(), address: z.string().max(254).email().optional(), id: z.string().max(100).optional(), name: z.string().max(80).optional(), from: z.string().max(200).optional(), to: z.string().max(200).optional(), subject: z.string().max(200).optional(), listId: z.string().max(200).optional(), moveTo: z.string().max(120).optional(), label: z.string().max(120).optional(), archive: z.boolean().optional() }).strict();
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
  ruleStore?: (personId: string, accountId: string) => ReturnType<typeof openLocalRuleStore>;
  ruleSamples?: (account: LinkedAccountWire, rule: MailRule) => MessageFacts[];
  ruleActions?: (account: LinkedAccountWire) => Promise<import("./mailRules").MailRuleActions>;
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
/** The lists a request names: by the ids from a listing, or by one sender address (the card's button names that). */
function namedRows(rows: MailingListRow[], args: { ids?: string[]; address?: string; from?: string }): MailingListRow[] | null {
  // Models put the sender in `from` as often as in `address`; only an exact address ever matches.
  const sender = args.address ?? args.from;
  if (args.ids?.length || !sender) return chosenRows(rows, args.ids ?? []);
  const wanted = sender.trim().toLowerCase();
  const match = rows.filter((row) => row.address.toLowerCase() === wanted);
  return match.length ? match : null;
}
const NO_LIST = "Which mailing list should I unsubscribe you from? Tell me the sender's address, or ask me to list your mailing lists.";
const STALE_LIST = "Your mailing lists changed since they were listed. Ask me to list them again.";
function targetWhere(item: { method: string; target?: string }): string {
  if (item.method === "one_click" && item.target) { try { return new URL(item.target).host; } catch { return "the listed host"; } }
  if (item.method === "mailto" && item.target) { try { return decodeURIComponent(new URL(item.target).pathname.replace(/^\/+/, "")); } catch { return "the listed address"; } }
  return "no request target is ready";
}
function approvalDestination(item: { method: string; target?: string }, name: string): string {
  if (item.method === "one_click") return `${name}: ${targetWhere(item)}`;
  if (item.method === "mailto" && item.target) {
    let subject: string | undefined;
    try { subject = readMailto(item.target).subject; } catch { /* an unreadable target is refused before sending */ }
    return `${name}: Home will send an email from your account to ${targetWhere(item)}${subject === undefined ? "" : `, subject ${JSON.stringify(subject)}, saying ${JSON.stringify(UNSUBSCRIBE_MAIL_BODY)}`}`;
  }
  return `${name}: copy is not ready`;
}
const approvalHashes = new Map<string, string>();
// Keyed by who and what, never the call id: the card carries the model's id and the yes comes back as `resumed:<tool>`.
function approvalKey(actorId: string, args: Record<string, unknown>, conversationId = ""): string { return JSON.stringify([actorId, conversationId, args.action, args.ids ?? [], ...["name", "from", "to", "subject", "listId", "moveTo", "label"].map((k) => args[k] || null), args.archive === true]); }
const chatOf = (run: unknown): string => (run as { conversationId?: string } | undefined)?.conversationId ?? "";
/** A sender's name is theirs to write, so it is one short line and the real address sits beside it. */
function senderLabel(row: MailingListRow | undefined, fallback: string): string {
  const clean = (value: string) => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  const name = clean(row?.name ?? "").slice(0, 80), address = clean(row?.address ?? fallback).slice(0, 254);
  return name && name !== address ? `${name} (${address})` : address;
}
function localRuleSamples(account: LinkedAccountWire, rule: MailRule): MessageFacts[] {
  try {
    const index = openMailIndex({ dataDir, personId: account.person_id, accountId: account.id });
    try {
      const rows = index.db.query("SELECT uid,from_address AS fromAddress,to_addresses AS toAddresses,subject,list_id AS listId,date FROM mail ORDER BY date DESC LIMIT 500").all() as Array<{uid:number;fromAddress:string;toAddresses:string;subject:string;listId:string;date:string}>;
      const has = (value: string | undefined, text: string) => !value || text.toLowerCase().includes(value.toLowerCase());
      return rows.filter((m) => has(rule.when.from, m.fromAddress) && has(rule.when.to, m.toAddresses) && has(rule.when.subject, m.subject) && (!rule.when.listId || rule.when.listId === m.listId)).slice(0, 5).map((m) => ({ id: String(m.uid), from: m.fromAddress, to: m.toAddresses, subject: m.subject, listId: m.listId, receivedAt: m.date }));
    } finally { index.close(); }
  } catch { return []; }
}
/** Models often omit a rule's name, so what it matches names it. The card and the yes must build the same one. */
function ruleName(args: { name?: string; from?: string; to?: string; subject?: string; listId?: string }): string {
  if (args.name?.trim()) return args.name;
  const match = args.from || args.to || args.subject || args.listId;
  return match ? `Mail rule for ${match}`.slice(0, 80) : "";
}
/** The rule in the person's words: what it matches, then what it does. */
function ruleSentence(rule: MailRule): string {
  const { from, to, subject, listId } = rule.when;
  const { moveTo, label, archive } = rule.then;
  const when = [from && `the sender contains "${from}"`, to && `it is addressed to "${to}"`, subject && `the subject contains "${subject}"`, listId && `it comes from the list "${listId}"`].filter(Boolean).join(" and ");
  const then = [moveTo && `move it to "${moveTo}"`, label && `label it "${label}"`, archive && "archive it"].filter(Boolean).join(" and ");
  return `When ${when}, Home will ${then}.`;
}
const NO_RULE = "Tell me which mail the rule is for (a sender or a subject) and what to do with it: archive, move or label.";
export function mailListsApprovalPrompt(actor: { id: string }, args: Record<string, unknown>, callId = "mail_lists", record = true, conversationId = ""): { prompt: string; valid: boolean; hash?: string } {
  const parsed = Args.safeParse(args);
  if (parsed.success && parsed.data.action === "rule_add") {
    const account = listAccounts(actor.id).find((x) => x.person_id === actor.id && x.status === "active" && x.verbs.includes("mail_read"));
    if (!account) return { prompt: "Connect a mail account in Settings first, then ask me for the rule again.", valid: false };
    let rule: MailRule; try { rule = proposedRule({ id: "preview", name: ruleName(parsed.data), when: { from: parsed.data.from, to: parsed.data.to, subject: parsed.data.subject, listId: parsed.data.listId }, then: { moveTo: parsed.data.moveTo, label: parsed.data.label, archive: parsed.data.archive } }); } catch { return { prompt: NO_RULE, valid: false }; }
    const hash = sendArgsHash({ account: account.id, to: [JSON.stringify(rule)], subject: "rule_add", body: "local mail rule" });
    if (record) { parkSend(hash); approvalHashes.set(approvalKey(actor.id, args, conversationId), hash); }
    const samples = localRuleSamples(account, rule).slice(0, 5);
    const hasWrite = account.verbs.includes("mail_send");
    const note = hasWrite ? "" : "This account is not allowed to change mail, so the rule will not do anything.\n\n";
    const matches = samples.length ? `Mail it matches now (up to 5):\n\n${samples.map((m) => `- ${m.from}: ${m.subject}`).join("\n")}` : "No mail matches it yet.";
    return { valid: true, hash, prompt: `Approve this rule for new mail on ${account.account}?\n\n${ruleSentence(rule)}\n\n${matches}\n\n${note}Nothing runs until you approve.` };
  }
  if (!parsed.success || parsed.data.action !== "unsubscribe") return { prompt: "Request mailing list unsubscribes?", valid: false };
  const account = (listAccounts(actor.id).find((x) => x.person_id === actor.id && x.status === "active" && x.verbs.includes("mail_read")) ?? null);
  if (!account) return { prompt: "No connected mail account is ready for this request.", valid: false };
  let rows: MailingListRow[];
  try { rows = defaultRows(account); } catch { return { prompt: "Mailing list information could not be read. Nothing was sent.", valid: false }; }
  const selected = parsed.data.ids ?? [];
  const chosen = namedRows(rows, parsed.data);
  if (!chosen) return { prompt: selected.length ? STALE_LIST : NO_LIST, valid: false };
  const plan = planUnsubscribe(candidates(chosen));
  const rowById = new Map(plan.items.map((item, i) => [item.id, chosen[i]]));
  const hash = approvalHash(account.id, plan);
  if (record) { parkSend(hash); approvalHashes.set(approvalKey(actor.id, args, conversationId), hash); }
  return { valid: true, hash, prompt: `Request unsubscribe for every sender below?\n${plan.items.map((item) => approvalDestination(item, senderLabel(rowById.get(item.id), item.sender))).join("\n")}\nThis request cannot be undone. Nothing will be sent until you say yes.` };
}
export function mailListsApprovalMatches(actor: { id: string }, args: Record<string, unknown>, callId: string, conversationId = ""): boolean {
  const key = approvalKey(actor.id, args, conversationId);
  const oldHash = approvalHashes.get(key);
  if (!oldHash) return false;
  if ((args.action as string) === "rule_add") {
    const preview = mailListsApprovalPrompt(actor, args, callId, false, conversationId);
    // The tool spends this approval when it saves the rule, so matching must leave it in place.
    return preview.valid && oldHash === preview.hash;
  }
  const preview = mailListsApprovalPrompt(actor, args, callId, false, conversationId);
  if (!preview.valid || oldHash !== preview.hash) { if (preview.valid) mailListsApprovalPrompt(actor, args, callId, true, conversationId); return false; }
  approvalHashes.delete(key);
  return true;
}
export function mailListsToolSpec(): ToolSpec {
  return { id: MAIL_LISTS_TOOL_ID, description: "List senders and rules, manage VIP addresses, propose or remove local mail rules, undo rule firings, or request unsubscribes with approval (ids from senders, or one sender address).", args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: [...MAIL_LISTS_ACTIONS] }, ids: { type: "array", items: { type: "string", maxLength: 8 }, maxItems: 50 }, address: { type: "string", maxLength: 254, format: "email" }, id: { type: "string", maxLength: 100 }, name: { type: "string", maxLength: 80 }, from: { type: "string", maxLength: 200 }, to: { type: "string", maxLength: 200 }, subject: { type: "string", maxLength: 200 }, listId: { type: "string", maxLength: 200 }, moveTo: { type: "string", maxLength: 120 }, label: { type: "string", maxLength: 120 }, archive: { type: "boolean" } }, additionalProperties: false } };
}
export async function runMailListsTool(input: { actor: { id: string; role: string }; band: string; args: Record<string, unknown>; callId: string; run: object; allowed: boolean; approved?: boolean; context?: readonly { source: string; text: string }[]; conversationTaint?: { untrusted: boolean; private: boolean }; deps?: Deps }): Promise<ToolExecutionOutcome> {
  const { actor, band, callId, run } = input; const deps = input.deps ?? {}; const audit = deps.audit ?? recordToolAudit;
  const emit = (decision: "do" | "never" | "ask" | "answered_yes", count = 0) => audit({ personId: actor.id, tool: MAIL_LISTS_TOOL_ID, action: String(input.args.action ?? "unknown"), decision, band, count });
  const fail = (text: string, errorCode = "mail_lists") => outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "failed", via: "tool_call", args: { action: String(input.args.action ?? "unknown") }, durationMs: 0, errorCode, actions: [], userMessage: text } as Parameters<typeof outcomeOf>[0]);
  const done = (text: string, action = String(input.args.action), count = 0) => outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "succeeded", via: "tool_call", args: { action }, durationMs: 0, result: { actions: [], reply: { text }, data: { count, taint: { untrusted: true, private: true } } } } as Parameters<typeof outcomeOf>[0]);
  const parsed = Args.safeParse(input.args); if (!parsed.success) { emit("never"); return fail("That mailing list request is not valid.", "bad_arguments"); }
  if (!input.allowed || isGuestRole(actor.role)) { emit("never"); return fail("Mailing lists are not available for this speaker.", "rejected"); }
  if (isReadonlyBrief(run) && !briefVerbAllowed(MAIL_LISTS_TOOL_ID, parsed.data.action)) { emit("never"); return fail("That action is not available in this note.", "rejected"); }
  if (["rules_list", "rule_add", "rule_remove", "rule_undo"].includes(parsed.data.action)) {
    if (isGuestRole(actor.role) || isChildBand(band) || isTeenBand(band) || (isReadonlyBrief(run) && parsed.data.action !== "rules_list")) { emit("never"); return fail("Mail rules can only be managed by the adult owner in chat.", "rejected"); }
    const account = (deps.accounts ?? listAccounts)(actor.id).find((x) => x.person_id === actor.id && x.status === "active" && x.verbs.includes("mail_read"));
    if (!account) { emit("never"); return fail("No connected mail account is ready for rules.", "unavailable"); }
    const store = (deps.ruleStore ?? openLocalRuleStore)(actor.id, account.id);
    if (parsed.data.action === "rules_list") { const rules = store.rules(); const firings = store.log(); emit("do", rules.length); return done([rules.length ? rules.map((r) => `${r.id}: ${r.name} (${r.status ?? "approved"})`).join("\n") : "No mail rules are saved.", firings.length ? `Recent firings:\n${firings.map((f) => `${f.id}: ${f.ruleId} (${f.undone ? "undone" : "applied"})`).join("\n")}` : "No rule firings are recorded."].join("\n")); }
    if (parsed.data.action === "rule_add") {
      let rule: MailRule; try { rule = proposedRule({ id: "preview", name: ruleName(parsed.data), when: { from: parsed.data.from, to: parsed.data.to, subject: parsed.data.subject, listId: parsed.data.listId }, then: { moveTo: parsed.data.moveTo, label: parsed.data.label, archive: parsed.data.archive } }); } catch { emit("never"); return fail(NO_RULE, "bad_arguments"); }
      const expectedHash = sendArgsHash({ account: account.id, to: [JSON.stringify(rule)], subject: "rule_add", body: "local mail rule" });
      if (input.approved !== true || approvalHashes.get(approvalKey(actor.id, input.args as Record<string, unknown>, chatOf(input.run))) !== expectedHash) { emit("ask"); const preview = mailListsApprovalPrompt(actor, { ...parsed.data, id: "preview" }, callId, true, chatOf(input.run)); const prompt = preview.valid ? preview : { prompt: `Approve this rule for new mail on ${account.account}?\n\n${ruleSentence(rule)}\n\nNothing runs until you approve.` }; if (!preview.valid) approvalHashes.set(approvalKey(actor.id, input.args as Record<string, unknown>, chatOf(input.run)), expectedHash); return outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "failed", via: "tool_call", args: { action: "rule_add" }, durationMs: 0, errorCode: "confirm_needed", userMessage: prompt.prompt } as Parameters<typeof outcomeOf>[0]); }
      approvalHashes.delete(approvalKey(actor.id, input.args as Record<string, unknown>, chatOf(input.run)));
      if (!account.verbs.includes("mail_send")) { emit("never"); return fail("This account has no mail_send permission, so the rule was not approved and nothing will run.", "permission_missing"); }
      try { const existing = store.rules().find((saved) => saved.name === rule.name); const id = existing?.id ?? `rule-${crypto.randomUUID()}`; rule = { ...rule, id }; const samples = (deps.ruleSamples ?? localRuleSamples)(account, rule); if (existing) store.replace?.(rule); else createLocalRule(store, rule); const approved = approveLocalRule(store, id, actor.id, actor.id, samples); emit("answered_yes"); return done(`Saved the rule "${approved.rule.name}". It applies to new mail while Home is running and this account stays connected.${samples.length ? ` Sample matches: ${samples.slice(0, 5).map((m) => `${m.from}: ${m.subject}`).join("; ")}` : " No matching messages were in the local mail copy at approval."}`, "rule_add", samples.length); } catch { emit("never"); return fail("The rule could not be saved.", "unavailable"); }
    }
    if (parsed.data.action === "rule_remove") {
      if (!parsed.data.id || !store.rules().some((r) => r.id === parsed.data.id)) { emit("never"); return fail("That rule was not found in your account.", "not_found"); }
      store.remove?.(parsed.data.id); emit("do"); return done(`Removed mail rule ${parsed.data.id}.`, "rule_remove");
    }
    if (!parsed.data.id || !store.log().some((entry) => entry.id === parsed.data.id)) { emit("never"); return fail("That rule firing was not found in your account.", "not_found"); }
    if (!account.verbs.includes("mail_send")) { emit("never"); return fail("This account has no mail_send permission, so the firing was not undone.", "permission_missing"); }
    let session: MailSession | undefined;
    try {
      if (deps.ruleActions) {
        const undone = await undoLocalRuleFiring(store, parsed.data.id, await deps.ruleActions(account));
        emit(undone ? "do" : "never"); return undone ? done("Undid that mail rule firing.", "rule_undo") : fail("That firing could not be undone.", "unavailable");
      }
      const secret = secretFor(actor, account.id, "mail_send");
      const open = deps.openSession ?? ((creds: MailCreds, acct: LinkedAccountWire) => openMailSessionFor(actor, acct, "mail_send", { write: true, intents: createSendIntentStore(actor.id, acct.id) }));
      if (secret === null && !deps.openSession) throw new Error("permission missing");
      session = await open({ user: account.account, secret: secret ?? "" }, account);
      const actions = {
        label: async (id: string, label: string) => { if (!session?.ruleLabel) throw new Error("unsupported"); await session.ruleLabel(id, label); },
        unlabel: async (id: string, label: string, at?: MovedTo) => { if (!session?.ruleUnlabel) throw new Error("unsupported"); await session.ruleUnlabel(id, label, at); },
        move: async (id: string, folder: string) => { if (!session?.ruleMove) throw new Error("unsupported"); await session.ruleMove(id, folder); },
        restoreMove: async (id: string, folder?: string, at?: MovedTo) => { if (!session?.ruleRestoreMove) throw new Error("unsupported"); await session.ruleRestoreMove(id, folder, at); },
        archive: async (id: string) => { if (!session?.ruleArchive) throw new Error("unsupported"); await session.ruleArchive(id); },
        unarchive: async (id: string, at?: MovedTo) => { if (!session?.ruleUnarchive) throw new Error("unsupported"); await session.ruleUnarchive(id, at); },
      };
      const undone = await undoLocalRuleFiring(store, parsed.data.id, actions);
      emit(undone ? "do" : "never"); return undone ? done("Undid that mail rule firing.", "rule_undo") : fail("That firing could not be undone.", "unavailable");
    } catch { emit("never"); return fail("That firing could not be undone because its mail write adapter is unavailable.", "unavailable"); }
    finally { if (session) await session.close().catch(() => {}); }
  }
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
  const chosen = namedRows(rows, parsed.data);
  if (!chosen) { emit("never"); return fail(selected.length ? STALE_LIST : NO_LIST, "bad_arguments"); }
  const plan = planUnsubscribe(candidates(chosen));
  const rowById = new Map(plan.items.map((item, i) => [item.id, chosen[i]]));
  const validTargets = plan.items.filter((x) => x.method === "one_click" || x.method === "mailto");
  if (!validTargets.length) { emit("never", plan.items.length); return done(plan.items.map((item) => `${rowById.get(item.id)?.name || item.sender}: not done, ${item.method === "none" ? "unsubscribe copy is not ready" : "no request was sent"}.`).join("\n"), "unsubscribe", plan.items.length); }
  const hash = approvalHash(account.id, plan);
  if (input.approved !== true) {
    parkSend(hash); emit("ask", plan.items.length);
    return outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "failed", via: "tool_call", args: { action: "unsubscribe" }, durationMs: 0, errorCode: "confirm_needed", userMessage: `Request unsubscribe for:\n${plan.items.map((item) => approvalDestination(item, senderLabel(rowById.get(item.id), item.sender))).join("\n")}\nThis request cannot be undone. Nothing will be sent until you say yes.` } as Parameters<typeof outcomeOf>[0]);
  }
  if (!claimSend(hash)) { emit("ask", plan.items.length); return outcomeOf({ callId, packageId: MAIL_LISTS_TOOL_ID, status: "failed", via: "tool_call", args: { action: "unsubscribe" }, durationMs: 0, errorCode: "confirm_needed", userMessage: `The unsubscribe destinations changed or this approval was already used. Please approve the current list:\n${plan.items.map((item) => `${senderLabel(rowById.get(item.id), item.sender)}: ${item.method === "one_click" || item.method === "mailto" ? targetWhere(item) : "copy is not ready"}`).join("\n")}` } as Parameters<typeof outcomeOf>[0]); }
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
    const toList = [to]; const body = UNSUBSCRIBE_MAIL_BODY;
    try {
      const sentHash = sendArgsHash({ account: sender.id, to: toList, subject, body });
      parkSend(sentHash);
      const sent = await performMailWrite({ session, action: "send", personId: actor.id, band, stepId: callId, accountId: sender.id, to: toList, subject, body, decision: writeDecision.decision, approved: true, claimedHash: sentHash });
      if (sent.status !== "sent") throw new Error("mail_send did not complete");
    } finally { await session.close().catch(() => {}); }
  } });
  const doneIds = new Set(result.done); const refusedById = new Map([...refused, ...result.refused].map((x) => [x.id, x.reason]));
  const text = plan.items.map((item) => { const row = rowById.get(item.id); const name = row?.name || item.sender; return doneIds.has(item.id) ? `${name}: unsubscribe request sent to ${targetWhere(item)}.` : `${name}: not done, ${refusedById.get(item.id) ?? "request not sent"}.`; }).join("\n");
  if (doneIds.size === 0) return fail(text, "unsubscribe_not_sent");
  return done(text, "unsubscribe", doneIds.size);
}
