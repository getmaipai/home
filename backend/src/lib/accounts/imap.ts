/** MAIL-IMAP-01: the IMAP adapter behind the MailSession seam.
 * Only adapter in the repo that imports imapflow. Everything that crosses
 * the seam is a MailRow, a capped text, or a MailError whose message is
 * only the kind string: never server text, never the secret, no logging. */

import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { randomUUID } from "node:crypto";

import {
  MailAttachment,
  MailCreds,
  MailError,
  MailFailureKind,
  MailRow,
  MailSearch,
  MailSearchRows,
  MailSendResult,
  MailSession,
  OutgoingMail,
  SendIntentStore,
  SendOutcome,
  TokenSource,
  capOutput,
  checkAddress,
} from "./mailSession";
import { gmailRawQuery } from "./google";
import { imapFlowClient } from "./imapFlowClient";
import { applyLocalRules, type MailRule, type MovedTo } from "./mailRules";
import { openLocalRuleStore } from "./mailRulesStore";
import { listAccounts } from "./store";
import { mailIndexComplete, mailIndexPath, mailIndexTextComplete, openMailIndex, searchMailIndex, syncMailIndex, type MailIndexKey } from "./mailIndex";
import { existsSync } from "node:fs";

const activeMailIndexSyncs = new Map<string, Promise<void>>();

export interface ImapPreset {
  host: string;
  port: number;
  secure: boolean;
  /** "gmail" sends the search as one X-GM-RAW query instead of IMAP criteria. */
  searchDialect?: "gmail";
  /** Drafts mailbox name. Defaults to "Drafts" when absent. */
  draftsFolder?: string;
}

export const ICLOUD_PRESET: ImapPreset = { host: "imap.mail.me.com", port: 993, secure: true, draftsFolder: "Drafts" };

/** SMTP send preset. secure: true = implicit TLS, false = STARTTLS required. */
export interface SmtpPreset {
  host: string;
  port: number;
  secure: boolean;
  smtpSavesSent: boolean;
  sentFolder: string;
  rejectUnauthorized?: boolean;
}

export const ICLOUD_SMTP_PRESET: SmtpPreset = {
  host: "smtp.mail.me.com",
  port: 587,
  secure: false,
  smtpSavesSent: false,
  sentFolder: "Sent Messages",
};

/** The transport surface send() uses: prebuilt raw bytes plus the envelope. */
export interface SmtpTransportLike {
  sendMail(msg: { envelope: { from: string; to: string[] }; raw: Buffer }): Promise<unknown>;
}

/** Default transport. Password auth, or XOAUTH2 when the creds carry an access token. No logging, ever. */
export function createSmtpTransport(preset: SmtpPreset, creds: MailCreds): SmtpTransportLike {
  const transport = nodemailer.createTransport({
    host: preset.host,
    port: preset.port,
    secure: preset.secure,
    requireTLS: !preset.secure,
    auth: creds.accessToken !== undefined
      ? { type: "OAuth2", user: creds.user, accessToken: creds.accessToken }
      : { user: creds.user, pass: creds.secret },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    tls: { rejectUnauthorized: preset.rejectUnauthorized ?? true },
  });
  return {
    sendMail: (msg) => transport.sendMail({ envelope: msg.envelope, raw: msg.raw }).then(() => undefined),
  };
}

/** The imapflow search object we build for a MailSearch. */
export type ImapSearchCriteria = {
  from?: string;
  subject?: string;
  body?: string;
  since?: Date;
  before?: Date;
  seen?: boolean;
  gmraw?: string; // Gmail X-GM-RAW query, set only for the gmail search dialect
  header?: Record<string, string>;
  /** UID range in IMAP form, e.g. "42:*" for everything above a remembered cursor. */
  uid?: string;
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
  size?: number;
  disposition?: string;
  dispositionParameters?: Record<string, string>;
  parameters?: Record<string, string>;
}

export interface ImapEnvelope {
  from?: unknown;
  subject?: unknown;
  date?: unknown;
  messageId?: unknown;
}

export interface ImapFetchedMessage {
  uid?: number;
  envelope?: ImapEnvelope;
  flags?: readonly string[];
  bodyStructure?: ImapBodyNode[];
  bodyParts?: Map<string, Buffer>;
  /** Raw bytes of a BODY.PEEK[HEADER.FIELDS (...)] fetch; absent unless headers were fetched. */
  headers?: Buffer | string;
}

/** Minimal imapflow surface the adapter uses, so tests can inject a fake. */
export interface ImapLike {
  connect(): Promise<void>;
  getMailboxLock(name: string, timeout?: number): Promise<unknown>;
  // Optional so minimal fakes stay valid; the sent lookup treats a missing list as failed.
  list?(opts?: unknown): Promise<{ path: string; specialUse?: string }[]>;
  search(name: string, criteria: ImapSearchCriteria, opts?: { all?: boolean }): Promise<number[]>;
  fetch(name: string, uids: number[], req: readonly string[], opts?: { uid?: boolean }): Promise<Map<number, ImapFetchedMessage>>;
  fetchOne(name: string, uid: number, req: readonly string[], opts?: { uid?: boolean }): Promise<ImapFetchedMessage>;
  download(name: string, uid: number, part: string, opts?: { maxBytes?: number }): Promise<{ content: Buffer }>;
  // Optional so pre-send fakes stay valid; send() treats a missing append as append_failed.
  append?(path: string, content: string | Buffer, flags?: string[]): Promise<unknown>;
  // Optional so read-only fakes stay valid; deleteDraft treats a missing messageDelete as failed.
  messageDelete?(path: string, uids: number[], opts?: { uid?: boolean }): Promise<unknown>;
  messageMove?(path: string, uids: number[], destination: string, opts?: { uid?: boolean }): Promise<unknown>;
  messageFlagsAdd?(path: string, uids: number[], flags: string[], opts?: { uid?: boolean }): Promise<unknown>;
  messageFlagsRemove?(path: string, uids: number[], flags: string[], opts?: { uid?: boolean }): Promise<unknown>;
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

/** An OAuthError from a token source maps expired -> not_connected, timed_out ->
 * timed_out, anything else -> failed. Duck-typed so no import cycle with oauth.ts.
 * Other errors fall through to toMailError. Only the kind survives, never a token. */
export function toMailErrorFromToken(err: unknown): MailError {
  const e = err as { name?: unknown; kind?: unknown };
  if (e && typeof e === "object" && e.name === "OAuthError" && typeof e.kind === "string") {
    if (e.kind === "expired") return new MailError("not_connected");
    if (e.kind === "timed_out") return new MailError("timed_out");
    return new MailError("failed");
  }
  return toMailError(err);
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

/** IMAP ids are self-contained so a later mail tool session can resolve them. Base 36 fits every
 * unsigned 32-bit UID in seven characters including the prefix, within the model's 8-char id schema. */
function encodeImapRowId(uid: number): string {
  if (!Number.isInteger(uid) || uid < 1 || uid > 0xffff_ffff) throw new MailError("failed");
  return `u${uid.toString(36)}`;
}

/** Moves one inbox message and remembers how to find it again: its Message-ID, else the UID the server gave it. */
async function moveAndTrack(client: ImapLike, uid: number, messageId: string, destination: string): Promise<MovedTo> {
  if (!client.messageMove) throw new Error("move unsupported");
  const moved = await client.messageMove("INBOX", [uid], destination, { uid: true });
  const newUid = (moved as { uidMap?: Map<number, number> } | undefined)?.uidMap?.get(uid);
  return { folder: destination, ...(messageId ? { messageId } : {}), ...(newUid ? { uid: newUid } : {}) };
}

/** Where a rule's message is now. Throws rather than guess: a UID only means something in the folder that gave it. */
async function locateRuleMessage(client: ImapLike, id: string, at?: MovedTo): Promise<{ folder: string; uid: number }> {
  if (!at) {
    const uid = decodeImapRowId(id);
    if (uid === undefined) throw new MailError("failed");
    return { folder: "INBOX", uid };
  }
  const uid = at.messageId ? (await client.search(at.folder, { header: { "message-id": at.messageId } }, { all: true }))[0] : at.uid;
  if (uid === undefined) throw new MailError("failed");
  return { folder: at.folder, uid };
}

/** Resolves once no background index sync is running. */
export async function mailSyncsSettled(): Promise<void> {
  await Promise.all([...activeMailIndexSyncs.values()]);
}

function decodeImapRowId(id: string): number | undefined {
  if (!/^u[0-9a-z]{1,7}$/.test(id)) return undefined;
  const uid = Number.parseInt(id.slice(1), 36);
  return Number.isInteger(uid) && uid > 0 && uid <= 0xffff_ffff ? uid : undefined;
}

const MAX_ROW_COUNT = 50;
const MAX_RECIPIENTS = 10;
const MAX_ATTACHMENT_NAME = 120;
const DEFAULT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024 + 1;

/** The file name an attachment node carries: disposition filename, else the type parameter name. */
function attachmentFileName(node: ImapBodyNode): string | undefined {
  const name = node.dispositionParameters?.filename ?? node.parameters?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

/** Walk BODYSTRUCTURE depth-first and list the named non-text leaf nodes in server order. */
function attachmentEntries(nodes: ImapBodyNode[] | undefined): { node: ImapBodyNode; attachment: MailAttachment }[] {
  const leaves: ImapBodyNode[] = [];
  const walk = (list: ImapBodyNode[] | undefined): void => {
    if (!list) return;
    for (const node of list) {
      // a multipart node is never a leaf with content
      if (node.parts?.length) {
        walk(node.parts);
        continue;
      }
      const type = node.type.toLowerCase();
      const subtype = node.subtype.toLowerCase();
      if (type === "text" && (subtype === "plain" || subtype === "html")) continue;
      const name = attachmentFileName(node);
      if (name === undefined) continue;
      leaves.push(node);
    }
  };
  walk(nodes);
  return leaves.map((node, i) => ({
    node,
    attachment: {
      part: i + 1,
      name: (attachmentFileName(node) as string).slice(0, MAX_ATTACHMENT_NAME),
      size: node.size ?? 0,
      type: `${node.type}/${node.subtype}`.toLowerCase(),
    },
  }));
}
const DEFAULT_DRAFTS_FOLDER = "Drafts";

interface ValidatedMail {
  from: string;
  to: string[];
  subject: string;
}

/** Shared validation for send() and saveDraft(): 1 to 10 bare recipients,
 * bare sender, no NUL in subject or text, CR/LF in subject folded to a space. */
function validateOutgoing(user: string, mail: OutgoingMail): ValidatedMail {
  if (!Array.isArray(mail.to) || mail.to.length < 1 || mail.to.length > MAX_RECIPIENTS) {
    throw new MailError("bad_address");
  }
  const to = mail.to.map((addr) => checkAddress(addr));
  const from = checkAddress(user);
  if (mail.subject.includes("\0") || mail.text.includes("\0")) throw new MailError("bad_address");
  const subject = mail.subject.replace(/[\r\n]/g, " ");
  return { from, to, subject };
}

/** Codes that mean the message never reached the data phase (pre-connect refusals). */
const PRE_DATA_CODES = new Set(["ECONNECTION", "ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "EDNS", "ESOCKET"]);

interface RawSmtpError {
  code?: unknown;
  command?: unknown;
  responseCode?: unknown;
  response?: unknown;
}

/**
 * Classify a transport error. Returns a failure kind when the message was
 * definitely not handed over (settle "failed"), or undefined when the outcome
 * is unclear (settle "unknown", never resend).
 */
export function classifySendError(err: unknown): MailFailureKind | undefined {
  const e = (err ?? {}) as RawSmtpError;
  if (e.code === "EAUTH") return "not_connected";
  const responseCode = typeof e.responseCode === "number" ? e.responseCode : 0;
  const command = typeof e.command === "string" ? e.command : "";
  if (responseCode >= 500 && responseCode <= 599 && (command === "MAIL FROM" || command === "RCPT TO")) {
    return "failed";
  }
  if (
    typeof e.code === "string" &&
    PRE_DATA_CODES.has(e.code) &&
    e.response === undefined &&
    // a socket error during or after DATA has an unclear outcome
    !/^DATA$/i.test(command)
  ) {
    return "timed_out";
  }
  return undefined;
}

/** Build the raw RFC 822 message so the sent bytes equal the appended bytes. */
export function buildRawMessage(message: {
  from: string;
  to: string[];
  subject: string;
  text: string;
  messageId: string;
}): Promise<Buffer> {
  const composer = new MailComposer({
    from: message.from,
    to: message.to,
    subject: message.subject,
    text: message.text,
    messageId: message.messageId,
  });
  return composer.compile().build();
}

export interface SmtpSessionConfig {
  preset: SmtpPreset;
  intents: SendIntentStore;
  createTransport?: (preset: SmtpPreset, creds: MailCreds) => SmtpTransportLike;
}

type ImapConnectAuth = { user: string; pass: string } | { user: string; accessToken: string };

export function openImapSession(
  creds: MailCreds,
  preset: ImapPreset,
  deps?: {
    createClient?: (opts: { host: string; port: number; secure: boolean; auth: ImapConnectAuth }) => ImapLike;
    /** Called before connect and before every send; failures map to MailError kinds. */
    tokenSource?: TokenSource;
    mailIndex?: MailIndexKey;
  },
  smtp?: SmtpSessionConfig,
): Promise<MailSession> {
  // A settle failure must not change what send() reports about the send itself.
  async function settleQuietly(store: SendIntentStore, id: string, outcome: SendOutcome): Promise<void> {
    try {
      await store.settle(id, outcome);
    } catch {
      // the send outcome stands on its own
    }
  }

  return (async (): Promise<MailSession> => {
    // A token source is consulted before any connect; its failure throws before the client is even built.
    let auth: ImapConnectAuth;
    if (deps?.tokenSource) {
      let accessToken: string;
      try {
        accessToken = await deps.tokenSource();
      } catch (err) {
        throw toMailErrorFromToken(err);
      }
      auth = { user: creds.user, accessToken };
    } else {
      auth = { user: creds.user, pass: creds.secret };
    }
    const connectOpts = {
      host: preset.host,
      port: preset.port,
      secure: preset.secure,
      auth,
    };
    // The default client is a live ImapFlow connection behind the ImapLike adapter.
    const client: ImapLike = deps?.createClient?.(connectOpts) ?? imapFlowClient(new ImapFlow({ ...connectOpts, logger: false }));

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

    const draftsFolder = preset.draftsFolder ?? DEFAULT_DRAFTS_FOLDER;
    let closed = false;
    const mailIndex = deps?.mailIndex ? openMailIndex(deps.mailIndex) : undefined;
    const indexKey = deps?.mailIndex ? mailIndexPath(deps.mailIndex) : undefined;
    const startBackgroundSync = (): void => {
      if (!mailIndex || !deps?.mailIndex || !indexKey || activeMailIndexSyncs.has(indexKey)) return;
      const syncKey = deps.mailIndex;
      const syncClient = deps?.createClient?.(connectOpts) ?? imapFlowClient(new ImapFlow({ ...connectOpts, logger: false }));
      const started = Date.now();
      console.info(`[mail] sync start account=${deps.mailIndex.accountId}`);
      const backgroundSync = (async () => {
        let syncIndex: ReturnType<typeof openMailIndex> | undefined;
        let indexed = 0;
        try {
          await syncClient.connect();
          if (!existsSync(mailIndexPath(syncKey))) return;
          // A disconnect, permission change, person removal or account failure may delete the
          // cache while the provider connection is opening. Do not reopen/create it afterward.
          syncIndex = openMailIndex(syncKey);
          const prior = new Set((syncIndex.db.query("SELECT uid FROM mail").all() as Array<{uid:number}>).map((row) => row.uid));
          const result = await syncMailIndex(syncIndex, syncClient);
          indexed = result.indexed;
          const linked = listAccounts(syncKey.personId).find((account) => account.id === syncKey.accountId && account.person_id === syncKey.personId && account.status === "active");
          if (linked?.verbs.includes("mail_send")) {
            const current = syncIndex.db.query("SELECT uid,message_id AS messageId,from_address AS fromAddress,to_addresses AS toAddresses,subject,list_id AS listId,date FROM mail ORDER BY date DESC").all() as Array<{uid:number;messageId:string;fromAddress:string;toAddresses:string;subject:string;listId:string;date:string}>;
            const rules = openLocalRuleStore(linked.person_id, linked.id);
            // Retry actions for the newest 100 messages; a failed provider write is never recorded as success.
            for (const message of current.slice(0, 100)) {
              const fired = applyLocalRules(rules, { id: encodeImapRowId(message.uid), rfcMessageId: message.messageId, from: message.fromAddress, to: message.toAddresses, subject: message.subject, listId: message.listId, receivedAt: message.date }, new Date(), false);
              for (const entry of fired) {
                const actions = entry.actions;
                try {
                  if (actions.label) { if (!syncClient.messageFlagsAdd) throw new Error("label unsupported"); await syncClient.messageFlagsAdd("INBOX", [message.uid], [actions.label], { uid: true }); }
                  const destination = actions.moveTo ?? (actions.archive ? "Archive" : undefined);
                  const movedTo = destination === undefined ? undefined : await moveAndTrack(syncClient, message.uid, message.messageId, destination);
                  rules.record({ id: `firing-${crypto.randomUUID()}`, ruleId: entry.ruleId, messageId: entry.messageId, at: new Date().toISOString(), actions: { ...actions }, ...(movedTo ? { previousFolder: "inbox", movedTo } : {}) });
                } catch { /* a provider write failure never fails the mail refresh; it is retried on the next sync */ }
              }
            }
          }
          console.info(`[mail] sync done account=${deps.mailIndex!.accountId} indexed=${indexed} complete=${result.complete} seconds=${((Date.now() - started) / 1000).toFixed(1)}`);
        } catch (err) {
          const kind = err instanceof MailError ? err.kind : toMailError(err).kind;
          console.info(`[mail] sync failed account=${deps.mailIndex!.accountId} kind=${kind} indexed=${indexed} seconds=${((Date.now() - started) / 1000).toFixed(1)}`);
        }
        finally { syncIndex?.close(); try { await syncClient.logout(); } catch { /* disconnected */ } }
      })();
      activeMailIndexSyncs.set(indexKey, backgroundSync);
      void backgroundSync.finally(() => { if (activeMailIndexSyncs.get(indexKey) === backgroundSync) activeMailIndexSyncs.delete(indexKey); });
    };
    const transport = smtp ? (smtp.createTransport ?? createSmtpTransport)(smtp.preset, creds) : undefined;

    const session: MailSession = {
      refreshIndex(): void {
        startBackgroundSync();
      },
      async search(q: MailSearch): Promise<MailRow[]> {
        if (closed) throw new MailError("not_connected");
        try {
          const cutoff = Date.now() - 90 * 86400000;
          const oldRange = (q.since !== undefined && Date.parse(q.since) < cutoff) || (q.before !== undefined && Date.parse(q.before) < cutoff);
          let copyBuilding = false;
          let textBuilding = false;
          if (mailIndex && !oldRange) {
            copyBuilding = !mailIndexComplete(mailIndex);
            textBuilding = !!q.text && mailIndexComplete(mailIndex) && !mailIndexTextComplete(mailIndex);
            // Every search also refreshes the copy behind it: new mail, read flags and mail rules.
            startBackgroundSync();
            if (mailIndexComplete(mailIndex) && !textBuilding) {
              const found = searchMailIndex(mailIndex, q);
              const indexedRows = found.rows.map((row) => ({ id: encodeImapRowId(row.uid), from: row.fromName ? `${row.fromName} <${row.fromAddress}>` : row.fromAddress, ...(row.fromAddress ? { address: row.fromAddress } : {}), subject: row.subject, date: row.date, unread: row.unread, ...(row.text ? { preview: row.text.slice(0, 120) } : {}), ...(row.partialMatch ? { searchNote: "Partial text match." } : {}), ...(found.newestSenderDate ? { newestSenderDate: found.newestSenderDate } : {}), ...(found.corrections.length ? { corrections: found.corrections, searchNote: `Corrected ${found.corrections.join(", ")}.` } : {}) }));
              return Object.assign(indexedRows, { searchNote: found.corrections.length ? `Corrected ${found.corrections.join(", ")}.` : undefined });
            }
          }
          const uids = await client.search("INBOX", preset.searchDialect === "gmail" ? { gmraw: gmailRawQuery(q) } : searchCriteria(q), { all: true });
          const newestFirst = [...new Set(uids)].sort((a, b) => b - a).slice(0, MAX_ROW_COUNT);
          const fetched = await client.fetch("INBOX", newestFirst, ["ENVELOPE", "FLAGS", "BODYSTRUCTURE"], { uid: true });
          const rows: MailSearchRows = [] as unknown as MailSearchRows;
          if (copyBuilding || textBuilding) rows.searchNote = textBuilding ? "The local mail copy is still adding message text; this search used the server." : "The local mail copy is still building; this search used the server.";
          for (const uid of newestFirst) {
            const msg = fetched.get(uid); const env = msg?.envelope ?? {}; const first = Array.isArray(env.from) ? env.from[0] : env.from;
            const rawAddress = first && typeof first === "object" ? (first as { address?: unknown }).address : undefined;
            const row: MailRow = { id: encodeImapRowId(uid), from: envelopeFrom(env.from), subject: envelopeSubject(env.subject), date: envelopeDate(env.date), unread: !msg?.flags?.some((f) => f.toUpperCase().includes("SEEN")) };
            if (typeof rawAddress === "string") { try { row.address = checkAddress(rawAddress); } catch { /* omit invalid address */ } }
            try { const part = pickTextPart(msg?.bodyStructure); if (part) { const body = await client.download("INBOX", uid, part.part, { maxBytes: 2048 }); row.preview = (part.subtype === "html" ? stripTags(contentToString(body.content)) : contentToString(body.content)).replace(/\s+/g, " ").trim().slice(0, 120); } } catch { /* optional preview */ }
            if (copyBuilding) row.searchNote = rows.searchNote;
            rows.push(row);
          }
          return rows.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, MAX_ROW_COUNT);
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
      },

      async read(id: string, opts?: { maxBytes?: number; offset?: number }): Promise<{ text: string; truncated: boolean }> {
        if (closed) throw new MailError("not_connected");
        const uid = decodeImapRowId(id);
        if (uid === undefined) throw new MailError("failed");
        const maxBytes = opts?.maxBytes ?? 20000;
        const offset = opts?.offset ?? 0;
        try {
          const msg = await client.fetchOne("INBOX", uid, ["BODYSTRUCTURE", "BODY.PEEK[HEADER.FIELDS (Message-ID List-Unsubscribe)]"], { uid: true });
          const header = msg.headers === undefined ? "" : msg.headers.toString("utf8");
          const part = pickTextPart(msg.bodyStructure);
          if (!part) throw new MailError("failed");
          const downloaded = await client.download("INBOX", uid, part.part, { maxBytes });
          let text = contentToString(downloaded.content);
          if (part.type === "text" && part.subtype === "html") text = stripTags(text);
          const messageIdHeader = messageIdOf(header);
          return { ...capOutput(text, offset), ...(messageIdHeader ? { messageIdHeader } : {}), ...(/^list-unsubscribe:/im.test(header) ? { unsubscribable: true } : {}) };
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
      },

      async messageId(id: string): Promise<string | undefined> {
        if (closed) throw new MailError("not_connected");
        const uid = decodeImapRowId(id);
        if (uid === undefined) throw new MailError("failed");
        try {
          const value = (await client.fetchOne("INBOX", uid, ["ENVELOPE"], { uid: true })).envelope?.messageId;
          return typeof value === "string" && value !== "" ? value : undefined;
        } catch (err) {
          throw toMailError(err);
        }
      },

      async ruleLabel(id: string, label: string): Promise<void> { const uid = decodeImapRowId(id); if (uid === undefined || !client.messageFlagsAdd) throw new MailError("failed"); await client.messageFlagsAdd("INBOX", [uid], [label], { uid: true }); },
      async ruleUnlabel(id: string, label: string, at?: MovedTo): Promise<void> { const found = await locateRuleMessage(client, id, at); if (!client.messageFlagsRemove) throw new MailError("failed"); await client.messageFlagsRemove(found.folder, [found.uid], [label], { uid: true }); },
      async ruleMove(id: string, folder: string): Promise<void> { const uid = decodeImapRowId(id); if (uid === undefined || !client.messageMove) throw new MailError("failed"); await client.messageMove("INBOX", [uid], folder, { uid: true }); },
      async ruleArchive(id: string): Promise<void> { await session.ruleMove!(id, "Archive"); },
      async ruleRestoreMove(id: string, folder?: string, at?: MovedTo): Promise<void> {
        // The rule moved the message out of the inbox, so its old UID names nothing: find it where it went.
        if (!at) throw new MailError("failed");
        const found = await locateRuleMessage(client, id, at);
        if (!client.messageMove) throw new MailError("failed");
        await client.messageMove(found.folder, [found.uid], !folder || folder.toLowerCase() === "inbox" ? "INBOX" : folder, { uid: true });
      },
      async ruleUnarchive(id: string, at?: MovedTo): Promise<void> { await session.ruleRestoreMove!(id, "INBOX", at); },

      async attachments(id: string): Promise<MailAttachment[]> {
        if (closed) throw new MailError("not_connected");
        const uid = decodeImapRowId(id);
        if (uid === undefined) throw new MailError("failed");
        try {
          const msg = await client.fetchOne("INBOX", uid, ["BODYSTRUCTURE"], { uid: true });
          return attachmentEntries(msg.bodyStructure).map((entry) => entry.attachment);
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
      },

      async readAttachment(id: string, part: number, opts?: { maxBytes?: number }): Promise<{ bytes: Uint8Array; type: string; name: string }> {
        if (closed) throw new MailError("not_connected");
        const uid = decodeImapRowId(id);
        if (uid === undefined) throw new MailError("failed");
        try {
          const msg = await client.fetchOne("INBOX", uid, ["BODYSTRUCTURE"], { uid: true });
          const entries = attachmentEntries(msg.bodyStructure);
          const entry = entries.find((e) => e.attachment.part === part);
          if (!entry) throw new MailError("failed"); // unknown part: fail before any download
          const maxBytes = opts?.maxBytes ?? DEFAULT_ATTACHMENT_MAX_BYTES;
          const downloaded = await client.download("INBOX", uid, entry.node.part, { maxBytes });
          let bytes = new Uint8Array(downloaded.content);
          // second guard: never hand back more than the caller capped at
          if (bytes.byteLength > maxBytes) bytes = bytes.subarray(0, maxBytes);
          return { bytes, type: entry.attachment.type, name: entry.attachment.name };
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
      },

      async send(mail: OutgoingMail): Promise<MailSendResult> {
        if (closed) throw new MailError("not_connected");
        if (!smtp || !transport) throw new MailError("failed");

        // Validate everything before any store or network touch.
        const { from, to, subject } = validateOutgoing(creds.user, mail);

        const domain = from.slice(from.indexOf("@") + 1);
        const messageId = `<${randomUUID()}@${domain}>`;

        // With a token source, refresh first and build this send's transport with the fresh token.
        let sendTransport = transport;
        if (smtp && deps?.tokenSource) {
          let token: string;
          try {
            token = await deps.tokenSource();
          } catch (err) {
            throw toMailErrorFromToken(err);
          }
          sendTransport = (smtp.createTransport ?? createSmtpTransport)(smtp.preset, {
            user: creds.user,
            secret: "",
            accessToken: token,
          });
        }
        const raw = await buildRawMessage({ from, to, subject, text: mail.text, messageId });

        const intentId = randomUUID();
        try {
          await smtp.intents.begin({
            id: intentId,
            messageId,
            from,
            to,
            subject,
            startedAt: new Date().toISOString(),
          });
        } catch {
          throw new MailError("failed");
        }

        try {
          await sendTransport!.sendMail({ envelope: { from, to }, raw });
        } catch (err) {
          const kind = classifySendError(err);
          if (kind === undefined) {
            await settleQuietly(smtp.intents, intentId, "unknown");
            throw new MailError("unknown_outcome");
          }
          await settleQuietly(smtp.intents, intentId, "failed");
          throw new MailError(kind);
        }
        await settleQuietly(smtp.intents, intentId, "sent");

        // The mail is out. A failed Sent append must not undo that.
        if (smtp.preset.smtpSavesSent) {
          return { messageId, sentCopy: "server_saved" };
        }
        try {
          if (!client.append) throw new MailError("failed");
          await client.append(smtp.preset.sentFolder, raw, ["\\Seen"]);
        } catch {
          return { messageId, sentCopy: "append_failed" };
        }
        return { messageId, sentCopy: "appended" };
      },

      async saveDraft(mail: OutgoingMail): Promise<{ draftId: string }> {
        if (closed) throw new MailError("not_connected");
        if (!client.append) throw new MailError("failed");
        // Same validation as send(); no intent row and no SMTP transport here.
        const { from, to, subject } = validateOutgoing(creds.user, mail);
        const domain = from.slice(from.indexOf("@") + 1);
        const messageId = `<${randomUUID()}@${domain}>`;
        try {
          const raw = await buildRawMessage({ from, to, subject, text: mail.text, messageId });
          await client.append(draftsFolder, raw, ["\\Draft", "\\Seen"]);
        } catch (err) {
          if (err instanceof MailError) throw err;
          throw toMailError(err);
        }
        return { draftId: messageId };
      },

      async deleteDraft(draftId: string): Promise<void> {
        if (closed) throw new MailError("not_connected");
        try {
          const uids = await client.search(draftsFolder, { header: { "message-id": draftId } }, { all: true });
          if (!uids.length) return; // already gone, quiet success
          if (!client.messageDelete) throw new MailError("failed");
          await client.messageDelete(draftsFolder, uids, { uid: true });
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

/** How many sent message ids one account keeps in memory at most. */
const SENT_ID_CAP = 200;

/** Folder names that mean "Sent" when no mailbox carries the special-use flag. */
const SENT_FOLDER_NAMES = ["sent", "sent messages", "sent mail", "[gmail]/sent mail"];

/** The Message-ID header value from a raw header block, unfolded and trimmed. Absent gives undefined. */
function messageIdOf(raw: string): string | undefined {
  // the capture keeps folded continuations; unfolding joins them without their leading whitespace
  const match = raw.match(/^message-id:([^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*)/im);
  if (!match) return undefined;
  const value = (match[1] ?? "").replace(/\r?\n[ \t]+/g, "").trim();
  return value === "" ? undefined : value;
}

/**
 * The Message-ID set of the newest SENT_ID_CAP sent messages. The Sent mailbox is found by its
 * special-use flag first, then by folder name. Read only: search plus one headers-only PEEK fetch,
 * no body download, no flag change, no append. Never throws: failures surface as MailError kinds.
 */
export async function fetchImapSentIds(client: ImapLike): Promise<ReadonlySet<string>> {
  let folder: string;
  try {
    if (!client.list) throw new MailError("failed");
    const boxes = await client.list();
    const flagged = boxes.find((b) => b.specialUse === "\\Sent");
    const named = boxes.find((b) => SENT_FOLDER_NAMES.includes(b.path.trim().toLowerCase()));
    const chosen = flagged ?? named;
    if (!chosen) throw new MailError("failed");
    folder = chosen.path;

    const uids = await client.search(folder, {}, { all: true });
    const newestFirst = [...uids].sort((a, b) => b - a).slice(0, SENT_ID_CAP);
    const ids = new Set<string>();
    if (newestFirst.length === 0) return ids;
    const fetched = await client.fetch(folder, newestFirst, ["BODY.PEEK[HEADER.FIELDS (Message-ID)]"], { uid: true });
    for (const uid of newestFirst) {
      const headers = fetched.get(uid)?.headers;
      if (headers === undefined) continue;
      const value = messageIdOf(typeof headers === "string" ? headers : headers.toString("utf8"));
      if (value !== undefined) ids.add(value);
    }
    return ids;
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw toMailError(err);
  }
}

/**
 * Wrap a sent-id lookup with an in-memory fallback per account: the last good set (capped at
 * SENT_ID_CAP ids) is kept, a failed lookup returns it, and a first failure returns an empty set.
 * Never throws. The returned function matches the mailTrigger sentIds dep shape.
 */
export function createSentIdCache(lookup: () => Promise<ReadonlySet<string>>): () => Promise<ReadonlySet<string>> {
  let last: ReadonlySet<string> = new Set();
  return async (): Promise<ReadonlySet<string>> => {
    try {
      const ids = await lookup();
      // insertion order is newest first, so a plain slice keeps the newest ids
      last = ids.size > SENT_ID_CAP ? new Set([...ids].slice(0, SENT_ID_CAP)) : ids;
      return last;
    } catch {
      return last;
    }
  };
}
