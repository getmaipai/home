/** MAIL-IMAP-01: the mail session seam. Pure types and helpers only, no imapflow import.
 * Home holds a MailSession per read; the IMAP adapter in imap.ts is the only
 * implementation. Errors crossing the seam are MailError with a kind, and the
 * message is only the kind string: never server text, never the secret. */

export type MailFailureKind = "not_connected" | "timed_out" | "failed";

export class MailError extends Error {
  kind: MailFailureKind;
  constructor(kind: MailFailureKind) {
    super(kind);
    this.name = "MailError";
    this.kind = kind;
  }
}

export interface MailSearch {
  from?: string;
  subject?: string;
  text?: string;
  since?: string; // ISO date
  before?: string; // ISO date
  unread?: boolean;
}

export interface MailRow {
  id: string; // short ids "m1".."m10"
  from: string;
  subject: string;
  date: string;
  unread: boolean;
}

export interface MailCreds {
  user: string;
  secret: string;
}

export interface MailSession {
  /** At most 10 rows, newest first. */
  search(q: MailSearch): Promise<MailRow[]>;
  /** Text capped at maxBytes (default 20000), output at 6000 chars from offset (default 0). */
  read(id: string, opts?: { maxBytes?: number; offset?: number }): Promise<{ text: string; truncated: boolean }>;
  close(): Promise<void>;
}

const OUTPUT_LIMIT = 6000;

/** Slice a text to at most 6000 characters starting at offset. */
export function capOutput(text: string, offset = 0): { text: string; truncated: boolean } {
  const start = Math.max(0, offset);
  const out = text.slice(start, start + OUTPUT_LIMIT);
  const truncated = text.length - start > OUTPUT_LIMIT;
  return { text: out, truncated };
}
