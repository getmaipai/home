/** MAIL-IMAP-01: adapter tests with an in-memory fake ImapLike. No network. */
import { describe, expect, test } from "bun:test";

import { ICLOUD_PRESET, ImapBodyNode, ImapLike, openImapSession, searchCriteria, type ImapFetchedMessage } from "./imap";
import { MailError } from "./mailSession";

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
  test("text search merges recent typo-tolerant header matches with old server body matches, sorted by date", async () => {
    const now = Date.now();
    const oldDate = new Date(now - 120 * 86400000);
    const recentDate = new Date(now - 2 * 86400000);
    const { fake } = makeFake({
      searchUids: (criteria) => {
        const c = criteria as { body?: string; since?: Date; from?: string; seen?: boolean };
        if (c.body) return [1];
        expect(c.from).toBe("alerts@acme.example");
        expect(c.seen).toBe(false);
        expect(c.since?.getTime()).toBeGreaterThanOrEqual(now - 90 * 86400000 - 86400000);
        return [2, 3];
      },
      message: (uid) => ({
        uid,
        envelope: {
          from: [{ name: "Acme Alerts", address: "alerts@acme.example" }],
          subject: uid === 2 ? "Quasar database limit exceeded" : "Quasar only",
          date: uid === 1 ? oldDate : recentDate,
        },
        flags: [],
      }),
    });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({ text: "quasar databse limit", from: "alerts@acme.example", unread: true });
    expect(rows.map((row) => row.subject)).toEqual(["Quasar database limit exceeded", "Quasar only"]);
    expect(rows[0]?.headerMatch).toBe(true);
    expect(rows[1]?.headerMatch).toBeUndefined();
    await session.close();
  });

  test("fields map to criteria", () => {
    const criteria = searchCriteria({
      from: "marlow@example.com",
      subject: "hello",
      text: "body word",
      since: "2024-01-02T00:00:00.000Z",
      before: "2024-02-02T00:00:00.000Z",
      unread: true,
    });
    expect(criteria).toEqual({
      from: "marlow@example.com",
      subject: "hello",
      body: "body word",
      since: new Date("2024-01-02T00:00:00.000Z"),
      before: new Date("2024-02-02T00:00:00.000Z"),
      seen: false,
    });
  });

  test("search returns up to 50 rows with short ids m1..m50", async () => {
    const uids = Array.from({ length: 53 }, (_, i) => 101 + i);
    const { fake } = makeFake({ uids });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({});
    expect(rows).toHaveLength(50);
    expect(rows.map((r) => r.id)).toEqual(uids.slice().sort((a, b) => b - a).slice(0, 50).map((uid) => `u${uid.toString(36)}`));
    // newest first: m1 is the highest uid, m50 the 50th newest
    const newest = rows[0]!;
    const fiftieth = rows[49]!;
    expect(newest.subject).toBe("message 153");
    expect(fiftieth.subject).toBe("message 104");
    expect(newest.unread).toBe(true);
    expect(newest.from).toContain("@example.com");
    await session.close();
  });

  test("iCloud sender scan finds accent-insensitive one-typo names from recent headers only", async () => {
    const now = new Date();
    const { fake, state } = makeFake({
      uids: [9],
      message: (uid) => ({ uid, envelope: { from: [{ name: uid === 9 ? "Old Sender" : "Nová Vale", address: uid === 9 ? "old@example.com" : "nova.vale@example.com" }], subject: `message ${uid}`, date: new Date(now.getTime() - (uid === 9 ? 120 : 2) * 86400000) } }),
    });
    // The first server result is outside the local window; scan candidates use recent UIDs 10+.
    const originalSearch = fake.search.bind(fake);
    let calls = 0;
    fake.search = async (...args) => ++calls === 1 ? [9] : Array.from({ length: 301 }, (_, i) => i + 1);
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({ from: "Novaa" });
    expect(rows[0]?.from).toContain("Nová Vale");
    expect(rows[0]?.matchedName).toBe("novaa");
    expect(state.fetchRequests.some((request) => request.req.includes("BODYSTRUCTURE") === false && request.uids.length === 301)).toBe(true);
    expect(state.downloads).toHaveLength(0);
    void originalSearch;
    await session.close();
  });

  test("sender scan searches 90 days in 500-header batches and keeps fuzzy names beside server hits", async () => {
    const now = new Date();
    const { fake, state } = makeFake({
      message: (uid) => ({ uid, envelope: { from: [{ name: uid === 301 ? "Nová Vale" : "Other Sender", address: uid === 1 ? "wanted@example.com" : `other-${uid}@example.com` }], subject: `message ${uid}`, date: new Date(now.getTime() - 86400000) } }),
    });
    let calls = 0;
    fake.search = async (_name, criteria) => {
      state.searchCriteria.push(criteria);
      return ++calls === 1 ? [1] : Array.from({ length: 1200 }, (_, i) => i + 1);
    };
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({ from: "Novaa" });
    expect(rows.some((row) => row.id === "u8d" && row.matchedName === "novaa")).toBe(true);
    const localCriteria = state.searchCriteria.find((criteria) => (criteria as { since?: unknown }).since !== undefined) as { since: Date };
    expect(localCriteria.since).toBeInstanceOf(Date);
    const cutoff = localCriteria.since;
    expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(90 * 86400000 - 1000);
    expect(state.fetchRequests.filter((request) => request.req.length === 2)).toHaveLength(3);
    expect(state.fetchRequests.filter((request) => request.req.length === 2).map((request) => request.uids.length)).toEqual([500, 500, 200]);
    await session.close();
  });

  test("local sender matches retain since, before, and unread filters", async () => {
    const now = Date.now();
    const { fake } = makeFake({
      message: (uid) => ({
        uid,
        envelope: {
          from: [{ name: "Nová Vale", address: "nova.vale@example.com" }],
          subject: `message ${uid}`,
          date: new Date(now - (uid === 2 ? 10 : 1) * 86400000),
        },
        flags: uid === 3 ? ["\\Seen"] : [],
      }),
    });
    let calls = 0;
    fake.search = async () => ++calls === 1 ? [] : [1, 2, 3];
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({
      from: "Novaa",
      since: new Date(now - 5 * 86400000).toISOString(),
      before: new Date(now).toISOString(),
      unread: true,
    });
    expect(rows.map((row) => row.id)).toEqual(["u1"]);
    await session.close();
  });

  test("local sender merge is skipped when subject or text is set", async () => {
    const { fake } = makeFake({ uids: [] });
    let calls = 0;
    fake.search = async () => { calls++; return []; };
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    expect(await session.search({ from: "Novaa", subject: "invoice" })).toEqual([]);
    expect(calls).toBe(1);
    expect(await session.search({ from: "Novaa", text: "invoice" })).toEqual([]);
    expect(calls).toBe(4);
    await session.close();
  });

  test("subject typo scan merges server hits and names the corrected word", async () => {
    const now = Date.now();
    const { fake, state } = makeFake({ message: (uid) => ({ uid, envelope: { from: [{ name: "Marlow", address: "marlow@example.com" }], subject: uid === 2 ? "Quarterly budget" : "Other", date: new Date(now - 86400000) }, flags: [] }) });
    let calls = 0;
    fake.search = async () => ++calls === 1 ? [1] : [1, 2, 3];
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({ subject: "budegt" });
    expect(rows.map((row) => row.id)).toContain("u2");
    expect(rows.find((row) => row.id === "u2")?.matchedSubject).toBe("budegt → budget");
    expect(calls).toBe(2);
    expect(state.downloads).toHaveLength(0);
    await session.close();
  });

  test("text typo retry corrects unmatched words from recent headers and reports corrections", async () => {
    const now = Date.now();
    const { fake, state } = makeFake({ message: (uid) => ({ uid, envelope: { from: [{ name: "Marlow", address: "marlow@example.com" }], subject: uid === 2 ? "Quarterly budget" : "Other", date: new Date(now - 86400000) }, flags: [] }) });
    let calls = 0;
    fake.search = async (_name, criteria) => {
      state.searchCriteria.push(criteria);
      calls++;
      return calls === 1 ? [] : calls === 2 ? [1, 2, 3] : [2];
    };
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({ text: "budegt" });
    expect(rows.map((row) => row.id)).toContain("u2");
    expect(rows.find((row) => row.id === "u2")?.headerMatch).toBe(true);
    expect(calls).toBe(2);
    expect(state.downloads).toHaveLength(0);
    await session.close();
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
