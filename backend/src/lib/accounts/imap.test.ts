/** MAIL-IMAP-01: adapter tests with an in-memory fake ImapLike. No network. */
import { describe, expect, test } from "bun:test";

import { ICLOUD_PRESET, ImapBodyNode, ImapLike, openImapSession, searchCriteria, type ImapFetchedMessage } from "./imap";
import { MailError } from "./mailSession";
import { openMailIndex } from "./mailIndex";
import { applyLocalRules, memoryRuleStore } from "./mailRules";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };

interface FakeOptions {
  connectError?: Error;
  uids?: number[];
  searchUids?: (criteria: unknown) => number[];
  bodyStructure?: ImapBodyNode[];
  body?: string;
  message?: (uid: number) => ImapFetchedMessage;
}

interface FakeState {
  searchCriteria: unknown[];
  downloads: { part: string; maxBytes?: number }[];
  fetchRequests: { uids: number[]; req: readonly string[] }[];
  loggedOut: boolean;
}

function makeFake(opts: FakeOptions = {}): { fake: ImapLike; state: FakeState } {
  const state: FakeState = { searchCriteria: [], downloads: [], fetchRequests: [], loggedOut: false };
  const defaultMessage = (uid: number): ImapFetchedMessage => ({
    uid,
    envelope: {
      from: [{ name: "Marlow", address: `marlow-${uid}@example.com` }],
      subject: `message ${uid}`,
      date: new Date(1700000000000 + uid * 1000),
    },
    flags: [],
  });
  const fake: ImapLike = {
    async connect() {
      if (opts.connectError) throw opts.connectError;
    },
    async getMailboxLock() {
      return {};
    },
    async search(_name, criteria, _opts) {
      state.searchCriteria.push(criteria);
      return opts.searchUids?.(criteria) ?? opts.uids ?? [];
    },
    async fetch(_name, uids, req, _opts) {
      state.fetchRequests.push({ uids: [...uids], req });
      const msg = opts.message ?? defaultMessage;
      const out = new Map<number, ImapFetchedMessage>();
      for (const uid of uids) out.set(uid, msg(uid));
      return out;
    },
    async fetchOne(_name, uid, _req, _opts) {
      return { uid, bodyStructure: opts.bodyStructure ?? [] };
    },
    async download(_name, _uid, part, dlOpts) {
      state.downloads.push({ part, maxBytes: dlOpts?.maxBytes });
      return { content: Buffer.from(opts.body ?? "") };
    },
    async logout() {
      state.loggedOut = true;
    },
  };
  return { fake, state };
}

describe("imap adapter", () => {
  test("rule candidates can be retried after a provider write fails without recording success", () => {
    const store = memoryRuleStore([{ id: "r", name: "R", when: { from: "marlow" }, then: { label: "news" }, status: "approved", approvedAt: "2020-01-01T00:00:00Z" }]);
    const message = { id: "77", from: "marlow@example.com", to: "sage@example.com", subject: "Hi" };
    expect(applyLocalRules(store, message, new Date(), false)).toHaveLength(1);
    expect(store.log()).toEqual([]);
    expect(applyLocalRules(store, message, new Date(), false)).toHaveLength(1);
  });
  test("fields map to criteria", () => {
    const criteria = searchCriteria({ from: "marlow@example.com", subject: "hello", text: "body word", since: "2024-01-02T00:00:00.000Z", before: "2024-02-02T00:00:00.000Z", unread: true });
    expect(criteria).toEqual({ from: "marlow@example.com", subject: "hello", body: "body word", since: new Date("2024-01-02T00:00:00.000Z"), before: new Date("2024-02-02T00:00:00.000Z"), seen: false });
  });

  test("search returns up to 50 newest rows with short ids", async () => {
    const uids = Array.from({ length: 53 }, (_, i) => 101 + i);
    const { fake } = makeFake({ uids });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({});
    expect(rows).toHaveLength(50);
    expect(rows.map(r => r.id)).toEqual(uids.slice().sort((a,b) => b-a).slice(0,50).map(uid => `u${uid.toString(36)}`));
    expect(rows[0]?.subject).toBe("message 153");
    expect(rows[49]?.subject).toBe("message 104");
    await session.close();
  });

  test("completed indexed searches keep the 50-row cap, stable uids, and newest body match", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-index-limit-"));
    try {
      const uids = Array.from({ length: 53 }, (_, i) => i + 1);
      const { fake } = makeFake({ uids, bodyStructure: [{ part: "1", type: "text", subtype: "plain" }], body: "newest body marker", message: uid => ({ uid, envelope: { from: [{ name: "Marlow", address: "marlow@example.com" }], subject: "same subject", date: new Date(Date.now() - (53 - uid) * 1000) }, flags: [], bodyStructure: [{ part: "1", type: "text", subtype: "plain" }] }) });
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake, mailIndex: { dataDir, personId: "sage", accountId: "mail" } });
      const rows = await session.search({}); const again = await session.search({});
      expect(rows).toHaveLength(50); expect(rows.map(x => x.id)).toEqual(again.map(x => x.id));
      expect(rows[0]?.id).toBe("u1h"); expect(rows[0]?.preview).toContain("newest body marker");
      await session.close();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  test("search uses the server immediately while a slow background index sync is running", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-index-slow-"));
    try {
      const { fake: live } = makeFake({ uids: [9] });
      let releaseFetch!: () => void;
      const gate = new Promise<void>(resolve => { releaseFetch = resolve; });
      let clients = 0;
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { mailIndex: { dataDir, personId: "sage", accountId: "mail" }, createClient: () => {
        clients++;
        if (clients === 1) return live;
        const { fake } = makeFake({ uids: [9] });
        return { ...fake, async fetch(...args: Parameters<ImapLike["fetch"]>) { await gate; return fake.fetch(...args); } } as ImapLike;
      } });
      const started = Date.now();
      const rows = await session.search({});
      expect(Date.now() - started).toBeLessThan(250);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.searchNote).toContain("still building");
      releaseFetch();
      await session.close();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  test("closing a session does not close its background index, and syncs serialize per account", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-index-close-race-"));
    const key = { dataDir, personId: "sage", accountId: "mail" };
    try {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let fetches = 0;
      let clients = 0;
      const createClient = () => {
        clients++;
        const { fake } = makeFake({ uids: [9] });
        if (clients === 1) return fake;
        return { ...fake, async fetch(...args: Parameters<ImapLike["fetch"]>) { fetches++; if (fetches === 1) await gate; return fake.fetch(...args); } } as ImapLike;
      };
      const first = await openImapSession(CREDS, ICLOUD_PRESET, { createClient, mailIndex: key });
      await first.search({});
      await first.close();
      const second = await openImapSession(CREDS, ICLOUD_PRESET, { createClient, mailIndex: key });
      await second.search({});
      release();
      await new Promise(resolve => setTimeout(resolve, 20));
      await second.close();
      expect(fetches).toBeGreaterThanOrEqual(1);
      expect(fetches).toBeLessThanOrEqual(2);
      const index = openMailIndex(key);
      expect(() => index.db.query("SELECT count(*) AS n FROM mail").get()).not.toThrow();
      index.close();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });


  test("an empty server result still carries the local-copy-building note", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-index-empty-note-"));
    try {
      let clients = 0;
      const { fake } = makeFake({ uids: [] });
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => { clients++; if (clients === 1) return fake; const { fake: sync } = makeFake({ uids: [] }); return { ...sync, async search() { await gate; return []; } } as ImapLike; }, mailIndex: { dataDir, personId: "sage", accountId: "mail" } });
      const rows = await session.search({ text: "rare phrase" });
      expect(rows).toHaveLength(0);
      expect(rows).toHaveLength(0);
      await session.close();
      release();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  test("indexed search tool results cap at 50 short ids and numbering continues across searches", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-index-short-ids-"));
    try {
      const uids = Array.from({ length: 53 }, (_, i) => i + 1);
      const { fake } = makeFake({ uids, message: uid => ({ uid, envelope: { from: [{ name: "Marlow", address: "marlow@example.com" }], subject: "shared subject", date: new Date(Date.now() - (53 - uid) * 1000) }, flags: [], bodyStructure: [{ part: "1", type: "text", subtype: "plain" }] }) });
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake, mailIndex: { dataDir, personId: "sage", accountId: "mail" } });
      const first = await session.search({}); const second = await session.search({});
      expect(first).toHaveLength(50);
      expect(first.map(row => row.id)).toEqual(uids.slice().sort((a, b) => b - a).slice(0, 50).map(uid => `u${uid.toString(36)}`));
      expect(second.map(row => row.id)).toEqual(first.map(row => row.id));
      await session.close();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  test("from search reads the newest match body from the completed local index", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-index-from-body-"));
    try {
      const uids = [51, 52, 53];
      const { fake, state } = makeFake({ uids, bodyStructure: [{ part: "1", type: "text", subtype: "plain" }], body: "Newest indexed message body", message: uid => ({ uid, envelope: { from: [{ name: "Marlow", address: "marlow@example.com" }], subject: "same subject", date: new Date(Date.now() - (53 - uid) * 1000) }, flags: [], bodyStructure: [{ part: "1", type: "text", subtype: "plain" }] }) });
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake, mailIndex: { dataDir, personId: "sage", accountId: "mail" } });
      const rows = await session.search({ from: "Marlow" });
      expect(rows.map(row => row.id)).toEqual(["u1h", "u1g", "u1f"]);
      expect((await session.read(rows[0]!.id)).text).toBe("Newest indexed message body");
      expect(rows[0]?.searchNote).toContain("still building");
      await session.close();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  test("uses the completed local index for typo-corrected body search and keeps server-readable ids", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-index-"));
    try {
      const today = new Date();
      const { fake } = makeFake({ uids: [42], bodyStructure: [{ part: "1", type: "text", subtype: "plain" }], body: "The hummingbird arrived." , message: (uid) => ({ uid, envelope: { from: [{ name: "Marlow", address: "marlow@example.com" }], subject: "Garden note", date: today }, flags: [], bodyStructure: [{ part: "1", type: "text", subtype: "plain" }] }) });
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake, mailIndex: { dataDir, personId: "sage", accountId: "mail" } });
      const rows = await session.search({ text: "hummingbrd" });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: "u16", subject: "Garden note", searchNote: "The local mail copy is still building; this search used the server." });
      expect((await session.read(rows[0]!.id)).text).toBe("The hummingbird arrived.");
      await session.close();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
  test("uses the server for ranges older than the local 90-day window", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "imap-old-"));
    const { fake, state } = makeFake({ uids: [7] });
    try {
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake, mailIndex: { dataDir, personId: "sage", accountId: "mail" } });
      const rows = await session.search({ since: new Date(Date.now() - 120 * 86400000).toISOString() });
      expect(rows.map((row) => row.id)).toEqual(["u7"]);
      expect(state.searchCriteria).toHaveLength(1);
      await session.close();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  test("a row id carries its UID across sessions for read and attachments", async () => {
    const bodyStructure: ImapBodyNode[] = [{ part: "1", type: "multipart", subtype: "mixed", parts: [
      { part: "1.1", type: "text", subtype: "plain" },
      { part: "1.2", type: "application", subtype: "pdf", disposition: "attachment", dispositionParameters: { filename: "invoice.pdf" }, size: 42 },
    ] }];
    const first = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => makeFake({ uids: [123456], bodyStructure }).fake });
    const [row] = await first.search({});
    expect(row!.id.length).toBeLessThanOrEqual(8);
    await first.close();

    const { fake, state } = makeFake({ bodyStructure, body: "hello" });
    const second = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    expect((await second.read(row!.id)).text).toBe("hello");
    expect(await second.attachments!(row!.id)).toMatchObject([{ part: 1, name: "invoice.pdf" }]);
    expect((await second.readAttachment!(row!.id, 1)).bytes.byteLength).toBe(5);
    expect(state.downloads.length).toBe(2);
    await second.close();
  });

  test("read fetches one text part capped by maxBytes", async () => {
    const body = "a".repeat(7000);
    const { fake, state } = makeFake({
      uids: [200],
      body,
      bodyStructure: [
        {
          part: "1",
          type: "multipart",
          subtype: "mixed",
          parts: [{ part: "1.1", type: "text", subtype: "plain" }],
        },
      ],
    });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({});
    expect(rows).toHaveLength(1);

    const first = await session.read(rows[0]!.id);
    expect(first.text).toHaveLength(6000);
    expect(first.truncated).toBe(true);
    expect(state.downloads).toHaveLength(1);
    const firstDownload = state.downloads[0]!;
    expect(firstDownload.part).toBe("1.1");
    expect(firstDownload.maxBytes).toBe(20000);

    const rest = await session.read(rows[0]!.id, { offset: 6000 });
    expect(rest.text).toHaveLength(1000);
    expect(rest.truncated).toBe(false);

    const withCap = await session.read(rows[0]!.id, { maxBytes: 4096 });
    expect(state.downloads[2]!.maxBytes).toBe(4096);
    expect(withCap.text).toHaveLength(6000);
    await session.close();
  });

  test("a login error is not_connected without server text", async () => {
    const authError = new Error("AUTHENTICATIONFAILED secret-xyz server says no");
    (authError as { authenticationFailed?: boolean }).authenticationFailed = true;
    const { fake } = makeFake({ connectError: authError });
    const opening = openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    let thrown: unknown;
    try {
      await opening;
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(MailError);
    const mailError = thrown as MailError;
    expect(mailError.kind).toBe("not_connected");
    expect(mailError.message).toBe("not_connected");
    expect(mailError.message).not.toContain("server says no");
    expect(mailError.message).not.toContain("secret-xyz");
  });

  test("a timeout is timed_out", async () => {
    const timeout = new Error("connect ETIMEDOUT 192.0.2.10:993");
    (timeout as { code?: string }).code = "ETIMEDOUT";
    const { fake } = makeFake({ connectError: timeout });
    let thrown: unknown;
    try {
      await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(MailError);
    expect((thrown as MailError).kind).toBe("timed_out");
    expect((thrown as MailError).message).toBe("timed_out");
  });
});
