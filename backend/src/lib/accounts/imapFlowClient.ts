/** MAIL-IMAP-01: adapts a real ImapFlow connection to the ImapLike seam.
 * imapflow works on the SELECTED mailbox, so every method opens the folder it was
 * asked for first, then calls the matching client method. Errors are passed through
 * untouched: imap.ts classifies them. */

import { Readable } from "node:stream";
import type { FetchMessageObject, ImapFlow, ListOptions, MessageStructureObject } from "imapflow";

import type { ImapBodyNode, ImapFetchedMessage, ImapLike, ImapSearchCriteria } from "./imap";

/** The fetch token -> imapflow fetch query key mapping. */
function fetchQuery(tokens: readonly string[]): Record<string, unknown> {
  const query: Record<string, unknown> = {};
  for (const token of tokens) {
    switch (token) {
      case "ENVELOPE":
        query.envelope = true;
        break;
      case "FLAGS":
        query.flags = true;
        break;
      case "BODYSTRUCTURE":
        query.bodyStructure = true;
        break;
      default: {
        const body = /^BODY:([^:]+):(\d+)$/.exec(token);
        if (body) { const bodyParts = (query.bodyParts ??= []) as Array<{ key: string; maxLength: number }>; bodyParts.push({ key: body[1]!, maxLength: Number(body[2]) }); break; }
        const fields = /^BODY\.PEEK\[HEADER\.FIELDS \(([^)]*)\)\]$/.exec(token)?.[1];
        // An unknown token would come back empty and read as "no such header": fail instead.
        if (!fields) throw new Error(`unsupported fetch item ${token}`);
        query.headers = fields.split(/\s+/).filter(Boolean).map((f) => f.toLowerCase());
      }
    }
  }
  return query;
}

/** Split a MIME type like "text/plain" into its two halves, both lower case. */
function splitType(type: string): { type: string; subtype: string } {
  const cut = type.indexOf("/");
  if (cut < 0) return { type: type.toLowerCase(), subtype: "" };
  return { type: type.slice(0, cut).toLowerCase(), subtype: type.slice(cut + 1).toLowerCase() };
}

/** One parsed BODYSTRUCTURE node becomes an ImapBodyNode; childNodes become parts. */
function toBodyNode(node: MessageStructureObject): ImapBodyNode {
  const out: ImapBodyNode = { part: node.part ?? "1", ...splitType(node.type) };
  if (node.size !== undefined) out.size = node.size;
  if (node.disposition !== undefined) out.disposition = node.disposition;
  if (node.dispositionParameters !== undefined) out.dispositionParameters = node.dispositionParameters;
  if (node.parameters !== undefined) out.parameters = node.parameters;
  if (node.childNodes?.length) out.parts = node.childNodes.map(toBodyNode);
  return out;
}

/** A fetched message: flags arrive as a Set, bodyStructure as a single tree. */
function toMessage(msg: FetchMessageObject): ImapFetchedMessage {
  const out: ImapFetchedMessage = { uid: msg.uid };
  if (msg.envelope !== undefined) out.envelope = msg.envelope;
  if (msg.flags !== undefined) out.flags = [...msg.flags];
  if (msg.bodyStructure !== undefined) out.bodyStructure = [toBodyNode(msg.bodyStructure)];
  if (msg.bodyParts !== undefined) out.bodyParts = new Map([...msg.bodyParts].map(([key, value]) => [key, Buffer.from(value)]));
  if (msg.headers !== undefined) out.headers = msg.headers;
  return out;
}

/** Read a download stream into one buffer. */
async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

function done<T>(result: T | false, what: string): T {
  if (result === false) throw new Error(`the server refused the ${what}`);
  return result;
}

/** Wrap a live ImapFlow connection in the ImapLike surface imap.ts drives. */
export function imapFlowClient(flow: ImapFlow): ImapLike {
  /** Open the folder unless it is already the selected one. No lock is held: a held
   * lock would block the next open of another folder. */
  async function select(name: string): Promise<void> {
    if (flow.mailbox === false || flow.mailbox.path !== name) await flow.mailboxOpen(name);
  }

  return {
    async connect() {
      await flow.connect();
    },

    async getMailboxLock(name: string) {
      await select(name);
    },

    async list(opts?: unknown) {
      return flow.list(opts as ListOptions | undefined);
    },

    async search(name: string, criteria: ImapSearchCriteria) {
      await select(name);
      const query: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(criteria)) {
        if (value !== undefined) query[key] = value;
      }
      // nothing to filter on means everything
      if (Object.keys(query).length === 0) query.all = true;
      const found = await flow.search(query as Parameters<typeof flow.search>[0], { uid: true });
      return Array.isArray(found) ? found : [];
    },

    async fetch(name: string, uids: number[], req: readonly string[]) {
      const fetched = new Map<number, ImapFetchedMessage>();
      if (uids.length === 0) return fetched;
      await select(name);
      for await (const msg of flow.fetch(uids.join(","), fetchQuery(req) as Parameters<typeof flow.fetch>[1], { uid: true })) {
        fetched.set(msg.uid, toMessage(msg));
      }
      return fetched;
    },

    async fetchOne(name: string, uid: number, req: readonly string[]) {
      await select(name);
      const msg = await flow.fetchOne(uid, fetchQuery(req) as Parameters<typeof flow.fetchOne>[1], { uid: true });
      if (msg === false) throw new Error(`no message for uid ${uid}`);
      return toMessage(msg);
    },

    async download(name: string, uid: number, part: string, opts?: { maxBytes?: number }) {
      await select(name);
      const got = await flow.download(String(uid), part, { uid: true, maxBytes: opts?.maxBytes });
      if (!got.content) throw new Error(`nothing to download for uid ${uid} part ${part}`);
      return { content: await readAll(got.content) };
    },

    async append(path: string, content: string | Buffer, flags?: string[]) {
      return flow.append(path, content, flags);
    },

    async messageDelete(path: string, uids: number[]) {
      await select(path);
      return flow.messageDelete(uids.join(","), { uid: true });
    },

    // imapflow answers a refused move or flag change with `false` instead of throwing; a caller would record it as done.
    async messageMove(path: string, uids: number[], destination: string) {
      await select(path);
      return done(await flow.messageMove(uids.join(","), destination, { uid: true }), "move");
    },

    async messageFlagsAdd(path: string, uids: number[], flags: string[]) {
      await select(path);
      return done(await flow.messageFlagsAdd(uids.join(","), flags, { uid: true }), "flag");
    },

    async messageFlagsRemove(path: string, uids: number[], flags: string[]) {
      await select(path);
      return done(await flow.messageFlagsRemove(uids.join(","), flags, { uid: true }), "flag");
    },

    async logout() {
      await flow.logout();
    },
  };
}
