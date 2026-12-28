/** Tests for the ImapFlow -> ImapLike adapter, driven by a fake shaped like the real client:
 * a selected mailbox, an async iterable fetch, a streamed download and a tree bodyStructure. */
import { describe, expect, test } from "bun:test";
import { Readable } from "node:stream";

import { ICLOUD_PRESET, openImapSession, type ImapLike } from "./imap";
import { imapFlowClient } from "./imapFlowClient";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };

interface FakeState {
  opened: string[];
  searchQueries: unknown[];
  searchOptions: unknown[];
  fetchRanges: string[];
  fetchQueries: unknown[];
  fetchOneSeqs: unknown[];
  downloads: { range: unknown; part?: string; maxBytes?: number }[];
  appended: { path: string; flags?: string[] }[];
  deleted: { range: unknown; options: unknown }[];
  listed: boolean;
  connected: boolean;
  loggedOut: boolean;
}

/** One BODYSTRUCTURE tree the way imapflow parses it: a multipart root with no part number. */
const TREE = {
  type: "multipart/alternative",
  childNodes: [
    { part: "1", type: "text/plain", size: 120, parameters: { charset: "utf-8" } },
    {
      part: "2",
      type: "multipart/mixed",
      childNodes: [
        { part: "2.1", type: "text/html", size: 200 },
        {
          part: "2.2",
          type: "application/pdf",
          size: 300,
          disposition: "attachment",
          dispositionParameters: { filename: "nova-report.pdf" },
          parameters: { name: "nova-report.pdf" },
        },
      ],
    },
  ],
};

interface FakeOptions {
  /** Start already selected on this path, so the first call must not reopen it. */
  mailbox?: string | false;
  searchResult?: number[] | false;
  messages?: Record<number, Record<string, unknown>>;
  headers?: Buffer;
  downloadContent?: string;
  downloadMissing?: boolean;
  fetchOneMissing?: boolean;
}

function makeFake(opts: FakeOptions = {}): { flow: ImapFlowFake; state: FakeState } {
  const state: FakeState = {
    opened: [],
    searchQueries: [],
    searchOptions: [],
    fetchRanges: [],
    fetchQueries: [],
    fetchOneSeqs: [],
    downloads: [],
    appended: [],
    deleted: [],
    listed: false,
    connected: false,
    loggedOut: false,
  };
  const mailboxOf = (path: string) => ({ path, delimiter: "/", flags: new Set(["\\Seen"]), uidValidity: 1n, uidNext: 100n, exists: 3 });
  const flow: ImapFlowFake = {
    mailbox: opts.mailbox === undefined ? false : opts.mailbox === false ? false : mailboxOf(opts.mailbox),
    async connect() {
      state.connected = true;
    },
    async mailboxOpen(path: string) {
      state.opened.push(path);
      flow.mailbox = mailboxOf(path);
      return flow.mailbox;
    },
    async search(query: unknown, options?: unknown) {
      state.searchQueries.push(query);
      state.searchOptions.push(options);
      return opts.searchResult ?? [];
    },
    // the real fetch() is an async generator over the selected mailbox
    async *fetch(range: string, query: unknown) {
      state.fetchRanges.push(range);
      state.fetchQueries.push(query);
      for (const uid of String(range).split(",").map(Number)) {
        yield { seq: uid, uid, ...(opts.messages?.[uid] ?? {}), ...(opts.headers ? { headers: opts.headers } : {}) };
      }
    },
    async fetchOne(seq: unknown, query: unknown) {
      state.fetchOneSeqs.push({ seq, query });
      if (opts.fetchOneMissing) return false;
      return { seq: Number(seq), uid: Number(seq), bodyStructure: TREE };
    },
    async download(range: unknown, part: string | undefined, options?: { maxBytes?: number }) {
      state.downloads.push({ range, part, maxBytes: options?.maxBytes });
      if (opts.downloadMissing) return {};
      return { meta: { contentType: "text/plain" }, content: Readable.from([Buffer.from(opts.downloadContent ?? "hello ")]) };
    },
    async append(path: string, _content: string | Buffer, flags?: string[]) {
      state.appended.push({ path, flags });
      return { destination: path };
    },
    async messageDelete(range: unknown, options?: unknown) {
      state.deleted.push({ range, options });
      return true;
    },
    async list() {
      state.listed = true;
      return [{ path: "Sent Messages", pathAsListed: "Sent Messages", name: "Sent Messages", delimiter: "/", parent: [], parentPath: "", flags: new Set(), specialUse: "\\Sent", listed: true }];
    },
    async logout() {
      state.loggedOut = true;
    },
  };
  return { flow, state };
}

/** The subset of the real ImapFlow surface the adapter touches. */
interface ImapFlowFake {
  mailbox: { path: string } | false;
  connect(): Promise<void>;
  mailboxOpen(path: string): Promise<{ path: string }>;
  search(query: unknown, options?: unknown): Promise<number[] | false>;
  fetch(range: string, query: unknown): AsyncGenerator<Record<string, unknown>, false | void, undefined>;
  fetchOne(seq: unknown, query: unknown): Promise<Record<string, unknown> | false>;
  download(range: unknown, part?: string, options?: { maxBytes?: number }): Promise<{ meta?: unknown; content?: Readable }>;
  append(path: string, content: string | Buffer, flags?: string[]): Promise<unknown>;
  messageDelete(range: unknown, options?: unknown): Promise<boolean>;
  list(): Promise<{ path: string; specialUse?: string }[]>;
  logout(): Promise<void>;
}

describe("imapFlowClient", () => {
  test("a refused move or flag change throws instead of reading as done", async () => {
    const { flow } = makeFake();
    Object.assign(flow, { messageMove: async () => false, messageFlagsAdd: async () => false, messageFlagsRemove: async () => false });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await expect(client.messageMove!("INBOX", [1], "Nowhere")).rejects.toThrow();
    await expect(client.messageFlagsAdd!("INBOX", [1], ["news"])).rejects.toThrow();
    await expect(client.messageFlagsRemove!("INBOX", [1], ["news"])).rejects.toThrow();
  });

  test("select opens the mailbox once and reuses the selection", async () => {
    const { flow, state } = makeFake();
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await client.getMailboxLock("INBOX");
    await client.search("INBOX", { from: "marlow@example.com" });
    await client.getMailboxLock("INBOX");
    expect(state.opened).toEqual(["INBOX"]);
  });

  test("getMailboxLock on another folder reopens it", async () => {
    const { flow, state } = makeFake({ mailbox: "INBOX" });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await client.getMailboxLock("INBOX");
    await client.getMailboxLock("Drafts");
    expect(state.opened).toEqual(["Drafts"]);
  });

  test("search passes criteria through with uid results", async () => {
    const { flow, state } = makeFake({ searchResult: [7, 8] });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    const uids = await client.search("INBOX", { from: "marlow@example.com", seen: false }, { all: true });
    expect(uids).toEqual([7, 8]);
    expect(state.searchQueries[0]).toEqual({ from: "marlow@example.com", seen: false });
    expect(state.searchOptions[0]).toEqual({ uid: true });
  });

  test("empty criteria search asks for everything", async () => {
    const { flow, state } = makeFake({ searchResult: [1] });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await client.search("Sent Messages", {}, { all: true });
    expect(state.searchQueries[0]).toEqual({ all: true });
  });

  test("gmail raw query passes through untouched", async () => {
    const { flow, state } = makeFake({ searchResult: [3] });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await client.search("INBOX", { gmraw: "from:marlow@example.com has:attachment" });
    expect(state.searchQueries[0]).toEqual({ gmraw: "from:marlow@example.com has:attachment" });
  });

  test("a rejected search reads as no messages", async () => {
    const { flow } = makeFake({ searchResult: false });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    expect(await client.search("INBOX", { subject: "hello" })).toEqual([]);
  });

  test("fetch collects the iterable into a uid keyed map", async () => {
    const { flow, state } = makeFake({
      messages: {
        4: { envelope: { from: [{ name: "Marlow", address: "marlow@example.com" }], subject: "hi", date: new Date(1700000000000) }, flags: new Set(["\\Seen"]) },
        5: { envelope: { subject: "later" }, flags: new Set([]) },
      },
    });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    const fetched = await client.fetch("INBOX", [4, 5], ["ENVELOPE", "FLAGS"], { uid: true });
    expect([...fetched.keys()]).toEqual([4, 5]);
    expect(fetched.get(4)?.envelope?.subject).toBe("hi");
    expect(fetched.get(4)?.flags).toEqual(["\\Seen"]);
    expect(fetched.get(5)?.flags).toEqual([]);
    expect(state.fetchRanges[0]).toBe("4,5");
    expect(state.fetchQueries[0]).toEqual({ envelope: true, flags: true });
  });

  test("fetch with no uids makes no call", async () => {
    const { flow, state } = makeFake();
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    expect((await client.fetch("INBOX", [], ["ENVELOPE"])).size).toBe(0);
    expect(state.fetchRanges).toEqual([]);
  });

  test("a header peek fetch asks for the message-id header", async () => {
    const { flow, state } = makeFake({ headers: Buffer.from("Message-ID: <a@example.com>\r\n\r\n") });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    const fetched = await client.fetch("Sent Messages", [9], ["BODY.PEEK[HEADER.FIELDS (Message-ID)]"], { uid: true });
    expect(state.fetchQueries[0]).toEqual({ headers: ["message-id"] });
    expect(fetched.get(9)?.headers?.toString()).toContain("<a@example.com>");
  });

  test("any header list is asked for by name, and an unknown item fails", async () => {
    const asked: unknown[] = [];
    const flow = {
      mailbox: false,
      mailboxOpen: async () => {},
      fetch: async function* (_range: string, query: unknown) { asked.push(query); },
    };
    const client = imapFlowClient(flow as never);
    await client.fetch("INBOX", [1], ["BODY.PEEK[HEADER.FIELDS (From In-Reply-To References)]"], { uid: true });
    expect(asked).toEqual([{ headers: ["from", "in-reply-to", "references"] }]);
    await expect(client.fetch("INBOX", [1], ["RFC822"], { uid: true })).rejects.toThrow("unsupported fetch item");
  });

  test("fetchOne maps tokens and returns the message", async () => {
    const { flow, state } = makeFake();
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    const msg = await client.fetchOne("INBOX", 12, ["BODYSTRUCTURE"], { uid: true });
    expect(state.fetchOneSeqs[0]).toEqual({ seq: 12, query: { bodyStructure: true } });
    expect(msg.uid).toBe(12);
    expect(msg.bodyStructure?.[0]?.part).toBe("1");
  });

  test("a missing fetchOne throws", async () => {
    const { flow } = makeFake({ fetchOneMissing: true });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await expect(client.fetchOne("INBOX", 12, ["BODYSTRUCTURE"], { uid: true })).rejects.toThrow(/message/i);
  });

  test("bodyStructure splits type and subtype and nests parts", async () => {
    const { flow } = makeFake();
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    const msg = await client.fetchOne("INBOX", 12, ["BODYSTRUCTURE"], { uid: true });
    const root = msg.bodyStructure?.[0];
    expect(root?.type).toBe("multipart");
    expect(root?.subtype).toBe("alternative");
    expect(root?.parts?.map((p) => p.part)).toEqual(["1", "2"]);
    expect(root?.parts?.[0]).toMatchObject({ type: "text", subtype: "plain", size: 120 });
    const pdf = root?.parts?.[1]?.parts?.[1];
    expect(pdf).toMatchObject({ part: "2.2", type: "application", subtype: "pdf", disposition: "attachment" });
    expect(pdf?.dispositionParameters?.filename).toBe("nova-report.pdf");
  });

  test("download streams the part into one buffer", async () => {
    const { flow, state } = makeFake({ downloadContent: "body text" });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    const got = await client.download("INBOX", 12, "1", { maxBytes: 5000 });
    expect(got.content.toString()).toBe("body text");
    expect(state.downloads[0]).toEqual({ range: "12", part: "1", maxBytes: 5000 });
  });

  test("a download with nothing to read throws", async () => {
    const { flow } = makeFake({ downloadMissing: true });
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await expect(client.download("INBOX", 12, "1")).rejects.toThrow(/download/i);
  });

  test("append, list, messageDelete, connect and logout pass through", async () => {
    const { flow, state } = makeFake();
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    await client.connect();
    const boxes = await client.list?.();
    expect(boxes?.[0]?.specialUse).toBe("\\Sent");
    await client.append?.("Drafts", Buffer.from("raw"), ["\\Draft"]);
    await client.messageDelete?.("Drafts", [4, 5], { uid: true });
    await client.logout();
    expect(state.connected).toBe(true);
    expect(state.listed).toBe(true);
    expect(state.appended[0]).toEqual({ path: "Drafts", flags: ["\\Draft"] });
    expect(state.deleted[0]).toEqual({ range: "4,5", options: { uid: true } });
    expect(state.loggedOut).toBe(true);
  });

  test("an imapflow error reaches the caller unchanged", async () => {
    const { flow } = makeFake();
    const client = imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]);
    const boom = Object.assign(new Error("server said NO"), { responseCode: 502 });
    // a failed open surfaces as-is so imap.ts can classify it
    const failing = { ...flow, mailboxOpen: async () => { throw boom; } };
    await expect(imapFlowClient(failing as never as Parameters<typeof imapFlowClient>[0]).getMailboxLock("INBOX")).rejects.toBe(boom);
  });
});

describe("MailSession over imapFlowClient", () => {
  async function openSession(opts: FakeOptions = {}): Promise<{ session: Awaited<ReturnType<typeof openImapSession>>; state: FakeState }> {
    const { flow, state } = makeFake(opts);
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => imapFlowClient(flow as never as Parameters<typeof imapFlowClient>[0]) as ImapLike });
    return { session, state };
  }

  test("search fills rows and read returns the downloaded text", async () => {
    const { session, state } = await openSession({
      searchResult: [21, 22],
      messages: {
        21: { envelope: { from: [{ name: "Nova", address: "nova@example.com" }], subject: "first", date: new Date(1700000000000) }, flags: new Set(["\\Seen"]) },
        22: { envelope: { from: [{ name: "Sage", address: "sage@example.com" }], subject: "second", date: new Date(1700001000000) }, flags: new Set([]) },
      },
      downloadContent: "the body of the mail",
    });
    const rows = await session.search({ from: "example.com" });
    expect(rows.map((r) => r.id)).toEqual(["um", "ul"]);
    // newest first, so m1 is the higher uid
    expect(rows[0]).toMatchObject({ from: "Sage <sage@example.com>", address: "sage@example.com", subject: "second", unread: true });
    expect(rows[1]).toMatchObject({ from: "Nova <nova@example.com>", subject: "first", unread: false });
    expect(state.opened).toEqual(["INBOX"]);
    const read = await session.read(rows[1]!.id);
    expect(read.text).toBe("the body of the mail");
    expect(state.downloads[0]).toMatchObject({ range: "21", part: "1" });
  });

  test("attachments and readAttachment walk the parsed tree", async () => {
    const { session } = await openSession({ searchResult: [31], messages: { 31: { flags: new Set([]) } }, downloadContent: "%PDF-1.4" });
    const [row] = await session.search({});
    const attachments = await session.attachments?.(row!.id);
    expect(attachments).toEqual([{ part: 1, name: "nova-report.pdf", size: 300, type: "application/pdf" }]);
    const bytes = await session.readAttachment?.(row!.id, 1);
    expect(Buffer.from(bytes?.bytes ?? []).toString()).toBe("%PDF-1.4");
    expect(bytes?.name).toBe("nova-report.pdf");
  });

  test("deleteDraft searches the drafts folder then deletes by uid", async () => {
    const { session, state } = await openSession({ searchResult: [41] });
    await session.saveDraft({ to: ["nova@example.com"], subject: "draft", text: "body" });
    expect(state.appended[0]).toMatchObject({ path: "Drafts", flags: ["\\Draft", "\\Seen"] });
    await session.deleteDraft("<draft@example.com>");
    expect(state.deleted[0]).toEqual({ range: "41", options: { uid: true } });
  });
});