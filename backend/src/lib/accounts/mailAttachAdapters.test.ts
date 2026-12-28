// MAIL-ATTACH-01 part C: the IMAP and Graph adapters list a message's attachments and read one part's bytes,
// bounded by maxBytes, behind the optional MailSession seam. Fakes only, no network.
import { expect, test } from "bun:test";
import { ICLOUD_PRESET, openImapSession, type ImapBodyNode, type ImapFetchedMessage, type ImapLike } from "./imap";
import { openGraphMailSession } from "./graphMail";
import { MailError } from "./mailSession";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };

const STRUCTURE: ImapBodyNode[] = [{
  part: "1", type: "multipart", subtype: "mixed",
  parts: [
    { part: "1.1", type: "text", subtype: "plain", size: 50 },
    { part: "2", type: "application", subtype: "pdf", size: 48213, disposition: "attachment", dispositionParameters: { filename: "invoice.pdf" } },
    { part: "3", type: "image", subtype: "png", size: 900000, disposition: "inline", parameters: { name: "photo.png" } },
  ],
}];

function imapFake(downloads: { part: string; maxBytes?: number }[]): ImapLike {
  return {
    async connect() {},
    async getMailboxLock() { return {}; },
    async search() { return [101]; },
    async fetch(_n, uids) {
      const out = new Map<number, ImapFetchedMessage>();
      for (const uid of uids) out.set(uid, { uid, envelope: { from: [{ address: "a@example.com" }], subject: "Invoice", date: new Date(1700000000000) }, flags: [] });
      return out;
    },
    async fetchOne(_n, uid) { return { uid, bodyStructure: STRUCTURE }; },
    async download(_n, _uid, part, opts) {
      downloads.push({ part, maxBytes: opts?.maxBytes });
      return { content: Buffer.from("%PDF-1.4 fake pdf bytes") };
    },
    async logout() {},
  };
}

test("imap: attachments lists named non-text parts in order with name, size and type", async () => {
  const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => imapFake([]) });
  const [row] = await session.search({});
  expect(await session.attachments!(row!.id)).toEqual([
    { part: 1, name: "invoice.pdf", size: 48213, type: "application/pdf" },
    { part: 2, name: "photo.png", size: 900000, type: "image/png" },
  ]);
});

test("imap: readAttachment downloads that MIME part with the byte cap and returns its bytes, type and name", async () => {
  const downloads: { part: string; maxBytes?: number }[] = [];
  const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => imapFake(downloads) });
  const [row] = await session.search({});
  const got = await session.readAttachment!(row!.id, 1, { maxBytes: 1000 });
  expect(downloads).toEqual([{ part: "2", maxBytes: 1000 }]);
  expect(got.type).toBe("application/pdf");
  expect(got.name).toBe("invoice.pdf");
  expect(new TextDecoder().decode(got.bytes)).toBe("%PDF-1.4 fake pdf bytes");
});

test("imap: an unknown message or part is a plain failed MailError and downloads nothing", async () => {
  const downloads: { part: string; maxBytes?: number }[] = [];
  const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => imapFake(downloads) });
  const [row] = await session.search({});
  for (const call of [() => session.readAttachment!("u0", 1), () => session.readAttachment!(row!.id, 7), () => session.attachments!("u0")]) {
    let kind = "";
    try { await call(); } catch (err) { kind = err instanceof MailError ? err.kind : "other"; }
    expect(kind).toBe("failed");
  }
  expect(downloads).toEqual([]);
});

function reply(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function graphFake(urls: string[], handler: (url: string, index: number) => Response): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    urls.push(url);
    return handler(url, urls.length - 1);
  }) as unknown as typeof fetch;
}

const GRAPH_MESSAGE = { id: "graph-1", subject: "Invoice", receivedDateTime: "2026-02-01T08:00:00.000Z", isRead: false, from: { emailAddress: { address: "a@example.com" } } };
const PDF_B64 = Buffer.from("%PDF-1.4 graph bytes").toString("base64");

test("graph: attachments lists files (not inline) and readAttachment decodes the content bytes", async () => {
  const urls: string[] = [];
  const fetchImpl = graphFake(urls, (url) => {
    if (url.includes("/attachments/att-1")) return reply({ id: "att-1", name: "invoice.pdf", contentType: "application/pdf", size: 20, contentBytes: PDF_B64 });
    if (url.includes("/attachments")) {
      return reply({ value: [
        { id: "att-1", name: "invoice.pdf", size: 48213, contentType: "application/pdf", isInline: false },
        { id: "att-2", name: "logo.png", size: 900, contentType: "image/png", isInline: true },
      ] });
    }
    return reply({ value: [GRAPH_MESSAGE] });
  });
  const session = await openGraphMailSession(CREDS, { tokenSource: async () => "TOKEN", fetch: fetchImpl });
  await session.search({});
  expect(await session.attachments!("m1")).toEqual([{ part: 1, name: "invoice.pdf", size: 48213, type: "application/pdf" }]);
  const got = await session.readAttachment!("m1", 1, { maxBytes: 100000 });
  expect(got.name).toBe("invoice.pdf");
  expect(got.type).toBe("application/pdf");
  expect(new TextDecoder().decode(got.bytes)).toBe("%PDF-1.4 graph bytes");
  expect(urls.some((u) => u.includes("/attachments/att-1"))).toBe(true);
});

test("graph: an attachment larger than maxBytes is refused before its content is fetched", async () => {
  const urls: string[] = [];
  const fetchImpl = graphFake(urls, (url) => {
    if (url.includes("/attachments")) return reply({ value: [{ id: "att-1", name: "big.pdf", size: 9_000_000, contentType: "application/pdf", isInline: false }] });
    return reply({ value: [GRAPH_MESSAGE] });
  });
  const session = await openGraphMailSession(CREDS, { tokenSource: async () => "TOKEN", fetch: fetchImpl });
  await session.search({});
  let kind = "";
  try { await session.readAttachment!("m1", 1, { maxBytes: 5_000_000 }); } catch (err) { kind = err instanceof MailError ? err.kind : "other"; }
  expect(kind).toBe("failed");
  expect(urls.some((u) => u.includes("/attachments/att-1"))).toBe(false);
});
