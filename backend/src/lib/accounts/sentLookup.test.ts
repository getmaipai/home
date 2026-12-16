// W3-C2: sent lookup on IMAP, Graph and Google. Each provider returns the Message-ID set of the
// newest 200 sent messages through its own seam (ImapLike, injected fetch), keeps an in-memory cap
// of 200 ids per account as a fallback, and makes only read calls. Ids compare exactly the way
// isReplyToSent() compares them: trimmed, angle brackets kept.
import { describe, expect, test } from "bun:test";

import { createSentIdCache, fetchImapSentIds, type ImapFetchedMessage, type ImapLike } from "./imap";
import { GRAPH_BASE, openGraphMailSession } from "./graphMail";
import { fetchGoogleSentIds } from "./google";
import { isReplyToSent, parseReplyHeaders } from "./mailHeaders";
import type { TokenSource } from "./mailSession";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };
const TOKEN = "TOKEN-CANARY";
const TOKEN_SOURCE: TokenSource = async () => TOKEN;

/** A raw header block carrying one Message-ID, folded when asked. */
function headerBlock(messageId: string, folded = false): string {
  if (!folded) return `Message-ID: ${messageId}\r\n\r\n`;
  const at = messageId.indexOf("@");
  const head = at === -1 ? messageId : messageId.slice(0, at + 1);
  const tail = at === -1 ? "" : messageId.slice(at + 1);
  return `Message-ID: ${head}\r\n\t${tail}\r\n\r\n`;
}

interface ImapFakeState {
  calls: string[];
  searchedFolder: string | undefined;
  fetchedReq: readonly string[] | undefined;
}

interface ImapFakeOptions {
  mailboxes?: { path: string; specialUse?: string }[];
  uids?: number[];
  /** Raw header bytes per uid; default is one Message-ID derived from the uid. */
  headers?: (uid: number) => string | Buffer | undefined;
  failOnSecondFetch?: boolean;
}

function makeImapFake(opts: ImapFakeOptions = {}): { fake: ImapLike; state: ImapFakeState } {
  const state: ImapFakeState = { calls: [], searchedFolder: undefined, fetchedReq: undefined };
  let fetches = 0;
  const fake: ImapLike = {
    async connect() {
      state.calls.push("connect");
    },
    async getMailboxLock(name) {
      state.calls.push(`lock:${name}`);
      return {};
    },
    async list() {
      state.calls.push("list");
      return opts.mailboxes ?? [{ path: "INBOX" }, { path: "Sent Messages", specialUse: "\\Sent" }];
    },
    async search(name, _criteria, _searchOpts) {
      state.calls.push(`search:${name}`);
      state.searchedFolder = name;
      return opts.uids ?? [];
    },
    async fetch(name, uids, req, _fetchOpts) {
      state.calls.push(`fetch:${name}`);
      state.fetchedReq = req;
      fetches += 1;
      if (opts.failOnSecondFetch && fetches > 1) throw new Error("boom");
      const out = new Map<number, ImapFetchedMessage>();
      for (const uid of uids) {
        const raw = opts.headers ? opts.headers(uid) : headerBlock(`<sent-${uid}@mail.example.com>`);
        if (raw === undefined) continue;
        out.set(uid, { uid, headers: raw });
      }
      return out;
    },
    async fetchOne(_name, uid) {
      state.calls.push(`fetchOne:${uid}`);
      return { uid, bodyStructure: [] };
    },
    async download() {
      state.calls.push("download");
      return { content: Buffer.from("") };
    },
    async append(path, _content, flags) {
      state.calls.push(`append:${path}:${(flags ?? []).join(",")}`);
      return {};
    },
    async messageDelete(_path, uids) {
      state.calls.push(`delete:${uids.join(",")}`);
      return {};
    },
    async logout() {
      state.calls.push("logout");
    },
  };
  return { fake, state };
}

interface FetchCall {
  url: string;
  method: string;
}

function makeFetchFake(handler: (call: FetchCall, index: number) => Response): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    const call: FetchCall = { url, method: (init?.method ?? "GET").toUpperCase() };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as unknown as typeof fetch;
  return { fetch: impl, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("IMAP sent lookup", () => {
  test("returns the sent ids of the Sent mailbox, found by its special-use flag", async () => {
    const { fake, state } = makeImapFake({
      mailboxes: [
        { path: "INBOX" },
        { path: "Archive" },
        { path: "[Gmail]/Sent Mail", specialUse: "\\Sent" },
      ],
      uids: [7, 8],
      headers: (uid) => headerBlock(`<sent-${uid}@mail.example.com>`, uid === 8),
    });
    const ids = await fetchImapSentIds(fake);
    expect(state.searchedFolder).toBe("[Gmail]/Sent Mail");
    expect([...ids]).toEqual(["<sent-8@mail.example.com>", "<sent-7@mail.example.com>"]);
    // the fetch asks for headers only, never a body part
    expect(state.fetchedReq).toEqual(["BODY.PEEK[HEADER.FIELDS (Message-ID)]"]);
    // and the ids compare exactly the way the reply check compares them
    const parsed = await parseReplyHeaders(headerBlock("<other@mail.example.com>"));
    expect(isReplyToSent({ ...parsed, inReplyTo: "<sent-7@mail.example.com>" }, ids)).toBe(true);
  });

  test("falls back to the folder name when no mailbox carries the special-use flag", async () => {
    const { fake, state } = makeImapFake({
      mailboxes: [{ path: "INBOX" }, { path: "Sent Messages" }],
      uids: [3],
    });
    const ids = await fetchImapSentIds(fake);
    expect(state.searchedFolder).toBe("Sent Messages");
    expect([...ids]).toEqual(["<sent-3@mail.example.com>"]);
  });

  test("never returns more than 200 ids", async () => {
    const uids = Array.from({ length: 260 }, (_, i) => 300 + i);
    const { fake } = makeImapFake({ uids });
    const ids = await fetchImapSentIds(fake);
    expect(ids.size).toBe(200);
    // newest first: the highest uids win
    expect(ids.has("<sent-559@mail.example.com>")).toBe(true);
    expect(ids.has("<sent-300@mail.example.com>")).toBe(false);
  });

  test("a failed second lookup returns the first set", async () => {
    const { fake } = makeImapFake({ uids: [1, 2], failOnSecondFetch: true });
    const sentIds = createSentIdCache(() => fetchImapSentIds(fake));
    const first = await sentIds();
    expect([...first]).toEqual(["<sent-2@mail.example.com>", "<sent-1@mail.example.com>"]);
    const second = await sentIds();
    expect(second).toBe(first);
  });

  test("a first failure returns an empty set", async () => {
    const boom = async (): Promise<ReadonlySet<string>> => {
      throw new Error("boom");
    };
    const sentIds = createSentIdCache(boom);
    expect(await sentIds()).toEqual(new Set());
  });

  test("only read calls were made", async () => {
    const { fake, state } = makeImapFake({ uids: [1, 2] });
    const sentIds = createSentIdCache(() => fetchImapSentIds(fake));
    await sentIds();
    expect(state.calls.some((c) => c.startsWith("append"))).toBe(false);
    expect(state.calls.some((c) => c.startsWith("delete"))).toBe(false);
    expect(state.calls.some((c) => c.startsWith("download"))).toBe(false);
    expect(state.calls).toContain("list");
    expect(state.calls).toContain("search:Sent Messages");
    expect(state.calls).toContain("fetch:Sent Messages");
  });
});

describe("Graph sent lookup", () => {
  test("returns the sent ids from the sentitems folder selecting internetMessageId", async () => {
    const { fetch, calls } = makeFetchFake((_call, index) => {
      if (index === 0) {
        return json({
          value: [
            { internetMessageId: "<sent-2@mail.example.com>" },
            { internetMessageId: "<sent-1@mail.example.com>" },
            { subject: "no id here" },
          ],
        });
      }
      return json({ value: [] });
    });
    const session = await openGraphMailSession(CREDS, { tokenSource: TOKEN_SOURCE, fetch });
    const ids = await session.sentIds();
    expect([...ids]).toEqual(["<sent-2@mail.example.com>", "<sent-1@mail.example.com>"]);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v1.0/me/mailFolders/sentitems/messages");
    expect(url.searchParams.get("$select")).toBe("internetMessageId");
    expect(url.searchParams.get("$top")).toBe("200");
    expect(calls[0]!.method).toBe("GET");
    await session.close();
  });

  test("never returns more than 200 ids", async () => {
    const value = Array.from({ length: 260 }, (_, i) => ({ internetMessageId: `<sent-${i}@mail.example.com>` }));
    const { fetch } = makeFetchFake(() => json({ value }));
    const session = await openGraphMailSession(CREDS, { tokenSource: TOKEN_SOURCE, fetch });
    const ids = await session.sentIds();
    expect(ids.size).toBe(200);
    expect(ids.has("<sent-0@mail.example.com>")).toBe(true);
    expect(ids.has("<sent-259@mail.example.com>")).toBe(false);
    await session.close();
  });

  test("a failed second lookup returns the first set", async () => {
    let round = 0;
    const { fetch } = makeFetchFake(() => {
      round += 1;
      if (round === 1) return json({ value: [{ internetMessageId: "<sent-1@mail.example.com>" }] });
      return new Response(null, { status: 500 });
    });
    const session = await openGraphMailSession(CREDS, { tokenSource: TOKEN_SOURCE, fetch });
    const first = await session.sentIds();
    expect([...first]).toEqual(["<sent-1@mail.example.com>"]);
    const second = await session.sentIds();
    expect(second).toBe(first);
    await session.close();
  });

  test("a first failure returns an empty set", async () => {
    const { fetch } = makeFetchFake(() => new Response(null, { status: 500 }));
    const session = await openGraphMailSession(CREDS, { tokenSource: TOKEN_SOURCE, fetch });
    expect(await session.sentIds()).toEqual(new Set());
    await session.close();
  });

  test("only read calls were made", async () => {
    const { fetch, calls } = makeFetchFake(() => json({ value: [{ internetMessageId: "<sent-1@mail.example.com>" }] }));
    const session = await openGraphMailSession(CREDS, { tokenSource: TOKEN_SOURCE, fetch });
    await session.sentIds();
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls).toHaveLength(1);
    await session.close();
  });
});

describe("Google sent lookup", () => {
  test("returns the sent ids of label SENT with metadata format", async () => {
    const { fetch, calls } = makeFetchFake((call) => {
      if (call.url.includes("/messages?")) {
        return json({ messages: [{ id: "g2" }, { id: "g1" }] });
      }
      const id = call.url.split("/messages/")[1]!.split("?")[0];
      return json({
        payload: { headers: [{ name: "Message-ID", value: `<sent-${id}@mail.example.com>` }] },
      });
    });
    const ids = await fetchGoogleSentIds({ tokenSource: TOKEN_SOURCE, fetch });
    expect([...ids]).toEqual(["<sent-g2@mail.example.com>", "<sent-g1@mail.example.com>"]);
    const listUrl = new URL(calls[0]!.url);
    expect(listUrl.searchParams.get("labelIds")).toBe("SENT");
    expect(listUrl.searchParams.get("maxResults")).toBe("200");
    const metaUrl = new URL(calls[1]!.url);
    expect(metaUrl.searchParams.get("format")).toBe("metadata");
    expect(metaUrl.searchParams.getAll("metadataHeaders")).toEqual(["Message-ID"]);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("never returns more than 200 ids", async () => {
    const { fetch } = makeFetchFake((call) => {
      if (call.url.includes("/messages?")) {
        return json({ messages: Array.from({ length: 260 }, (_, i) => ({ id: `g${i}` })) });
      }
      const id = call.url.split("/messages/")[1]!.split("?")[0];
      return json({ payload: { headers: [{ name: "Message-ID", value: `<sent-${id}@mail.example.com>` }] } });
    });
    const ids = await fetchGoogleSentIds({ tokenSource: TOKEN_SOURCE, fetch });
    expect(ids.size).toBe(200);
    expect(ids.has("<sent-g0@mail.example.com>")).toBe(true);
    expect(ids.has("<sent-g259@mail.example.com>")).toBe(false);
  });

  test("a failed second lookup returns the first set", async () => {
    let round = 0;
    const { fetch } = makeFetchFake((call) => {
      // one round per lookup: the list call decides, metadata calls always answer
      if (!call.url.includes("/messages?")) {
        return json({ payload: { headers: [{ name: "Message-ID", value: "<sent-g1@mail.example.com>" }] } });
      }
      round += 1;
      if (round === 1) return json({ messages: [{ id: "g1" }] });
      return new Response(null, { status: 500 });
    });
    const sentIds = createSentIdCache(() => fetchGoogleSentIds({ tokenSource: TOKEN_SOURCE, fetch }));
    const first = await sentIds();
    expect([...first]).toEqual(["<sent-g1@mail.example.com>"]);
    const second = await sentIds();
    expect(second).toBe(first);
  });

  test("a first failure returns an empty set", async () => {
    const { fetch } = makeFetchFake(() => new Response(null, { status: 500 }));
    const sentIds = createSentIdCache(() => fetchGoogleSentIds({ tokenSource: TOKEN_SOURCE, fetch }));
    expect(await sentIds()).toEqual(new Set());
  });

  test("only read calls were made", async () => {
    const { fetch, calls } = makeFetchFake((call) => {
      if (call.url.includes("/messages?")) return json({ messages: [{ id: "g1" }] });
      return json({ payload: { headers: [{ name: "Message-ID", value: "<sent-g1@mail.example.com>" }] } });
    });
    const sentIds = createSentIdCache(() => fetchGoogleSentIds({ tokenSource: TOKEN_SOURCE, fetch }));
    await sentIds();
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/gmail/v1/users/me/messages",
      "/gmail/v1/users/me/messages/g1",
    ]);
  });
});