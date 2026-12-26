/** MS-MAIL-01: the Microsoft Graph adapter behind the MailSession seam. Plain
 * fetch to one fixed host (GRAPH_BASE), no SDK, no other origin. The token
 * source is consulted before every request and never cached here. Everything
 * that crosses the seam is a MailRow, capped text or a MailError whose message
 * is only the kind string: never response body text, never the token, no logs. */

import { randomUUID } from "node:crypto";

import { accessTokenFor, type OAuthDeps } from "./oauth";
import type { LinkedAccountVerb } from "./store";
import { createSentIdCache } from "./imap";
import {
  MailAttachment,
  MailCreds,
  MailError,
  MailRow,
  MailSearch,
  MailSendResult,
  MailSession,
  OutgoingMail,
  SendIntentStore,
  SendOutcome,
  TokenSource,
  capOutput,
  checkAddress,
} from "./mailSession";

/** The only origin this adapter ever calls. Every request URL starts with it. */
export const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

const MAX_ROW_COUNT = 50;
const MAX_RECIPIENTS = 10;
const DEFAULT_MAX_BYTES = 20_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTACHMENT_NAME = 120;
const DEFAULT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024 + 1;

/** Scopes Home asks Graph for at link time: refresh always, mail read on
 * mail_read, send plus read-write on mail_send (a draft write rides with
 * send), nothing extra for the calendar verbs. No duplicates, stable order. */
export function graphScopes(verbs: LinkedAccountVerb[]): string[] {
  const scopes = ["offline_access"];
  if (verbs.includes("mail_read")) scopes.push("Mail.Read");
  if (verbs.includes("mail_send")) scopes.push("Mail.Send", "Mail.ReadWrite");
  return scopes;
}

/** The account's Graph access token, refreshed through oauth.ts on demand:
 * one call per request, never cached here. */
export function microsoftTokenSource(
  actor: { id: string },
  accountId: string,
  verb: LinkedAccountVerb,
  deps?: OAuthDeps,
): TokenSource {
  return () => accessTokenFor(actor, accountId, verb, deps);
}

/** A Graph mail session: the MailSession seam plus draft create and remove. */
export interface GraphMailSession extends MailSession {
  saveDraft(mail: OutgoingMail): Promise<{ draftId: string }>;
  deleteDraft(draftId: string): Promise<void>;
  /** The Message-ID set of the newest 200 sent messages, with an in-memory fallback on failure. */
  sentIds(): Promise<ReadonlySet<string>>;
}

interface GraphRequest {
  method: "GET" | "POST" | "DELETE";
  /** Path appended to GRAPH_BASE, query string included. */
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}

interface GraphReply {
  status: number;
  /** Parsed JSON body, null when the reply carried none (204, empty bodies). */
  json: unknown;
}

interface GraphMessage {
  id?: unknown;
  subject?: unknown;
  receivedDateTime?: unknown;
  isRead?: unknown;
  bodyPreview?: unknown;
  from?: { emailAddress?: { address?: unknown; name?: unknown } };
  body?: { content?: unknown };
  uniqueBody?: { content?: unknown };
}

interface GraphAttachment {
  id?: unknown;
  name?: unknown;
  size?: unknown;
  contentType?: unknown;
  isInline?: unknown;
  contentBytes?: unknown;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Cut a string to at most maxBytes of UTF-8, never splitting a character. */
function capBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/** One search value inside a Graph $filter: single quotes doubled so the
 * filter stays one literal. */
function filterValue(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** A date value for $filter: parsed, rejected when unparseable, emitted UTC ISO. */
function filterDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new MailError("failed");
  return d.toISOString();
}

/** The row's sender as "Name <addr>", or the bare address when Graph named none. */
function senderOf(message: GraphMessage): string {
  const email = emailOf(message);
  const name = str(message.from?.emailAddress?.name).trim();
  return name !== "" && email !== "" ? `${name} <${email}>` : email;
}

function emailOf(message: GraphMessage): string {
  return str(message.from?.emailAddress?.address);
}

/** Validate recipients (1 to 10), refuse NUL in subject or text, flatten CR/LF
 * in the subject to spaces. Returns what goes into the Graph message. */
function prepareMail(creds: MailCreds, mail: OutgoingMail): { to: string[]; subject: string; text: string } {
  if (!Array.isArray(mail.to) || mail.to.length < 1 || mail.to.length > MAX_RECIPIENTS) {
    throw new MailError("bad_address");
  }
  const to = mail.to.map((addr) => checkAddress(addr));
  if (mail.subject.includes("\0") || mail.text.includes("\0")) throw new MailError("bad_address");
  return { to, subject: mail.subject.replace(/[\r\n]/g, " "), text: mail.text };
}

function graphMessage(subject: string, text: string, to: string[]): unknown {
  return {
    subject,
    body: { contentType: "Text", content: text },
    toRecipients: to.map((address) => ({ emailAddress: { address } })),
  };
}

/** A MailError raised before a request ever left the session (a token failure).
 * For send it means the outcome is definite: nothing reached Graph. */
class GraphPreRequestError extends MailError {}

export async function openGraphMailSession(
  creds: MailCreds,
  deps: { tokenSource: TokenSource; fetch?: typeof fetch; intents?: SendIntentStore },
): Promise<GraphMailSession> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const intents = deps.intents;
  const shortToGraphId = new Map<string, string>();
  // Graph attachment ids per short message id, in listed order.
  const graphAttachmentIds = new Map<string, string[]>();
  let closed = false;

  /** A token failure is a MailError: timed_out stays, everything else says the
   * account is not connected. Only the kind survives, never the token. */
  async function token(): Promise<string> {
    try {
      return await deps.tokenSource();
    } catch (err) {
      const kind = (err as { kind?: unknown })?.kind;
      throw new GraphPreRequestError(kind === "timed_out" ? "timed_out" : "not_connected");
    }
  }

  /** One Graph call. The token source is asked every time; a rejection or an
   * abort is a timeout, and nothing of the reply ever reaches an error. */
  async function call(req: GraphRequest): Promise<GraphReply> {
    const bearer = await token();
    const headers: Record<string, string> = { Authorization: `Bearer ${bearer}`, ...req.headers };
    let body: string | undefined;
    if (req.body !== undefined) {
      body = JSON.stringify(req.body);
      headers["Content-Type"] = "application/json";
    }
    let response: Response;
    try {
      response = await doFetch(`${GRAPH_BASE}${req.path}`, {
        method: req.method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new MailError("timed_out");
    }
    let json: unknown = null;
    if (response.status !== 204) {
      try {
        json = await response.json();
      } catch {
        json = null;
      }
    }
    return { status: response.status, json };
  }

  /** Read-path status mapping: auth is not_connected, throttling is timed_out,
   * anything else non-ok is failed. */
  function requireOk(reply: GraphReply, statuses: number[]): void {
    if (statuses.includes(reply.status)) return;
    if (reply.status === 401 || reply.status === 403) throw new MailError("not_connected");
    if (reply.status === 429) throw new MailError("timed_out");
    throw new MailError("failed");
  }

  async function search(q: MailSearch): Promise<MailRow[]> {
    const filters: string[] = [];
    if (q.from) filters.push(`from/emailAddress/address eq ${filterValue(q.from)}`);
    if (q.subject) filters.push(`contains(subject,${filterValue(q.subject)})`);
    if (q.since) filters.push(`receivedDateTime ge ${filterDate(q.since)}`);
    if (q.before) filters.push(`receivedDateTime lt ${filterDate(q.before)}`);
    if (q.unread) filters.push("isRead eq false");

    const params = new URLSearchParams();
    params.set("$top", String(MAX_ROW_COUNT));
    // Graph refuses $orderby alongside $search, so text searches drop the sort.
    if (!q.text) params.set("$orderby", "receivedDateTime desc");
    params.set("$select", "id,subject,from,receivedDateTime,isRead,bodyPreview");
    if (filters.length) params.set("$filter", filters.join(" and "));
    if (q.text) params.set("$search", `"${q.text.replaceAll('"', "")}"`);

    const reply = await call({ method: "GET", path: `/me/messages?${params.toString()}` });
    requireOk(reply, [200]);
    const values = Array.isArray((reply.json as { value?: unknown })?.value)
      ? ((reply.json as { value: unknown[] }).value as GraphMessage[])
      : [];
    const rows: MailRow[] = [];
    for (const [i, message] of values.slice(0, MAX_ROW_COUNT).entries()) {
      const id = `m${i + 1}`;
      rows.push({
        id,
        from: senderOf(message),
        subject: str(message.subject),
        date: str(message.receivedDateTime),
        unread: message.isRead !== true,
        preview: str(message.bodyPreview).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120),
      });
      shortToGraphId.set(id, str(message.id));
    }
    return rows;
  }

  async function read(id: string, opts?: { maxBytes?: number; offset?: number }): Promise<{ text: string; truncated: boolean }> {
    const graphId = shortToGraphId.get(id);
    if (graphId === undefined) throw new MailError("failed");
    const params = new URLSearchParams({ $select: "body,uniqueBody" });
    const reply = await call({
      method: "GET",
      path: `/me/messages/${encodeURIComponent(graphId)}?${params.toString()}`,
      headers: { Prefer: 'outlook.body-content-type="text"' },
    });
    requireOk(reply, [200]);
    const message = (reply.json ?? {}) as GraphMessage;
    // Graph answers with whichever body the Prefer header asked for; body first,
    // uniqueBody as the fallback, and never anything but text.
    const text = str(message.body?.content) || str(message.uniqueBody?.content);
    return capOutput(capBytes(text, opts?.maxBytes ?? DEFAULT_MAX_BYTES), opts?.offset ?? 0);
  }

  /** List a message's file attachments (inline parts stay out) and remember the Graph attachment ids per part. */
  async function listAttachments(id: string): Promise<{ attachments: MailAttachment[]; ids: string[] }> {
    const graphId = shortToGraphId.get(id);
    if (graphId === undefined) throw new MailError("failed");
    const params = new URLSearchParams({ $select: "id,name,size,contentType,isInline", $top: "20" });
    const reply = await call({
      method: "GET",
      path: `/me/messages/${encodeURIComponent(graphId)}/attachments?${params.toString()}`,
    });
    requireOk(reply, [200]);
    const values = Array.isArray((reply.json as { value?: unknown })?.value)
      ? ((reply.json as { value: unknown[] }).value as GraphAttachment[])
      : [];
    const kept = values.filter((att) => str(att.name) !== "" && att.isInline !== true);
    const ids = kept.map((att) => str(att.id));
    graphAttachmentIds.set(id, ids);
    const attachments = kept.map((att, i) => ({
      part: i + 1,
      name: str(att.name).slice(0, MAX_ATTACHMENT_NAME),
      size: typeof att.size === "number" ? att.size : 0,
      type: str(att.contentType) || "application/octet-stream",
    }));
    return { attachments, ids };
  }

  async function attachments(id: string): Promise<MailAttachment[]> {
    return (await listAttachments(id)).attachments;
  }

  async function readAttachment(id: string, part: number, opts?: { maxBytes?: number }): Promise<{ bytes: Uint8Array; type: string; name: string }> {
    const { attachments: list, ids } = await listAttachments(id);
    const index = list.findIndex((att) => att.part === part);
    if (index < 0) throw new MailError("failed");
    const att = list[index];
    if (!att) throw new MailError("failed");
    const maxBytes = opts?.maxBytes ?? DEFAULT_ATTACHMENT_MAX_BYTES;
    // refuse an oversized attachment before its content is ever requested
    if (att.size > maxBytes) throw new MailError("failed");
    const attId = ids[index];
    const reply = await call({
      method: "GET",
      path: `/me/messages/${encodeURIComponent(shortToGraphId.get(id) ?? "")}/attachments/${encodeURIComponent(attId ?? "")}`,
    });
    requireOk(reply, [200]);
    const raw = (reply.json ?? {}) as GraphAttachment;
    if (typeof raw.contentBytes !== "string") throw new MailError("failed");
    return { bytes: new Uint8Array(Buffer.from(raw.contentBytes, "base64")), type: att.type, name: att.name };
  }

  async function saveDraft(mail: OutgoingMail): Promise<{ draftId: string }> {
    const prepared = prepareMail(creds, mail);
    const reply = await call({
      method: "POST",
      path: "/me/messages",
      body: graphMessage(prepared.subject, prepared.text, prepared.to),
    });
    requireOk(reply, [201, 200]);
    return { draftId: str((reply.json as { id?: unknown })?.id) };
  }

  async function deleteDraft(draftId: string): Promise<void> {
    const reply = await call({ method: "DELETE", path: `/me/messages/${encodeURIComponent(draftId)}` });
    if (reply.status === 404) return; // already gone: a quiet success
    requireOk(reply, [204, 200]);
  }

  /** The newest 200 sent messages from the sentitems folder, selecting internetMessageId.
   * Read only: one GET, no body fetch beyond the select, nothing written. */
  async function sentMessageIds(): Promise<ReadonlySet<string>> {
    const params = new URLSearchParams({ $select: "internetMessageId", $top: "200", $orderby: "receivedDateTime desc" });
    const reply = await call({ method: "GET", path: `/me/mailFolders/sentitems/messages?${params.toString()}` });
    requireOk(reply, [200]);
    const values = Array.isArray((reply.json as { value?: unknown })?.value)
      ? ((reply.json as { value: unknown[] }).value as { internetMessageId?: unknown }[])
      : [];
    const ids = new Set<string>();
    for (const message of values.slice(0, 200)) {
      const id = str(message.internetMessageId).trim();
      if (id !== "") ids.add(id);
    }
    return ids;
  }

  // One cache per session (one account): a failed lookup returns the last good set, never throws.
  const cachedSentIds = createSentIdCache(sentMessageIds);

  /** A settle failure never changes what send() reports about the send. */
  async function settleQuietly(id: string, outcome: SendOutcome): Promise<void> {
    if (!intents) return;
    try {
      await intents.settle(id, outcome);
    } catch {
      // the send outcome stands on its own
    }
  }

  async function send(mail: OutgoingMail): Promise<MailSendResult> {
    const prepared = prepareMail(creds, mail);
    const messageId = `<${randomUUID()}@maipai>`;
    const intentId = randomUUID();
    if (intents) {
      try {
        await intents.begin({
          id: intentId,
          messageId,
          from: creds.user,
          to: prepared.to,
          subject: prepared.subject,
          startedAt: new Date().toISOString(),
        });
      } catch {
        throw new MailError("failed");
      }
    }

    let status: number;
    try {
      const reply = await call({
        method: "POST",
        path: "/me/sendMail",
        body: { message: graphMessage(prepared.subject, prepared.text, prepared.to), saveToSentItems: true },
      });
      status = reply.status;
    } catch (err) {
      // A token failure is definite (nothing went out); a rejected request is not.
      if (err instanceof GraphPreRequestError) {
        await settleQuietly(intentId, "failed");
        throw new MailError(err.kind);
      }
      await settleQuietly(intentId, "unknown");
      throw new MailError("unknown_outcome");
    }

    if (status >= 200 && status < 300) {
      await settleQuietly(intentId, "sent");
      return { messageId, sentCopy: "server_saved" }; // Graph keeps the Sent copy; never append one here
    }
    if (status === 401) {
      await settleQuietly(intentId, "failed");
      throw new MailError("not_connected");
    }
    if (status === 429) {
      // Graph refused before sending, so the send is definitely over.
      await settleQuietly(intentId, "failed");
      throw new MailError("timed_out");
    }
    if (status >= 500) {
      await settleQuietly(intentId, "unknown");
      throw new MailError("unknown_outcome");
    }
    await settleQuietly(intentId, "failed");
    throw new MailError("failed");
  }

  async function guard<T>(work: () => Promise<T>): Promise<T> {
    if (closed) throw new MailError("not_connected");
    return work();
  }

  return {
    search: (q) => guard(() => search(q)),
    read: (id, opts) => guard(() => read(id, opts)),
    attachments: (id) => guard(() => attachments(id)),
    readAttachment: (id, part, opts) => guard(() => readAttachment(id, part, opts)),
    saveDraft: (mail) => guard(() => saveDraft(mail)),
    deleteDraft: (draftId) => guard(() => deleteDraft(draftId)),
    sentIds: () => guard(() => cachedSentIds()),
    send: (mail) => guard(() => send(mail)),
    async close(): Promise<void> {
      closed = true;
    },
  };
}
