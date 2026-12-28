/** MAIL-IMAP-01: the mail session seam. Pure types and helpers only, no imapflow import.
 * Home holds a MailSession per read; the IMAP adapter in imap.ts is the only
 * implementation. Errors crossing the seam are MailError with a kind, and the
 * message is only the kind string: never server text, never the secret. */

export type MailFailureKind =
  | "not_connected"
  | "timed_out"
  | "failed"
  | "bad_address"
  | "unknown_outcome";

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
  /** Bare sender address, only set when it passes checkAddress. Never a display name form. */
  address?: string;
  subject: string;
  date: string;
  unread: boolean;
  /** True when this row was included by the recent sender/subject header fallback. */
  headerMatch?: boolean;
  /** Short, plain-text body preview from a bounded provider fetch. Untrusted mail text. */
  preview?: string;
  /** Set by an adapter when a local fuzzy sender match found this row. */
  matchedName?: string;
  /** Typed subject words locally matched to header words, stated for transparency. */
  matchedSubject?: string;
  /** Search coverage note, present when a sender search returned no rows. */
  searchNote?: string;
  /** Local index typo corrections, stated alongside the result. */
  corrections?: string[];
  /** The text query included this row by meeting its minimum word threshold. */
  partialMatch?: boolean;
  /** Newest indexed message date for the sender, across the complete sender result set. */
  newestSenderDate?: string;
}

/** Search result envelope keeps coverage metadata even when there are no rows. */
export type MailSearchRows = MailRow[] & { searchNote?: string };

export interface MailCreds {
  user: string;
  secret: string;
  /** OAuth access token for an account whose secret is a refresh token (Google). */
  accessToken?: string;
}

/** Where an adapter gets a fresh access token before every connect and every
 * send. The caller owns the refresh (oauth.ts accessTokenFor); the adapters
 * never cache a token. */
export type TokenSource = () => Promise<string>;

/** Mail to send. 1 to 10 recipients; no Cc, Bcc, attachments or HTML in v1. */
export interface OutgoingMail {
  to: string[];
  subject: string;
  text: string;
}

/** Written to the intent store before the transport is called (slice 10 backs it with a table). */
export interface SendIntent {
  id: string;
  messageId: string;
  from: string;
  to: string[];
  subject: string;
  startedAt: string;
}

export type SendOutcome = "sent" | "unknown" | "failed";

export interface SendIntentStore {
  begin(intent: SendIntent): Promise<void>;
  settle(id: string, outcome: SendOutcome): Promise<void>;
}

export interface MailSendResult {
  messageId: string;
  sentCopy: "appended" | "server_saved" | "append_failed";
}

/** One attachment a message carries. part is 1-based, in the order the server lists them. */
export interface MailAttachment {
  part: number;
  name: string;
  size: number;
  type: string;
}

/** Where a mail rule moved a message (see mailRules.ts). */
type MovedTo = import("./mailRules").MovedTo;

export interface MailSession {
  /** Start a background refresh of the local mail index, when supported. */
  refreshIndex?(): void;
  /** The Message-ID header of one of this session's message ids, for writes that need an id a move does not change. */
  messageId?(id: string): Promise<string | undefined>;
  /** At most 10 rows, newest first. */
  search(q: MailSearch): Promise<MailSearchRows>;
  /** Send one outgoing mail. Never retries: an unclear failure is "unknown_outcome". */
  send(mail: OutgoingMail): Promise<MailSendResult>;
  /** Save a draft to the drafts folder. draftId is the fixed Message-ID string of the saved draft. */
  saveDraft(mail: OutgoingMail): Promise<{ draftId: string }>;
  /** Delete a saved draft by its Message-ID draftId. A missing draft is a quiet success. */
  deleteDraft(draftId: string): Promise<void>;
  /** Text capped at maxBytes (default 20000), output at 6000 chars from offset (default 0). */
  read(id: string, opts?: { maxBytes?: number; offset?: number }): Promise<{ text: string; truncated: boolean; messageIdHeader?: string; unsubscribable?: boolean }>;
  /** List attachments for one of this session's own message ids. Optional: adapters without support omit it. */
  attachments?(id: string): Promise<MailAttachment[]>;
  /** Fetch one attachment's bytes by part number, for one of this session's own message ids. Must stop reading at maxBytes. Optional like attachments. */
  readAttachment?(id: string, part: number, opts?: { maxBytes?: number }): Promise<{ bytes: Uint8Array; type: string; name: string }>;
  /** Optional local IMAP organization operations used by approved Home mail rules and their Undo. */
  ruleLabel?(id: string, label: string): Promise<void>;
  ruleUnlabel?(id: string, label: string, movedTo?: MovedTo): Promise<void>;
  ruleMove?(id: string, folder: string): Promise<void>;
  ruleArchive?(id: string): Promise<void>;
  ruleRestoreMove?(id: string, folder?: string, movedTo?: MovedTo): Promise<void>;
  ruleUnarchive?(id: string, movedTo?: MovedTo): Promise<void>;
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

const LOCAL_PART_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

/** Strict bare address `local@domain`. Returns the trimmed address or throws MailError("bad_address"). */
export function checkAddress(addr: string): string {
  const trimmed = addr.trim();
  if (
    trimmed === "" ||
    trimmed.length > 254 ||
    /[\r\n\0]/.test(trimmed) ||
    /[^\x21-\x7e]/.test(trimmed)
  ) {
    throw new MailError("bad_address");
  }
  const at = trimmed.indexOf("@");
  if (at <= 0 || at !== trimmed.lastIndexOf("@") || at === trimmed.length - 1) {
    throw new MailError("bad_address");
  }
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (!LOCAL_PART_RE.test(local)) {
    throw new MailError("bad_address");
  }
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((l) => DOMAIN_LABEL_RE.test(l))) {
    throw new MailError("bad_address");
  }
  return trimmed;
}
