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
import type { MailSearch, TokenSource } from "./mailSession";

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
