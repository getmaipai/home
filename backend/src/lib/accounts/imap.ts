/** MAIL-IMAP-01: the IMAP adapter behind the MailSession seam.
 * Only adapter in the repo that imports imapflow. Everything that crosses
 * the seam is a MailRow, a capped text, or a MailError whose message is
 * only the kind string: never server text, never the secret, no logging. */

import { ImapFlow } from "imapflow";

import {
  MailCreds,
  MailError,
  MailFailureKind,
  MailRow,
  MailSearch,
  MailSession,
  capOutput,
} from "./mailSession";

export interface ImapPreset {
  host: string;
  port: number;
  secure: boolean;
}

export const ICLOUD_PRESET: ImapPreset = { host: "imap.mail.me.com", port: 993, secure: true };

/** The imapflow search object we build for a MailSearch. */
export type ImapSearchCriteria = {
  from?: string;
  subject?: string;
  body?: string;
  since?: Date;
  before?: Date;
  seen?: boolean;
};

/** Pure mapping of a MailSearch to imapflow search criteria. */
export function searchCriteria(q: MailSearch): ImapSearchCriteria {
  const criteria: ImapSearchCriteria = {};
  if (q.from) criteria.from = q.from;
  if (q.subject) criteria.subject = q.subject;
  if (q.text) criteria.body = q.text;
  if (q.since) criteria.since = new Date(q.since);
  if (q.before) criteria.before = new Date(q.before);
  if (q.unread) criteria.seen = false;
  return criteria;
}

/** A BODYSTRUCTURE node as imapflow returns it (possibly nested parts). */
export interface ImapBodyNode {
  part: string;
  type: string;
  subtype: string;
  parts?: ImapBodyNode[];
}

export interface ImapEnvelope {
  from?: unknown;
  subject?: unknown;
  date?: unknown;
}

export interface ImapFetchedMessage {
  uid?: number;
  envelope?: ImapEnvelope;
  flags?: readonly string[];
  bodyStructure?: ImapBodyNode[];
}

/** Minimal imapflow surface the adapter uses, so tests can inject a fake. */
export interface ImapLike {
  connect(): Promise<void>;
  getMailboxLock(name: string, timeout?: number): Promise<unknown>;
  search(name: string, criteria: ImapSearchCriteria, opts?: { all?: boolean }): Promise<number[]>;
  fetch(name: string, uids: number[], req: readonly string[], opts?: { uid?: boolean }): Promise<Map<number, ImapFetchedMessage>>;
  fetchOne(name: string, uid: number, req: readonly string[], opts?: { uid?: boolean }): Promise<ImapFetchedMessage>;
  download(name: string, uid: number, part: string, opts?: { maxBytes?: number }): Promise<{ content: Buffer }>;
  logout(): Promise<void>;
}

/** Auth failure: imapflow sets authenticationFailed, or the server answered NO/AUTHENTICATIONFAILED. */
function isAuthFailure(err: unknown): boolean {
  const e = err as { authenticationFailed?: unknown; response?: unknown };
  if (e && typeof e === "object" && e.authenticationFailed) return true;
  if (e && typeof e.response === "string") {
    return /NO|AUTHENTICATIONFAILED/i.test(e.response);
  }
  return false;
}

/** Timeout or connection-level failure. Inspected for classification only, never copied. */
function isTimeout(err: unknown): boolean {
  const e = err as { code?: unknown; name?: unknown };
  if (e && typeof e === "object") {
    if (typeof e.code === "string" && /^(ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNABORTED|EPIPE|EHOSTUNREACH|ECONNREFUSED)$/.test(e.code)) {
      return true;
    }
    if (typeof e.name === "string" && e.name === "TimeoutError") return true;
  }
  return false;
}

/** Map any thrown error to a MailError. The kind is the only thing kept. */
export function toMailError(err: unknown): MailError {
  if (isAuthFailure(err)) return new MailError("not_connected");
  if (isTimeout(err)) return new MailError("timed_out");
  return new MailError("failed");
}

/** Pick the first text/plain part of a BODYSTRUCTURE, else the first text/html. */
export function pickTextPart(nodes: ImapBodyNode[] | undefined): ImapBodyNode | undefined {
  let html: ImapBodyNode | undefined;
  const walk = (list: ImapBodyNode[] | undefined): ImapBodyNode | undefined => {
    if (!list) return undefined;
    for (const node of list) {
      if (node.type === "text" && node.subtype === "plain") return node;
      if (node.type === "text" && node.subtype === "html" && !html) html = node;
      const found = walk(node.parts);
      if (found) return found;
    }
    return undefined;
  };
  return walk(nodes) ?? html;
}

function stripTags(text: string): string {
  return text.replace(/<[^>]*>/g, "");
}

function envelopeFrom(from: unknown): string {
  const first = Array.isArray(from) ? from[0] : from;
  if (typeof first === "string") return first;
  if (first && typeof first === "object") {
    const f = first as { address?: string; name?: string };
    if (f.address) return f.name ? `${f.name} <${f.address}>` : f.address;
  }
  return "";
}

function envelopeSubject(subject: unknown): string {
  return typeof subject === "string" ? subject : "";
}

function envelopeDate(date: unknown): string {
  const d = date instanceof Date ? date : new Date(date as string | number);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function contentToString(content: Buffer): string {
  return content.toString("utf8");
}

const MAX_ROW_COUNT = 10;

export function openImapSession(
  creds: MailCreds,
  preset: ImapPreset,
  deps?: { createClient?: (opts: { host: string; port: number; secure: boolean; auth: { user: string; pass: string } }) => ImapLike },
): Promise<MailSession> {
  return (async (): Promise<MailSession> => {
    const connectOpts = {
      host: preset.host,
      port: preset.port,
      secure: preset.secure,
      auth: { user: creds.user, pass: creds.secret },
    };
    // imapflow's public types are wider than the minimal ImapLike seam, so the
    // default client is narrowed here; it satisfies the surface at runtime.
    const client: ImapLike = deps?.createClient?.(connectOpts) ?? (new ImapFlow({ ...connectOpts, logger: false }) as unknown as ImapLike);

    try {
      await client.connect();
    } catch (err) {
      throw toMailError(err);
    }

    try {
      await client.getMailboxLock("INBOX");
    } catch (err) {
      try {
        await client.logout();
      } catch {
        // already disconnected
      }
      throw toMailError(err);
    }

    // uid remembered per short id; ids are assigned at search time.
    const uidById = new Map<string, number>();
    let closed = false;

    const session: MailSession = {
      async search(q: MailSearch): Promise<MailRow[]> {
        if (closed) throw new MailError("not_connected");
        try {
          const uids = await client.search("INBOX", searchCriteria(q), { all: true });
          if (!uids.length) return [];
          const newestFirst = [...uids].sort((a, b) => b - a).slice(0, MAX_ROW_COUNT);
          const fetched = await client.fetch("INBOX", newestFirst, ["ENVELOPE", "FLAGS"], { uid: true });
          const rows: MailRow[] = [];
          for (const [i, uid] of newestFirst.entries()) {
            const id = `m${i + 1}`;
            const msg = fetched.get(uid);
            const env = msg?.envelope ?? {};
            rows.push({
              id,
              from: envelopeFrom(env.from),
              subject: envelopeSubject(env.subject),
              date: envelopeDate(env.date),
              unread: !msg?.flags?.some((f) => f.toUpperCase().includes("SEEN")),
            });
            uidById.set(id, uid);
          }
          return rows;
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
      },

      async read(id: string, opts?: { maxBytes?: number; offset?: number }): Promise<{ text: string; truncated: boolean }> {
        if (closed) throw new MailError("not_connected");
        const uid = uidById.get(id);
        if (uid === undefined) throw new MailError("failed");
        const maxBytes = opts?.maxBytes ?? 20000;
        const offset = opts?.offset ?? 0;
        try {
          const msg = await client.fetchOne("INBOX", uid, ["BODYSTRUCTURE"], { uid: true });
          const part = pickTextPart(msg.bodyStructure);
          if (!part) throw new MailError("failed");
          const downloaded = await client.download("INBOX", uid, part.part, { maxBytes });
          let text = contentToString(downloaded.content);
          if (part.type === "text" && part.subtype === "html") text = stripTags(text);
          return capOutput(text, offset);
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
      },

      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        try {
          await client.logout();
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
      },
    };

    return session;
  })();
}
