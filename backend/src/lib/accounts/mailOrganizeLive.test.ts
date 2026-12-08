import { describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { listJournal, undoJournalBatch } from "./changeJournal";
import { HEADER_FIELDS } from "./mailHeaders";
import { MailError } from "./mailSession";
import { applyOrganizePlan, planOrganize } from "./mailOrganizeApply";
import { openImapOrganizeSession, type ImapOrganizeLike } from "./imapOrganize";
import { buildRestoreRunners } from "./restoreRecipes";
import { openGraphOrganizeSession } from "./graphOrganize";
import { applyLocalRules, applyRulePlan, planRules, type MailRule } from "./mailRules";
import { deleteLocalRules, openLocalRuleStore } from "./mailRulesStore";
import { journalRunnersFor } from "./journalRunners";
import { openOrganizeSessionFor } from "./organizeSessions";
import { linkAccount } from "./store";
// MAIL-ANALYZE-06: the real mail organize path. Live IMAP (imapflow header fetch, move, flag, delete-to-Trash) and Graph
// write adapters behind the journal, a persistent store for local rules, and the mail undo runners opening a real
// session instead of throwing "not connected yet". Fakes stand in for imapflow and for Graph's fetch; no network.

resetDb();
function person(name: string) {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: name, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get();
}
const SAGE = person("sage");
const TAINT = { untrusted: true, private: true };

// ------------------------------------------------------------------ IMAP ----

interface FakeMsg { uid: number; messageId: string; flags: string[]; from: string; subject: string; listId?: string }
const raw = (m: FakeMsg) =>
  `From: ${m.from}\r\nSubject: ${m.subject}\r\nDate: Mon, 02 Nov 2026 10:00:00 +0000\r\nMessage-ID: ${m.messageId}\r\n${m.listId ? `List-Id: ${m.listId}\r\n` : ""}\r\n`;

/** An in-memory imapflow: folders of messages, a current mailbox set by the lock, uids that change when a message moves. */
function fakeImap(boxes: Record<string, FakeMsg[]>, opts: { failConnect?: boolean; trashSpecialUse?: string | null } = {}) {
  const store = new Map(Object.entries(boxes).map(([k, v]) => [k, v.map((m) => ({ ...m, flags: [...m.flags] }))]));
  const calls: string[] = [];
  const fetchQueries: unknown[] = [];
  let current = "";
  let nextUid = 1000;
  const uidsOf = (range: string | number[]): number[] => (Array.isArray(range) ? range : String(range).split(",").map(Number));
  const client: ImapOrganizeLike = {
    async connect() { calls.push("connect"); if (opts.failConnect) throw Object.assign(new Error("boom"), { code: "ECONNREFUSED" }); },
    async list() {
      calls.push("list");
      return [...store.keys()].map((path) => ({ path, specialUse: path === "Trash" && opts.trashSpecialUse !== null ? (opts.trashSpecialUse ?? "\\Trash") : undefined }));
    },
    async getMailboxLock(path) { calls.push(`lock ${path}`); current = path; return { release() { calls.push(`release ${path}`); } }; },
    async search(criteria) {
      const msgs = store.get(current) ?? [];
      const header = (criteria as { header?: Record<string, string> }).header;
      if (header?.["message-id"]) return msgs.filter((m) => m.messageId === header["message-id"]).map((m) => m.uid);
      return msgs.map((m) => m.uid);
    },
    async *fetch(range, query) {
      fetchQueries.push(query);
      const want = new Set(uidsOf(range));
      for (const m of store.get(current) ?? []) {
        if (!want.has(m.uid)) continue;
        yield { uid: m.uid, flags: new Set(m.flags), headers: Buffer.from(raw(m)) };
      }
    },
    async messageMove(range, destination) {
      calls.push(`move ${range} ${current}->${destination}`);
      const from = store.get(current) ?? [];
      const to = store.get(destination);
      if (!to) return false;
      const uidMap = new Map<number, number>();
      for (const uid of uidsOf(range)) {
        const at = from.findIndex((m) => m.uid === uid);
        if (at < 0) continue;
        const [m] = from.splice(at, 1);
        const moved = { ...m!, uid: ++nextUid };
        uidMap.set(uid, moved.uid);
        to.push(moved);
      }
      return { path: current, destination, uidMap };
    },
    async messageFlagsAdd(range, flags) { calls.push(`flags+ ${range} ${flags.join(",")}`); for (const m of store.get(current) ?? []) if (uidsOf(range).includes(m.uid)) for (const f of flags) if (!m.flags.includes(f)) m.flags.push(f); return true; },
    async messageFlagsRemove(range, flags) { calls.push(`flags- ${range} ${flags.join(",")}`); for (const m of store.get(current) ?? []) if (uidsOf(range).includes(m.uid)) m.flags = m.flags.filter((f) => !flags.includes(f)); return true; },
    async logout() { calls.push("logout"); },
  };
  return { client, store, calls, fetchQueries };
}

const msg = (uid: number, id: string, extra: Partial<FakeMsg> = {}): FakeMsg => ({ uid, messageId: `<${id}@example.com>`, flags: [], from: "Shop <deals@shop.example.net>", subject: `Offer ${id}`, ...extra });
const CREDS = { user: "marlow@example.com", secret: "app-password" };
const PRESET = { host: "imap.example.com", port: 993, secure: true };
const open = (boxes: Record<string, FakeMsg[]>, o?: Parameters<typeof fakeImap>[1]) => {
  const fake = fakeImap(boxes, o);
  return { fake, session: openImapOrganizeSession(CREDS, PRESET, { createClient: () => fake.client }) };
};

describe("live IMAP organize adapter", () => {
  test("a connect failure is a MailError kind and nothing else is called", async () => {
    const { fake, session } = open({ INBOX: [msg(1, "a")] }, { failConnect: true });
    await expect(session).rejects.toBeInstanceOf(MailError);
    expect(fake.calls).toEqual(["connect"]);
  });

  test("header pages come newest first with the message-id as the id, headers only, and a cursor to the next page", async () => {
    const { fake, session } = open({ INBOX: [msg(1, "old"), msg(2, "mid", { listId: "<news.shop.example.net>" }), msg(3, "new")] });
    const s = await session;
    const first = await s.page(null, 2);
    expect(first.records.map((r) => r.id)).toEqual(["<new@example.com>", "<mid@example.com>"]);
    expect(first.records[1]!.headers.listId).toContain("news.shop.example.net");
    expect(first.records[0]!.address).toBe("deals@shop.example.net");
    expect(first.next).not.toBeNull();
    const second = await s.page(first.next, 2);
    expect(second.records.map((r) => r.id)).toEqual(["<old@example.com>"]);
    expect(second.next).toBeNull();
    // Headers only: the fetch asks for the header fields and the flags, never a body or the whole source.
    for (const q of fake.fetchQueries as { headers?: unknown; source?: unknown; bodyParts?: unknown }[]) {
      expect(q.source).toBeUndefined();
      expect(q.bodyParts).toBeUndefined();
      expect(q.headers).toEqual(expect.arrayContaining([...HEADER_FIELDS]));
    }
    await s.close();
    expect(fake.calls.at(-1)).toBe("logout");
  });

  test("locate finds each message in whichever folder holds it and leaves out the ones that are gone", async () => {
    const { session } = open({ INBOX: [msg(1, "a", { flags: ["\\Seen"] })], Promotions: [msg(9, "b")], Trash: [] });
    const s = await session;
    const found = await s.locate(["<a@example.com>", "<b@example.com>", "<gone@example.com>"]);
    expect(found).toEqual([
      { id: "<a@example.com>", folder: "INBOX", flags: ["\\Seen"] },
      { id: "<b@example.com>", folder: "Promotions", flags: [] },
    ]);
  });

  test("moveMessage moves by message-id inside the named folder; a message that is not there is a conflict, not a guess", async () => {
    const { fake, session } = open({ INBOX: [msg(1, "a")], Promotions: [] });
    const s = await session;
    await s.moveMessage("<a@example.com>", "INBOX", "Promotions");
    expect(fake.store.get("INBOX")).toEqual([]);
    expect(fake.store.get("Promotions")!.map((m) => m.messageId)).toEqual(["<a@example.com>"]);
    // The moved message has a new uid; moving it back works from the message-id alone.
    await s.moveMessage("<a@example.com>", "Promotions", "INBOX");
    expect(fake.store.get("INBOX")!.map((m) => m.messageId)).toEqual(["<a@example.com>"]);
    await expect(s.moveMessage("<zzz@example.com>", "INBOX", "Promotions")).rejects.toMatchObject({ kind: "conflict" });
    await expect(s.moveMessage("<a@example.com>", "INBOX", "NoSuchFolder")).rejects.toBeInstanceOf(Error);
  });

  test("setFlags adds and removes flags on one message by message-id", async () => {
    const { fake, session } = open({ INBOX: [msg(1, "a", { flags: ["\\Seen"] })] });
    const s = await session;
    await s.setFlags("INBOX", "<a@example.com>", ["\\Flagged"], ["\\Seen"]);
    expect(fake.store.get("INBOX")![0]!.flags).toEqual(["\\Flagged"]);
  });

  test("the Trash folder is the one the server marks \\Trash, with the name Trash as the fallback", async () => {
    const marked = await (await open({ INBOX: [], Trash: [] }).session).trashFolder();
    expect(marked).toBe("Trash");
    const bare = await (await open({ INBOX: [], Trash: [] }, { trashSpecialUse: null }).session).trashFolder();
    expect(bare).toBe("Trash");
    const gmail = fakeImap({ INBOX: [], "[Gmail]/Bin": [] });
    gmail.client.list = async () => [{ path: "INBOX" }, { path: "[Gmail]/Bin", specialUse: "\\Trash" }];
    const s = await openImapOrganizeSession(CREDS, PRESET, { createClient: () => gmail.client });
    expect(await s.trashFolder()).toBe("[Gmail]/Bin");
  });

  test("through the journal: delete means a move to Trash with a snapshot first, no expunge anywhere, and one undo puts it back", async () => {
    const { fake, session } = open({ INBOX: [msg(1, "a"), msg(2, "b")], Trash: [], Promotions: [] });
    const s = await session;
    const trash = await s.trashFolder();
    const plan = planOrganize([
      { kind: "move", messageIds: ["<a@example.com>"], to: "Promotions", why: "newsletter" },
      { kind: "trash", messageIds: ["<b@example.com>"], why: "scam" },
    ], { trashFolder: trash });
    const out = await applyOrganizePlan({
      personId: SAGE.id, actionId: "act-live-1", batchId: "batch-live-1", taint: TAINT, account: "marlow@example.com",
      plan, approval: { hash: plan.hash, optOut: [] }, adapter: s,
    });
    expect(out.applied).toBe(2);
    expect(fake.store.get("Promotions")!.map((m) => m.messageId)).toEqual(["<a@example.com>"]);
    expect(fake.store.get("Trash")!.map((m) => m.messageId)).toEqual(["<b@example.com>"]);
    expect(fake.calls.some((c) => /expunge|delete/i.test(c))).toBe(false);
    expect(listJournal(SAGE.id, { batchId: "batch-live-1" }).length).toBe(2);
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-live-1", runners: buildRestoreRunners({ imap: s }) });
    expect(undone.ok).toBe(true);
    expect(fake.store.get("INBOX")!.map((m) => m.messageId).sort()).toEqual(["<a@example.com>", "<b@example.com>"]);
    expect(fake.store.get("Trash")).toEqual([]);
  });

  test("no snapshot, no write: a mailbox that cannot be read before the write changes nothing", async () => {
    const { fake, session } = open({ INBOX: [msg(1, "a")], Promotions: [] });
    const s = await session;
    s.locate = async () => { throw new Error("offline"); };
    const plan = planOrganize([{ kind: "move", messageIds: ["<a@example.com>"], to: "Promotions", why: "newsletter" }], { trashFolder: "Trash" });
    await expect(applyOrganizePlan({
      personId: SAGE.id, actionId: "act-live-2", batchId: "batch-live-2", taint: TAINT, account: "marlow@example.com",
      plan, approval: { hash: plan.hash, optOut: [] }, adapter: s,
    })).rejects.toThrow(/nothing was written/);
    expect(fake.calls.some((c) => c.startsWith("move"))).toBe(false);
  });
});


// ----------------------------------------------------------------- Graph ----


interface GCall { method: string; url: string; body: unknown; headers: Record<string, string> }
interface GMsg { id: string; folderId: string; isRead: boolean; flagged: boolean; subject: string; from: string; headers?: { name: string; value: string }[] }
const GFOLDERS = [
  { id: "f-inbox", displayName: "Inbox" },
  { id: "f-promos", displayName: "Promotions" },
  { id: "f-trash", displayName: "Deleted Items" },
];

/** A Graph mail box in memory behind an injected fetch. Immutable ids: a move keeps the message id. */
function fakeGraph(messages: GMsg[], opts: { failSecond?: boolean } = {}) {
  const calls: GCall[] = [];
  const msgs = new Map(messages.map((m) => [m.id, { ...m }]));
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body, headers: Object.fromEntries(new Headers(init?.headers ?? {}).entries()) });
    const j = (status: number, b?: unknown) => (b === undefined ? new Response(null, { status }) : new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
    const path = new URL(url).pathname.replace("/v1.0", "");
    if (method === "GET" && path === "/me/mailFolders") return j(200, { value: GFOLDERS });
    if (method === "GET" && /^\/me\/mailFolders\/[^/]+\/messages$/.test(path)) {
      const inbox = [...msgs.values()].filter((m) => m.folderId === "f-inbox");
      return j(200, { value: inbox.map((m) => ({ id: m.id, subject: m.subject, from: { emailAddress: { address: m.from, name: "Shop" } }, receivedDateTime: "2026-11-02T10:00:00Z", internetMessageHeaders: m.headers ?? [] })) });
    }
    const one = path.match(/^\/me\/messages\/([^/]+)$/);
    if (method === "GET" && one) { const m = msgs.get(decodeURIComponent(one[1]!)); return m ? j(200, { id: m.id, parentFolderId: m.folderId, isRead: m.isRead, flag: { flagStatus: m.flagged ? "flagged" : "notFlagged" } }) : j(404, {}); }
    const mv = path.match(/^\/me\/messages\/([^/]+)\/move$/);
    if (method === "POST" && mv) {
      const m = msgs.get(decodeURIComponent(mv[1]!));
      if (!m) return j(404, {});
      if (opts.failSecond && calls.filter((c) => c.method === "POST").length === 2) return j(500, {});
      m.folderId = (body as { destinationId: string }).destinationId === "deleteditems" ? "f-trash" : (body as { destinationId: string }).destinationId;
      return j(201, { id: m.id });
    }
    if (method === "PATCH" && one) {
      const m = msgs.get(decodeURIComponent(one[1]!));
      if (!m) return j(404, {});
      const b = body as { isRead?: boolean; flag?: { flagStatus: string } };
      if (b.isRead !== undefined) m.isRead = b.isRead;
      if (b.flag) m.flagged = b.flag.flagStatus === "flagged";
      return j(200, { id: m.id });
    }
    return j(404, {});
  }) as unknown as typeof fetch;
  return { fn, calls, msgs };
}
const gmsg = (id: string, extra: Partial<GMsg> = {}): GMsg => ({ id, folderId: "f-inbox", isRead: false, flagged: false, subject: `Offer ${id}`, from: "deals@shop.example.net", ...extra });
const GTOKEN = "GRAPH-ORGANIZE-TOKEN-CANARY";

describe("live Graph organize adapter", () => {
  test("header pages come from the inbox with the immutable id, only header fields, and the token never leaves the Authorization header", async () => {
    const fake = fakeGraph([gmsg("AAA", { headers: [{ name: "List-Id", value: "<news.shop.example.net>" }, { name: "List-Unsubscribe", value: "<https://shop.example.net/u?x=1>" }] }), gmsg("BBB")]);
    const s = await openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn });
    const page = await s.page(null, 10);
    expect(page.records.map((r) => r.id)).toEqual(["AAA", "BBB"]);
    expect(page.records[0]!.headers.listId).toContain("news.shop.example.net");
    expect(page.records[0]!.address).toBe("deals@shop.example.net");
    const first = fake.calls[0]!;
    expect(first.url.startsWith("https://graph.microsoft.com/v1.0/")).toBe(true);
    expect(first.headers["authorization"]).toBe(`Bearer ${GTOKEN}`);
    expect(first.headers["prefer"]).toContain("ImmutableId");
    expect(first.url).not.toContain("body");
    expect(fake.calls.every((c) => !c.url.includes(GTOKEN))).toBe(true);
  });

  test("locate reports each message's folder name and its flags, and leaves out a message that is gone", async () => {
    const fake = fakeGraph([gmsg("AAA", { isRead: true, flagged: true }), gmsg("BBB", { folderId: "f-promos" })]);
    const s = await openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn });
    expect(await s.locate(["AAA", "BBB", "ZZZ"])).toEqual([
      { id: "AAA", folder: "Inbox", flags: ["\\Seen", "\\Flagged"] },
      { id: "BBB", folder: "Promotions", flags: [] },
    ]);
  });

  test("delete is a move into Deleted Items, never a DELETE call, and the Trash name maps to that folder", async () => {
    const fake = fakeGraph([gmsg("AAA"), gmsg("BBB")]);
    const s = await openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn });
    expect(await s.trashFolder()).toBe("Deleted Items");
    await s.moveMessage("AAA", "Inbox", "Deleted Items");
    await s.moveMessage("BBB", "Inbox", "Promotions");
    expect(fake.msgs.get("AAA")!.folderId).toBe("f-trash");
    expect(fake.msgs.get("BBB")!.folderId).toBe("f-promos");
    expect(fake.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("moving from the wrong folder is a conflict and changes nothing", async () => {
    const fake = fakeGraph([gmsg("AAA", { folderId: "f-promos" })]);
    const s = await openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn });
    await expect(s.moveMessage("AAA", "Inbox", "Deleted Items")).rejects.toMatchObject({ kind: "conflict" });
    expect(fake.calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("setFlags maps \\Seen to isRead and \\Flagged to the follow-up flag; any other flag is refused", async () => {
    const fake = fakeGraph([gmsg("AAA")]);
    const s = await openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn });
    await s.setFlags("Inbox", "AAA", ["\\Seen", "\\Flagged"], []);
    expect(fake.msgs.get("AAA")).toMatchObject({ isRead: true, flagged: true });
    await s.setFlags("Inbox", "AAA", [], ["\\Flagged"]);
    expect(fake.msgs.get("AAA")!.flagged).toBe(false);
    await expect(s.setFlags("Inbox", "AAA", ["$Junk"], [])).rejects.toBeInstanceOf(Error);
  });

  test("through the journal: move, trash and flag are journaled with a snapshot first, and one undo restores folders and flags", async () => {
    const fake = fakeGraph([gmsg("AAA"), gmsg("BBB"), gmsg("CCC")]);
    const s = await openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn });
    const plan = planOrganize([
      { kind: "move", messageIds: ["AAA"], to: "Promotions", why: "newsletter" },
      { kind: "trash", messageIds: ["BBB"], why: "scam" },
      { kind: "flag", messageIds: ["CCC"], flag: "\\Flagged", why: "from a VIP" },
    ], { trashFolder: await s.trashFolder() });
    const out = await applyOrganizePlan({
      personId: SAGE.id, actionId: "act-graph-1", batchId: "batch-graph-1", taint: TAINT, account: "marlow@example.com",
      plan, approval: { hash: plan.hash, optOut: [] }, adapter: s,
    });
    expect(out.applied).toBe(3);
    expect(fake.msgs.get("AAA")!.folderId).toBe("f-promos");
    expect(fake.msgs.get("BBB")!.folderId).toBe("f-trash");
    expect(fake.msgs.get("CCC")!.flagged).toBe(true);
    const entries = listJournal(SAGE.id, { batchId: "batch-graph-1" });
    expect(entries.length).toBe(3);
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-graph-1", runners: buildRestoreRunners({ graph: s }) });
    expect(undone.ok).toBe(true);
    expect([...fake.msgs.values()].map((m) => m.folderId)).toEqual(["f-inbox", "f-inbox", "f-inbox"]);
    expect(fake.msgs.get("CCC")!.flagged).toBe(false);
    expect(fake.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("a Graph failure is a kind only and never carries the token or server text", async () => {
    const fake = fakeGraph([gmsg("AAA"), gmsg("BBB")], { failSecond: true });
    const s = await openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn });
    await s.moveMessage("AAA", "Inbox", "Promotions");
    const err = await s.moveMessage("BBB", "Inbox", "Promotions").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).not.toContain(GTOKEN);
    const broken = await openGraphOrganizeSession({ tokenSource: async () => { throw new Error("expired refresh token"); }, fetch: fake.fn });
    await expect(broken.locate(["AAA"])).rejects.toMatchObject({ kind: "not_connected" });
  });
});


// ------------------------------------------------------- persistent rules ----


const rule = (id: string, from: string, moveTo: string): MailRule => ({ id, name: `rule ${id}`, when: { from }, then: { moveTo } });

describe("persistent local rules", () => {
  test("rules, the on/off switch and the firing log survive a new store object on the same person and account", async () => {
    const a = openLocalRuleStore(SAGE.id, "acct-rules-1");
    expect(a.rules()).toEqual([]);
    expect(a.enabled()).toBe(true);
    await a.createRule(rule("r1", "deals@shop.example.net", "Promotions"));
    await a.createRule(rule("r2", "news@list.example.org", "News"));
    a.setEnabled(false);
    a.record({ ruleId: "r1", messageId: "<m1@example.com>", at: "2026-11-02T10:00:00.000Z" });
    const b = openLocalRuleStore(SAGE.id, "acct-rules-1");
    expect(b.rules().map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(b.enabled()).toBe(false);
    expect(b.log()).toEqual([{ ruleId: "r1", messageId: "<m1@example.com>", at: "2026-11-02T10:00:00.000Z" }]);
  });

  test("another account of the same person, and another person, see their own rules only", async () => {
    const other = person("marlow");
    const a = openLocalRuleStore(SAGE.id, "acct-rules-2");
    await a.createRule(rule("r1", "x@example.com", "A"));
    expect(openLocalRuleStore(SAGE.id, "acct-rules-3").rules()).toEqual([]);
    expect(openLocalRuleStore(other.id, "acct-rules-2").rules()).toEqual([]);
  });

  test("the firing log keeps the newest 200 entries", () => {
    const a = openLocalRuleStore(SAGE.id, "acct-rules-4");
    for (let i = 0; i < 230; i++) a.record({ ruleId: "r", messageId: `<m${i}@example.com>`, at: `2026-11-02T10:00:${String(i % 60).padStart(2, "0")}.000Z` });
    const log = openLocalRuleStore(SAGE.id, "acct-rules-4").log();
    expect(log.length).toBe(200);
    expect(log.at(-1)!.messageId).toBe("<m229@example.com>");
    expect(log[0]!.messageId).toBe("<m30@example.com>");
  });

  test("applyLocalRules runs against the stored set and honors the switch", async () => {
    const a = openLocalRuleStore(SAGE.id, "acct-rules-5");
    await a.createRule(rule("r1", "deals@shop.example.net", "Promotions"));
    const facts = { id: "<m1@example.com>", from: "Shop <deals@shop.example.net>", to: "marlow@example.com", subject: "Sale" };
    expect(applyLocalRules(a, facts).map((f) => f.ruleId)).toEqual(["r1"]);
    a.setEnabled(false);
    expect(applyLocalRules(openLocalRuleStore(SAGE.id, "acct-rules-5"), facts)).toEqual([]);
  });

  test("a rule plan applied through the journal is stored, and one undo restores the earlier set from the store", async () => {
    const store = openLocalRuleStore(SAGE.id, "acct-rules-6");
    await store.createRule(rule("old", "old@example.com", "Archive"));
    const plan = planRules([rule("n1", "deals@shop.example.net", "Promotions")], "icloud");
    await applyRulePlan({
      personId: SAGE.id, actionId: "act-rules-1", batchId: "batch-rules-1", taint: TAINT, account: "acct-rules-6",
      plan, approval: { hash: plan.hash, optOut: [] }, adapter: store,
    } as never);
    expect(openLocalRuleStore(SAGE.id, "acct-rules-6").rules().map((r) => r.id)).toContain("n1");
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-rules-1", runners: buildRestoreRunners({ rules: openLocalRuleStore(SAGE.id, "acct-rules-6") }) });
    expect(undone.ok).toBe(true);
    expect(openLocalRuleStore(SAGE.id, "acct-rules-6").rules().map((r) => r.id)).toEqual(["old"]);
  });

  test("unreadable stored rules read as an empty set instead of throwing, and deleting an account's rules removes them", async () => {
    const { db: database } = await import("@/db");
    const { mailLocalRules } = await import("@/db/schema");
    const a = openLocalRuleStore(SAGE.id, "acct-rules-7");
    await a.createRule(rule("r1", "x@example.com", "A"));
    database.update(mailLocalRules).set({ rulesJson: "{not json" as never }).run();
    expect(openLocalRuleStore(SAGE.id, "acct-rules-7").rules()).toEqual([]);
    deleteLocalRules(SAGE.id, "acct-rules-7");
    expect(database.select().from(mailLocalRules).all().filter((r) => r.accountId === "acct-rules-7")).toEqual([]);
  });

  test("every stored row carries provenance and a clock stamp", async () => {
    const { db: database } = await import("@/db");
    const { mailLocalRules } = await import("@/db/schema");
    await openLocalRuleStore(SAGE.id, "acct-rules-8").createRule(rule("r1", "x@example.com", "A"));
    const row = database.select().from(mailLocalRules).all().find((r) => r.accountId === "acct-rules-8")!;
    expect(row.provenance.length).toBeGreaterThan(0);
    expect(row.hlc.length).toBeGreaterThan(0);
    expect(row.personId).toBe(SAGE.id);
  });

  test("the table is defined by the migration alone: the store carries no CREATE TABLE of its own", async () => {
    const source = await Bun.file(new URL("./mailRulesStore.ts", import.meta.url)).text();
    expect(source).not.toMatch(/CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)/i);
  });
});


// ---------------------------------------------- real sessions behind undo ----


const ALL_VERBS = ["mail_read", "mail_send"] as ("mail_read" | "mail_send")[];

describe("organize sessions and the undo runners", () => {
  test("a password account opens the IMAP organize adapter with its own preset and secret, nothing else", async () => {
    const acct = linkAccount(SAGE.id, { provider: "icloud", account: "sage@example.com", label: "Mail", auth: "password", verbs: ALL_VERBS, secret: "app-pass-1", provenance: "Linked by the test" });
    const seen: { user: string; secret: string; host: string }[] = [];
    const fake = fakeImap({ INBOX: [msg(1, "a")], Trash: [] });
    const session = await openOrganizeSessionFor(SAGE, acct, "mail_send", {
      deps: { openImapOrganize: (async (creds: { user: string; secret: string }, preset: { host: string }) => { seen.push({ user: creds.user, secret: creds.secret, host: preset.host }); return openImapOrganizeSession(creds, PRESET, { createClient: () => fake.client }); }) as never },
    });
    expect(seen).toEqual([{ user: "sage@example.com", secret: "app-pass-1", host: "imap.mail.me.com" }]);
    expect(typeof session.moveMessage).toBe("function");
  });

  test("a Microsoft account opens the Graph organize adapter with a token source and no secret", async () => {
    const acct = linkAccount(SAGE.id, { provider: "microsoft", account: "sage@outlook.example", label: "Outlook", auth: "oauth", verbs: ALL_VERBS, secret: "refresh-token-1", provenance: "Linked by the test", grantedScopes: ["Mail.Read", "Mail.ReadWrite", "Mail.Send"] });
    let sawToken = false;
    await openOrganizeSessionFor(SAGE, acct, "mail_send", {
      deps: { openGraphOrganize: (async (o: { tokenSource: unknown }) => { sawToken = typeof o.tokenSource === "function"; return {} as never; }) as never },
    });
    expect(sawToken).toBe(true);
  });

  test("a Google account with only the narrow read grant cannot organize, and an account without the send verb is refused", async () => {
    const narrow = linkAccount(SAGE.id, { provider: "google", account: "sage@gmail.example", label: "Gmail", auth: "oauth", verbs: ALL_VERBS, secret: "refresh-token-2", provenance: "Linked by the test", grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"] });
    await expect(openOrganizeSessionFor(SAGE, narrow, "mail_send", { deps: {} })).rejects.toMatchObject({ kind: "not_connected" });
    const readOnly = linkAccount(SAGE.id, { provider: "icloud", account: "read@example.com", label: "Read", auth: "password", verbs: ["mail_read"], secret: "app-pass-2", provenance: "Linked by the test" });
    await expect(openOrganizeSessionFor(SAGE, readOnly, "mail_send", { deps: {} })).rejects.toMatchObject({ kind: "not_connected" });
  });

  test("the mail undo runner opens a real session for the recorded account and puts the message back", async () => {
    const acct = linkAccount(SAGE.id, { provider: "icloud", account: "undo@example.com", label: "Undo", auth: "password", verbs: ALL_VERBS, secret: "app-pass-3", provenance: "Linked by the test" });
    const fake = fakeImap({ INBOX: [msg(1, "a")], Promotions: [], Trash: [] });
    const organize = { openImapOrganize: (async (creds: { user: string; secret: string }) => openImapOrganizeSession(creds, PRESET, { createClient: () => fake.client })) as never };
    const live = await openOrganizeSessionFor(SAGE, acct, "mail_send", { deps: organize });
    const plan = planOrganize([{ kind: "move", messageIds: ["<a@example.com>"], to: "Promotions", why: "newsletter" }], { trashFolder: "Trash" });
    await applyOrganizePlan({ personId: SAGE.id, actionId: "act-real-1", batchId: "batch-real-1", taint: TAINT, account: acct.id, plan, approval: { hash: plan.hash, optOut: [] }, adapter: live as never });
    expect(fake.store.get("Promotions")!.length).toBe(1);
    // No openImapRestore injected: the runner finds the linked account by the id in the recipe and opens its own session.
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-real-1", runners: journalRunnersFor(SAGE as never, { organize }) });
    expect(undone.ok).toBe(true);
    expect(fake.store.get("INBOX")!.map((m) => m.messageId)).toEqual(["<a@example.com>"]);
    expect(fake.store.get("Promotions")).toEqual([]);
  });

  test("the Graph undo runner does the same for a Microsoft account", async () => {
    const acct = linkAccount(SAGE.id, { provider: "microsoft", account: "undo@outlook.example", label: "Outlook", auth: "oauth", verbs: ALL_VERBS, secret: "refresh-token-3", provenance: "Linked by the test", grantedScopes: ["Mail.ReadWrite"] });
    const fake = fakeGraph([gmsg("AAA")]);
    const organize = { openGraphOrganize: (async () => openGraphOrganizeSession({ tokenSource: async () => GTOKEN, fetch: fake.fn })) as never };
    const live = await openOrganizeSessionFor(SAGE, acct, "mail_send", { deps: organize });
    const plan = planOrganize([{ kind: "move", messageIds: ["AAA"], to: "Promotions", why: "newsletter" }], { trashFolder: "Deleted Items" });
    await applyOrganizePlan({ personId: SAGE.id, actionId: "act-real-2", batchId: "batch-real-2", taint: TAINT, account: acct.id, plan, approval: { hash: plan.hash, optOut: [] }, adapter: live as never });
    expect(fake.msgs.get("AAA")!.folderId).toBe("f-promos");
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-real-2", runners: journalRunnersFor(SAGE as never, { organize }) });
    expect(undone.ok).toBe(true);
    expect(fake.msgs.get("AAA")!.folderId).toBe("f-inbox");
  });

  test("the rules undo runner restores from the stored set with no adapter injected", async () => {
    const acct = linkAccount(SAGE.id, { provider: "icloud", account: "rules@example.com", label: "Rules", auth: "password", verbs: ALL_VERBS, secret: "app-pass-4", provenance: "Linked by the test" });
    const store = openLocalRuleStore(SAGE.id, acct.id);
    await store.createRule(rule("old", "old@example.com", "Archive"));
    const plan = planRules([rule("n1", "deals@shop.example.net", "Promotions")], "icloud");
    await applyRulePlan({ personId: SAGE.id, actionId: "act-real-3", batchId: "batch-real-3", taint: TAINT, account: acct.id, plan, approval: { hash: plan.hash, optOut: [] }, adapter: store });
    expect(openLocalRuleStore(SAGE.id, acct.id).rules().length).toBe(2);
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-real-3", runners: journalRunnersFor(SAGE as never, {}) });
    expect(undone.ok).toBe(true);
    expect(openLocalRuleStore(SAGE.id, acct.id).rules().map((r) => r.id)).toEqual(["old"]);
  });

  test("an undo for an account that is no longer linked says what to do, never 'not connected yet'", async () => {
    const acct = linkAccount(SAGE.id, { provider: "icloud", account: "gone@example.com", label: "Gone", auth: "password", verbs: ALL_VERBS, secret: "app-pass-5", provenance: "Linked by the test" });
    const fake = fakeImap({ INBOX: [msg(1, "a")], Promotions: [] });
    const organize = { openImapOrganize: (async (creds: { user: string; secret: string }) => openImapOrganizeSession(creds, PRESET, { createClient: () => fake.client })) as never };
    const live = await openOrganizeSessionFor(SAGE, acct, "mail_send", { deps: organize });
    const plan = planOrganize([{ kind: "move", messageIds: ["<a@example.com>"], to: "Promotions", why: "newsletter" }], { trashFolder: "Trash" });
    await applyOrganizePlan({ personId: SAGE.id, actionId: "act-real-4", batchId: "batch-real-4", taint: TAINT, account: acct.id, plan, approval: { hash: plan.hash, optOut: [] }, adapter: live as never });
    const { revokeAccount } = await import("./store");
    revokeAccount(SAGE.id, acct.id);
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-real-4", runners: journalRunnersFor(SAGE as never, { organize }) });
    expect(undone.ok).toBe(false);
    if (!undone.ok) {
      expect(undone.error).not.toContain("not connected yet");
      expect(undone.error).toMatch(/reconnect|linked/i);
    }
    expect(fake.store.get("Promotions")!.length).toBe(1);
  });
});
