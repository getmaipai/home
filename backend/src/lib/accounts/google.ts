/** GOOGLE-01: the Google preset for the IMAP, SMTP and CalDAV adapters plus
 * Gmail's X-GM-RAW search dialect. googleTokenSource wires oauth.ts
 * accessTokenFor to the adapters' TokenSource seam, so an expired access token
 * refreshes before every connect and every send. No token ever leaves in an
 * error message; the presets hold no secrets. */

import { accessTokenFor } from "./oauth";
import type { OAuthDeps } from "./oauth";
import type { LinkedAccountVerb } from "./store";
import type { CaldavPreset } from "./caldav";
import type { ImapPreset, SmtpPreset } from "./imap";
import { MailError, type MailSearch, type TokenSource } from "./mailSession";

export const GOOGLE_IMAP_PRESET: ImapPreset = {
  host: "imap.gmail.com",
  port: 993,
  secure: true,
  searchDialect: "gmail",
};

export const GOOGLE_SMTP_PRESET: SmtpPreset = {
  host: "smtp.gmail.com",
  port: 465,
  secure: true,
  smtpSavesSent: true,
  sentFolder: "[Gmail]/Sent Mail",
};

export const GOOGLE_CALDAV_PRESET: CaldavPreset = {
  serverUrl: "https://apidata.googleusercontent.com/caldav/v2/",
};

/** The Gmail and Calendar scopes Home asks for at link time. */
export const GOOGLE_SCOPES = {
  mail: "https://mail.google.com/",
  calendar: "https://www.googleapis.com/auth/calendar",
} as const;

/** The account's access token, refreshed through oauth.ts on demand: one call
 * per connect or send, never cached here. */
export function googleTokenSource(
  actor: { id: string },
  accountId: string,
  verb: LinkedAccountVerb,
  deps?: OAuthDeps,
): TokenSource {
  return () => accessTokenFor(actor, accountId, verb, deps);
}

/** One value of a Gmail query: quoted when it holds whitespace or a quote,
 * with inner double quotes and backslashes removed. */
function gmValue(value: string): string {
  if (/[\s"]/.test(value)) {
    return `"${value.replaceAll("\\", "").replaceAll('"', "")}"`;
  }
  return value;
}

/** An ISO date ("2026-01-02T...") as Gmail wants it: YYYY/MM/DD. */
function gmDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error("bad date");
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

/** Build the Gmail X-GM-RAW query for a MailSearch:
 * from:x subject:y x-text since->after:YYYY/MM/DD before:YYYY/MM/DD is:unread. */
export function gmailRawQuery(q: MailSearch): string {
  const parts: string[] = [];
  if (q.from) parts.push(`from:${gmValue(q.from)}`);
  if (q.subject) parts.push(`subject:${gmValue(q.subject)}`);
  if (q.text) parts.push(gmValue(q.text));
  if (q.since) parts.push(`after:${gmDate(q.since)}`);
  if (q.before) parts.push(`before:${gmDate(q.before)}`);
  if (q.unread) parts.push("is:unread");
  return parts.join(" ");
}

/** The only origin the Google sent lookup calls. */
const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

/** How many sent messages one lookup inspects at most. */
const SENT_ID_CAP = 200;

/** The Message-ID header value of a Gmail message payload, trimmed. Absent gives undefined. */
function messageIdOf(payload: unknown): string | undefined {
  const headers = Array.isArray((payload as { headers?: unknown } | undefined)?.headers)
    ? ((payload as { headers: unknown[] }).headers as { name?: unknown; value?: unknown }[])
    : [];
  for (const header of headers) {
    if (String(header?.name ?? "").toLowerCase() !== "message-id") continue;
    const value = typeof header.value === "string" ? header.value.trim() : "";
    return value === "" ? undefined : value;
  }
  return undefined;
}

/** One GET against the Gmail base with the bearer from the token source. Nothing of the reply
 * ever reaches an error: failures are MailError kinds only. */
async function gmailGet(doFetch: typeof fetch, tokenSource: TokenSource, path: string): Promise<unknown> {
  let bearer: string;
  try {
    bearer = await tokenSource();
  } catch {
    throw new MailError("not_connected");
  }
  let response: Response;
  try {
    response = await doFetch(`${GMAIL_BASE}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new MailError("timed_out");
  }
  if (response.status === 401 || response.status === 403) throw new MailError("not_connected");
  if (response.status !== 200) throw new MailError("failed");
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * The Message-ID set of the newest SENT_ID_CAP sent messages over Gmail REST: list the SENT label,
 * then read each message in metadata format with the Message-ID header. Read only: GETs, no body
 * download beyond the metadata, nothing written. Throws MailError on failure; wrap with
 * createSentIdCache for the per-account fallback.
 */
export async function fetchGoogleSentIds(deps: {
  tokenSource: TokenSource;
  fetch?: typeof fetch;
}): Promise<ReadonlySet<string>> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const params = new URLSearchParams({ labelIds: "SENT", maxResults: String(SENT_ID_CAP) });
  const listed = (await gmailGet(doFetch, deps.tokenSource, `/messages?${params.toString()}`)) as
    | { messages?: unknown }
    | null;
  const messages = Array.isArray(listed?.messages) ? (listed.messages as { id?: unknown }[]) : [];
  const ids = new Set<string>();
  for (const entry of messages.slice(0, SENT_ID_CAP)) {
    const gmailId = typeof entry.id === "string" ? entry.id : "";
    if (gmailId === "") continue;
    const meta = (await gmailGet(
      doFetch,
      deps.tokenSource,
      `/messages/${encodeURIComponent(gmailId)}?format=metadata&metadataHeaders=Message-ID`,
    )) as { payload?: unknown } | null;
    const value = messageIdOf(meta?.payload);
    if (value !== undefined) ids.add(value);
  }
  return ids;
}
