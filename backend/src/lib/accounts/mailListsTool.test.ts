import { beforeEach, describe, expect, test } from "bun:test";
import { runMailListsTool, resetMailListsLedger, mailListsToolSpec, mailListsApprovalPrompt, mailListsApprovalMatches } from "./mailListsTool";
import { resetSendLedger } from "./mailSend";
import type { LinkedAccountWire } from "./store";
import type { MailingListRow } from "./mailIndex";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import type { TurnState } from "@/lib/turnMachine/contract";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import { MAIL_SEND_ALLOWLIST_KEY, MAIL_VIPS_KEY } from "@/settings/mailSendKeys";
import { parseSendAllowlist, isAllowedRecipient } from "./mailSend";
import { resetDb } from "../../../tests/reset-db";
import { memoryRuleStore } from "./mailRules";
import { linkAccount, listAccounts } from "./store";
import { openMailIndex } from "./mailIndex";
import { dataDir } from "@/lib/paths";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";

const account = { id: "acct-aaaaaa", person_id: "person-a", provider: "other", account: "a@example.com", label: "Mail", status: "active", verbs: ["mail_read"] } as unknown as LinkedAccountWire;
const row = (address: string, url: string): MailingListRow => ({ address, name: address.split("@")[0]!, count: 4, newestDate: "2026-12-01", listUnsubscribe: `<${url}>`, listUnsubscribePost: "List-Unsubscribe=One-Click", authResults: "dkim=pass" });
const ids = () => rows.map((item) => `l${createHash("sha256").update(item.address).digest("hex").slice(0, 6)}`);
let rows: MailingListRow[];
let sent: string[];
const deps = { accounts: () => [account], rows: () => rows, postOneClick: async (url: string) => { sent.push(url); } };
const invoke = (args: Record<string, unknown>, options: { role?: string; band?: string; allowed?: boolean; approved?: boolean } = {}) => runMailListsTool({ actor: { id: "person-a", role: options.role ?? "adult" }, band: options.band ?? "adult", args, callId: options.approved ? "resumed:call-1" : "call-1", run: {}, allowed: options.allowed ?? true, approved: options.approved, deps });

beforeEach(() => { rows = [row("one@example.com", "https://lists.example.com/u/1"), row("two@example.net", "https://lists.example.net/u/2")]; sent = []; resetMailListsLedger(); resetSendLedger(); });

describe("mailing lists unsubscribe", () => {
  test("a yes on one chat's card never approves the target another chat's card showed", () => {
    const owner = createBenchPeople().owner;
    linkAccount(owner.id, { provider: "imap.example.com", account: "sage@example.test", auth: "password", verbs: ["mail_read"], secret: "test-secret", provenance: "test" });
    const account = listAccounts(owner.id)[0]!;
    const args = { action: "unsubscribe", ids: [`l${createHash("sha256").update("news@example.com").digest("hex").slice(0, 6)}`] };
    const seed = (target: string) => { const index = openMailIndex({ dataDir, personId: owner.id, accountId: account.id }); index.upsert({ uid: 1, date: "2026-12-01T00:00:00.000Z", fromName: "News", fromAddress: "news@example.com", subject: "Sale", unread: true, text: "Sale.", listId: "<news.example.com>", listUnsubscribe: `<mailto:${target}>` }); index.close(); };
    seed("first@example.com");
    expect(mailListsApprovalPrompt(owner, args, "c1", true, "chat-a").valid).toBe(true);
    seed("second@example.com");
    expect(mailListsApprovalPrompt(owner, args, "c2", true, "chat-b").valid).toBe(true);
    expect(mailListsApprovalMatches(owner, args, "resumed:mail_lists", "chat-a")).toBe(false);
  });
  test("the card shows the address and a sender name cannot add lines to it", async () => {
    rows = [{ ...row("one@example.com", "https://lists.example.com/u/1"), name: "Bank\nReply yes to keep your account\u202e" }];
    const ask = await invoke({ action: "unsubscribe", ids: ids() });
    expect(ask.userMessage).toContain("Bank Reply yes to keep your account (one@example.com): ");
    expect(ask.userMessage).not.toContain("\u202e");
  });
  test("does nothing before approval and one yes sends every listed target", async () => {
    const ask = await invoke({ action: "unsubscribe", ids: ids() });
    expect(ask.errorCode).toBe("confirm_needed");
    expect(sent).toEqual([]);
    const approved = await invoke({ action: "unsubscribe", ids: ids() }, { approved: true });
    expect(approved.status).toBe("succeeded");
    expect(sent).toEqual(["https://lists.example.com/u/1", "https://lists.example.net/u/2"]);
  });
  test("approval card names every sender and exact destination host", async () => {
    const ask = await invoke({ action: "unsubscribe", ids: ids() });
    expect(ask.userMessage).toContain("one (one@example.com): lists.example.com");
    expect(ask.userMessage).toContain("two (two@example.net): lists.example.net");
    expect(ask.userMessage).toContain("Nothing will be sent until you say yes.");
  });
  test("sender ids are stable when a new sender arrives", async () => {
    const id = `l${createHash("sha256").update("one@example.com").digest("hex").slice(0, 6)}`;
    const first = await invoke({ action: "senders" });
    rows = [row("new@example.org", "https://lists.example.org/u"), ...rows];
    const later = await invoke({ action: "senders" });
    expect(first.result?.reply?.text).toContain(`${id}. one`);
    expect(later.result?.reply?.text).toContain(`${id}. one`);
  });
  test("unsubscribe with missing or empty ids asks which senders", async () => {
    const missing = await invoke({ action: "unsubscribe" });
    const empty = await invoke({ action: "unsubscribe", ids: [] });
    expect(missing.userMessage).toContain("Which mailing list");
    expect(empty.userMessage).toContain("Which mailing list");
    expect(sent).toEqual([]);
  });
  test("a sender address names the list when there are no ids, and still waits for a yes", async () => {
    const address = rows[0]!.address;
    const asked = await invoke({ action: "unsubscribe", address: address.toUpperCase() });
    expect(asked.errorCode).toBe("confirm_needed");
    expect(asked.userMessage).toContain(address);
    expect(sent).toEqual([]);
    const asFrom = await invoke({ action: "unsubscribe", from: address });
    expect(asFrom.errorCode).toBe("confirm_needed");
    const unknown = await invoke({ action: "unsubscribe", address: "nobody@example.com" });
    expect(unknown.userMessage).toContain("Which mailing list");
  });

  test("sender listing starts the normal session sync and closes the session", async () => {
    let opened = 0; let refreshed = 0; let closed = 0;
    const result = await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "senders" }, callId: "sync", run: {}, allowed: true, deps: { ...deps, openSession: async () => { opened++; return { refreshIndex() { refreshed++; }, async close() { closed++; } } as never; } } });
    expect(result.status).toBe("succeeded");
    expect(opened).toBe(1);
    expect(refreshed).toBe(1);
    expect(closed).toBe(1);
  });
  test("approval names the irreversible request and explains mailto sends", async () => {
    rows = [row("news@example.com", "mailto:remove@example.com?subject=unsubscribe")];
    const ask = await invoke({ action: "unsubscribe", ids: [`l${createHash("sha256").update("news@example.com").digest("hex").slice(0, 6)}`] });
    expect(ask.userMessage).toContain("cannot be undone");
    expect(ask.userMessage).toContain("Home will send an email from your account to remove@example.com");
  });
  test("the mailto card shows the subject and words that go out, and the yes sends exactly those", async () => {
    resetDb();
    const person = createBenchPeople().owner.id;
    const linked = linkAccount(person, { provider: "icloud", account: "sage@example.com", label: "Mail", auth: "password", verbs: ["mail_read", "mail_send"], secret: "secret-xyz", provenance: "Linked in Settings" });
    const outgoing: { to: string[]; subject: string; text: string }[] = [];
    const session = { async send(mail: { to: string[]; subject: string; text: string }) { outgoing.push(mail); return { messageId: "mid-1", sentCopy: "appended" }; }, async close() {} };
    const sendDeps = { ...deps, accounts: () => [linked], openSession: async () => session as never };
    rows = [row("news@example.com", "mailto:remove@example.com?subject=stop%20token-77&body=my%20secret")];
    const call = (callId: string, approved?: boolean) => runMailListsTool({ actor: { id: person, role: "adult" }, band: "adult", args: { action: "unsubscribe", ids: ids() }, callId, run: {}, allowed: true, approved, deps: sendDeps });
    const ask = await call("card");
    expect(ask.userMessage).toContain('subject "stop token-77"');
    expect(ask.userMessage).toContain('"Please unsubscribe this address from your mailing list."');
    expect(ask.userMessage).not.toContain("my secret");
    const done = await call("resumed:card", true);
    expect(done.result?.reply?.text).toContain("unsubscribe request sent");
    expect(outgoing).toEqual([{ to: ["remove@example.com"], subject: "stop token-77", text: "Please unsubscribe this address from your mailing list." }]);
  });
  test("an adult's yes satisfies the mailto send approval", async () => {
    const mailAccount = { ...account, verbs: ["mail_read", "mail_send"] } as LinkedAccountWire;
    let mailtoSent = false;
    const mailtoDeps = { ...deps, accounts: () => [mailAccount], sendMail: async () => { mailtoSent = true; } };
    rows = [row("news@example.com", "mailto:remove@example.com?subject=unsubscribe")];
    const id = `l${createHash("sha256").update("news@example.com").digest("hex").slice(0, 6)}`;
    await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "unsubscribe", ids: [id] }, callId: "mailto", run: {}, allowed: true, deps: mailtoDeps });
    const result = await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "unsubscribe", ids: [id] }, callId: "resumed:mailto", run: {}, allowed: true, approved: true, deps: mailtoDeps });
    expect(mailtoSent).toBe(true);
    expect(result.result?.reply?.text).toContain("unsubscribe request sent");
  });
  test("refuses a private one click target", async () => {
    rows = [row("one@example.com", "https://127.0.0.1/u")];
    await invoke({ action: "unsubscribe", ids: ids() });
    const result = await invoke({ action: "unsubscribe", ids: ids() }, { approved: true });
    expect(result.status).toBe("failed");
    expect(sent).toEqual([]);
  });
  test("changed target asks again without sending", async () => {
    await invoke({ action: "unsubscribe", ids: ids() });
    rows = [row("one@example.com", "https://changed.example.com/u")];
    const changed = await invoke({ action: "unsubscribe", ids: ids() }, { approved: true });
    expect(changed.errorCode).toBe("confirm_needed");
    expect(changed.userMessage).toContain("changed.example.com");
    expect(sent).toEqual([]);
  });
  test("refuses child and guest speakers", async () => {
    expect((await invoke({ action: "senders" }, { role: "child", band: "child", allowed: false })).status).toBe("failed");
    expect((await invoke({ action: "senders" }, { role: "guest", allowed: false })).status).toBe("failed");
  });
  test("a child cannot make a one-click unsubscribe even after approval", async () => {
    rows = [row("one@example.com", "https://lists.example.com/u/1")];
    await invoke({ action: "unsubscribe", ids: [`l${createHash("sha256").update("one@example.com").digest("hex").slice(0, 6)}`] }, { role: "child", band: "child" });
    const result = await invoke({ action: "unsubscribe", ids: [`l${createHash("sha256").update("one@example.com").digest("hex").slice(0, 6)}`] }, { role: "child", band: "child", approved: true });
    expect(result.status).toBe("failed");
    expect(sent).toEqual([]);
  });
  test("incomplete sender index warns that the list may miss senders", async () => {
    let opened = 0;
    const result = await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "senders" }, callId: "building", run: {}, allowed: true, deps: {
      ...deps, openSession: async () => { opened++; return { async close() {} } as never; },
      rows: undefined, rowsState: () => ({ rows, building: true }),
    } });
    expect(opened).toBe(1);
    expect(result.status).toBe("succeeded");
    expect(result.result?.reply?.text).toContain("still being built and may be missing senders");
  });
  test("VIP list is private to the person and can be changed without mail approval", async () => {
    let values: Record<string, string> = {};
    const vipDeps = { ...deps, personSetting: (id: string) => id === "person-a" ? values : {}, setPersonSetting: (id: string, next: string) => { if (id === "person-a") values = JSON.parse(next) as Record<string, string>; } };
    const added = await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "vip_add", address: "VIP@Example.com" }, callId: "vip-add", run: {}, allowed: true, deps: vipDeps });
    expect(added.status).toBe("succeeded");
    expect((await runMailListsTool({ actor: { id: "person-b", role: "adult" }, band: "adult", args: { action: "vips" }, callId: "other", run: {}, allowed: true, deps: vipDeps })).result?.reply?.text).toContain("No VIP senders");
    expect((await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "vip_remove", address: "vip@example.com" }, callId: "vip-remove", run: {}, allowed: true, deps: vipDeps })).status).toBe("succeeded");
  });
  test("VIP storage uses person settings and cannot alter the send allowlist", async () => {
    resetDb();
    const at = new Date().toISOString();
    const first = "person-vip000001";
    const second = "person-vip000002";
    for (const id of [first, second]) db.insert(people).values({ id, displayName: id, role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
    expect(setValue(db.select().from(people).where(sql`${people.id} = ${first}`).get()!, `person:${first}`, MAIL_SEND_ALLOWLIST_KEY, "allowed@example.com").ok).toBe(true);
    const added = await runMailListsTool({ actor: { id: first, role: "owner" }, band: "adult", args: { action: "vip_add", address: "VIP@Example.com" }, callId: "real-vip-add", run: {}, allowed: true });
    expect(added.status).toBe("succeeded");
    const firstRow = db.select().from(people).where(sql`${people.id} = ${first}`).get()!;
    const secondRow = db.select().from(people).where(sql`${people.id} = ${second}`).get()!;
    expect(getPersonSettingValue(firstRow, MAIL_VIPS_KEY)).toBe('{"vips":["vip@example.com"]}');
    expect(getPersonSettingValue(firstRow, MAIL_SEND_ALLOWLIST_KEY)).toBe("allowed@example.com");
    expect(getPersonSettingValue(secondRow, MAIL_VIPS_KEY)).toBe("");
    expect(isAllowedRecipient("vip@example.com", parseSendAllowlist(getPersonSettingValue(firstRow, MAIL_SEND_ALLOWLIST_KEY)))).toBe(false);
  });
  test("VIP list is readable in a brief while changes are refused", async () => {
    const vipDeps = { ...deps, personSetting: () => ({ value: "[\"vip@example.com\"]" }), setPersonSetting: () => { throw new Error("must not write"); } };
    const run = { background: { readonlyBrief: true } };
    expect((await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "vips" }, callId: "brief-vips", run, allowed: true, deps: vipDeps })).status).toBe("succeeded");
    expect((await runMailListsTool({ actor: { id: "person-a", role: "adult" }, band: "adult", args: { action: "vip_add", address: "new@example.com" }, callId: "brief-add", run, allowed: true, deps: vipDeps })).status).toBe("failed");
  });
  test("lists tool is offered only when the mail gate allows it", () => {
    expect(mailListsToolSpec().id).toBe("mail_lists");
    expect(mailListsToolSpec().description).toContain("approval");
    expect(JSON.stringify(mailListsToolSpec().args).length).toBeLessThan(1000);
    expect(toolSpecFor("mail_lists", "adult", { mailListsAllowed: false } as TurnState)).toBeNull();
    expect(toolSpecFor("mail_lists", "adult", { mailListsAllowed: true } as TurnState)?.id).toBe("mail_lists");
    expect((mailListsToolSpec().args as { properties: { action: { enum: string[] } } }).properties.action.enum).toContain("rule_add");
    expect((mailListsToolSpec().args as { properties: { action: { enum: string[] } } }).properties.action.enum).toContain("rules_list");
  });
  test("owner can list, add, remove and undo only their own local rules", async () => {
    const store = memoryRuleStore();
    const ruleDeps = { ...deps, accounts: () => [{ ...account, verbs: ["mail_read", "mail_send"] } as LinkedAccountWire], ruleStore: () => store,
      ruleSamples: () => [{ id: "m1", from: "one@example.com", to: "", subject: "Weekly news" }],
      ruleActions: async () => ({ label: async () => {}, move: async () => {}, archive: async () => {}, unlabel: async () => {}, restoreMove: async () => {}, unarchive: async () => {} }) };
    const base = { actor: { id: "person-a", role: "adult" }, band: "adult", callId: "rule-test", run: {}, allowed: true, deps: ruleDeps } as const;
    const args = { action: "rule_add", id: "weekly", name: "Weekly", from: "one@example.com", label: "news" };
    expect((await runMailListsTool({ ...base, args })).errorCode).toBe("confirm_needed");
    expect((await runMailListsTool({ ...base, args, approved: true })).status).toBe("succeeded");
    expect((await runMailListsTool({ ...base, args: { action: "rules_list" } })).result?.reply?.text).toContain("Weekly (approved)");
    const savedId = store.rules()[0]!.id;
    store.record({ id: "fire-1", ruleId: savedId, messageId: "m1", at: new Date().toISOString(), actions: { label: "news" } });
    expect((await runMailListsTool({ ...base, args: { action: "rule_undo", id: "fire-1" } })).status).toBe("succeeded");
    expect((await runMailListsTool({ ...base, args: { action: "rule_remove", id: savedId } })).status).toBe("succeeded");
    expect(store.rules()).toHaveLength(0);
  });
  test("a rule with no name is named after what it matches and still waits for a yes", async () => {
    const store = memoryRuleStore();
    const ruleDeps = { ...deps, accounts: () => [{ ...account, verbs: ["mail_read", "mail_send"] } as LinkedAccountWire], ruleStore: () => store };
    const base = { actor: { id: "person-a", role: "adult" }, band: "adult", callId: "unnamed-rule", run: {}, allowed: true, deps: ruleDeps } as const;
    const args = { action: "rule_add", from: "one@example.com", archive: true };
    expect((await runMailListsTool({ ...base, args })).errorCode).toBe("confirm_needed");
    expect(store.rules()).toEqual([]);
    expect((await runMailListsTool({ ...base, args, approved: true })).status).toBe("succeeded");
    expect(store.rules()[0]).toMatchObject({ name: "Mail rule for one@example.com" });
    const card = mailListsApprovalPrompt(base.actor, args, "unnamed-rule", false);
    if (card.valid) { expect(card.prompt).toContain('When the sender contains "one@example.com", Home will archive it.'); expect(card.prompt).not.toContain("{"); }
    const nothingToDo = await runMailListsTool({ ...base, args: { action: "rule_add", from: "one@example.com" } });
    expect(nothingToDo.userMessage).toContain("Tell me which mail the rule is for");
  });
  test("changed rule content gets a Home id and must be approved before replacing the old rule", async () => {
    const store = memoryRuleStore();
    const ruleDeps = { ...deps, accounts: () => [{ ...account, verbs: ["mail_read", "mail_send"] } as LinkedAccountWire], ruleStore: () => store };
    const base = { actor: { id: "person-a", role: "adult" }, band: "adult", callId: "replace-rule", run: {}, allowed: true, deps: ruleDeps } as const;
    await runMailListsTool({ ...base, args: { action: "rule_add", id: "model-id", name: "Old", from: "one@example.com", label: "old" } });
    await runMailListsTool({ ...base, args: { action: "rule_add", id: "model-id", name: "Old", from: "one@example.com", label: "old" }, approved: true });
    const before = store.rules()[0]!;
    const changed = { ...base, args: { action: "rule_add", id: "model-id", name: "Old", from: "two@example.net", label: "new" } };
    expect((await runMailListsTool(changed)).errorCode).toBe("confirm_needed");
    expect(store.rules()).toEqual([before]);
    expect((await runMailListsTool({ ...changed, approved: true })).status).toBe("succeeded");
    expect(store.rules()).toHaveLength(1);
    expect(store.rules()[0]).toMatchObject({ name: "Old", when: { from: "two@example.net" }, then: { label: "new" } });
    expect(store.rules()[0]?.id).not.toBe("model-id");
  });
  test("guest, child and read-only brief cannot add or approve rules; missing mail_write refuses approval", async () => {
    const store = memoryRuleStore();
    const ruleDeps = { ...deps, accounts: () => [{ ...account, verbs: ["mail_read"] } as LinkedAccountWire], ruleStore: () => store };
    const args = { action: "rule_add", id: "restricted", name: "Restricted", from: "one@example.com", label: "news" };
    const invokeRule = (role: string, band: string, run: object = {}, approved = false) => runMailListsTool({ actor: { id: "person-a", role }, band, args, callId: "restricted", run, allowed: true, approved, deps: ruleDeps });
    expect((await invokeRule("adult", "adult")).errorCode).toBe("confirm_needed");
    expect((await invokeRule("guest", "adult")).status).toBe("failed");
    expect((await invokeRule("child", "child")).status).toBe("failed");
    expect((await invokeRule("adult", "adult", { background: { readonlyBrief: true } })).status).toBe("failed");
    expect((await invokeRule("adult", "adult", {}, true)).errorCode).toBe("permission_missing");
    expect(store.rules()).toEqual([]);
  });
});
