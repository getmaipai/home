import { beforeEach, describe, expect, test } from "bun:test";
import { runMailListsTool, resetMailListsLedger, mailListsToolSpec } from "./mailListsTool";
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

const account = { id: "acct-aaaaaa", person_id: "person-a", provider: "other", account: "a@example.com", label: "Mail", status: "active", verbs: ["mail_read"] } as unknown as LinkedAccountWire;
const row = (address: string, url: string): MailingListRow => ({ address, name: address.split("@")[0]!, count: 4, newestDate: "2026-12-01", listUnsubscribe: `<${url}>`, listUnsubscribePost: "List-Unsubscribe=One-Click", authResults: "dkim=pass" });
const ids = () => rows.map((item) => `l${createHash("sha256").update(item.address).digest("hex").slice(0, 6)}`);
let rows: MailingListRow[];
let sent: string[];
const deps = { accounts: () => [account], rows: () => rows, postOneClick: async (url: string) => { sent.push(url); } };
const invoke = (args: Record<string, unknown>, options: { role?: string; band?: string; allowed?: boolean; approved?: boolean } = {}) => runMailListsTool({ actor: { id: "person-a", role: options.role ?? "adult" }, band: options.band ?? "adult", args, callId: options.approved ? "resumed:call-1" : "call-1", run: {}, allowed: options.allowed ?? true, approved: options.approved, deps });

beforeEach(() => { rows = [row("one@example.com", "https://lists.example.com/u/1"), row("two@example.net", "https://lists.example.net/u/2")]; sent = []; resetMailListsLedger(); resetSendLedger(); });

describe("mailing lists unsubscribe", () => {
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
    expect(ask.userMessage).toContain("one: lists.example.com");
    expect(ask.userMessage).toContain("two: lists.example.net");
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
    expect(missing.userMessage).toContain("Which senders");
    expect(empty.userMessage).toContain("Which senders");
    expect(sent).toEqual([]);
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
  });
});
