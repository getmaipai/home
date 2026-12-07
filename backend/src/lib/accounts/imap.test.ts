/** MAIL-IMAP-01: adapter tests with an in-memory fake ImapLike. No network. */
import { describe, expect, test } from "bun:test";

import { ICLOUD_PRESET, ImapBodyNode, ImapLike, openImapSession, searchCriteria, type ImapFetchedMessage } from "./imap";
import { MailError } from "./mailSession";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };

interface FakeOptions {
  connectError?: Error;
  uids?: number[];
  bodyStructure?: ImapBodyNode[];
  body?: string;
  message?: (uid: number) => ImapFetchedMessage;
}

interface FakeState {
  searchCriteria: unknown;
  downloads: { part: string; maxBytes?: number }[];
  loggedOut: boolean;
}

function makeFake(opts: FakeOptions = {}): { fake: ImapLike; state: FakeState } {
  const state: FakeState = { searchCriteria: undefined, downloads: [], loggedOut: false };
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
      state.searchCriteria = criteria;
      return opts.uids ?? [];
    },
    async fetch(_name, uids, _req, _opts) {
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

  test("search returns at most 10 rows with short ids m1..m10", async () => {
    const uids = Array.from({ length: 13 }, (_, i) => 101 + i);
    const { fake } = makeFake({ uids });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const rows = await session.search({});
    expect(rows).toHaveLength(10);
    expect(rows.map((r) => r.id)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"]);
    // newest first: m1 is the highest uid, m10 the 10th newest
    const newest = rows[0]!;
    const tenth = rows[9]!;
    expect(newest.subject).toBe("message 113");
    expect(tenth.subject).toBe("message 104");
    expect(newest.unread).toBe(true);
    expect(newest.from).toContain("@example.com");
    await session.close();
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

    const first = await session.read("m1");
    expect(first.text).toHaveLength(6000);
    expect(first.truncated).toBe(true);
    expect(state.downloads).toHaveLength(1);
    const firstDownload = state.downloads[0]!;
    expect(firstDownload.part).toBe("1.1");
    expect(firstDownload.maxBytes).toBe(20000);

    const rest = await session.read("m1", { offset: 6000 });
    expect(rest.text).toHaveLength(1000);
    expect(rest.truncated).toBe(false);

    const withCap = await session.read("m1", { maxBytes: 4096 });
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
