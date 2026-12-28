// PROVIDER-WIRE-01: the one place a linked account becomes a live mail or calendar session. The row's provider and
// auth pick the adapter and the preset; the secret never leaves here. Password accounts (icloud, fastmail, other)
// open IMAP/CalDAV with the app password from secretFor; Google opens IMAP/CalDAV with an OAuth bearer token from
// googleTokenSource; Microsoft opens Graph with microsoftTokenSource. An oauth account passes "" as its secret: the
// adapter takes the token from the token source, so the refresh token never enters a session. Unknown providers
// fall back to the iCloud preset on password auth, which is the old behavior. Errors crossing out of here are a
// MailError or CalendarError kind only: never a secret, never a token, never provider text.
// GOOGLE-SCOPE-01 routes the Google mail and calendar legs by grant: new grants carry the narrow scopes
// (gmail.readonly, calendar.readonly) and open over the REST adapters; accounts linked earlier keep the broad
// scopes (mail.google.com, auth/calendar) and the IMAP and CalDAV adapters.
// CONTACTS-RESOLVE-01 adds the contacts leg: openContactsSessionFor opens CardDAV for google and the password
// providers or Graph contacts for microsoft, and every error crossing out is a ContactsError kind only.
import { reportAccountFailure } from "./accountFailure";
import { openCaldavSession, toCalendarError } from "./caldav";
import { googleTokenSource } from "./google";
import { microsoftTokenSource, openGraphMailSession } from "./graphMail";
import { openGraphCalendarSession } from "./graphCal";
import { ImapFlow } from "imapflow";
import { openImapSession, toMailErrorFromToken, type ImapLike, type SmtpSessionConfig } from "./imap";
import { imapFlowClient } from "./imapFlowClient";
import { CalendarError, type CalendarSession } from "./calendarSession";
import { carddavPresetFor, openCarddavSession, toContactsError } from "./contactsDav";
import { ContactsError, type ContactsSession } from "./contactsSession";
import { openGraphContactsSession } from "./graphContacts";
import { openGmailSession, openGoogleCalendarSession } from "./googleRest";
import { MailError, type MailCreds, type MailSession, type SendIntentStore } from "./mailSession";
import { dataDir } from "@/lib/paths";
import { defaultStore, resolvePreset, type PresetKind, type PresetStore, type ResolvedPreset } from "./presets";
import { secretFor, type LinkedAccountVerb, type LinkedAccountWire } from "./store";
import type { OAuthDeps } from "./oauth";

/** What a caller may replace: the OAuth wiring, the other-server preset store, and each adapter's open function. */
export interface SessionDeps {
  oauth?: OAuthDeps;
  presets?: PresetStore;
  openImap?: typeof openImapSession;
  openCaldav?: typeof openCaldavSession;
  openGraphMail?: typeof openGraphMailSession;
  openGraphCalendar?: typeof openGraphCalendarSession;
  openGmail?: typeof openGmailSession;
  openGoogleCalendar?: typeof openGoogleCalendarSession;
  openCarddav?: typeof openCarddavSession;
  openGraphContacts?: typeof openGraphContactsSession;
}

/** Options a mail open takes: the send intent table and whether this is a write (draft/send) session. */
export interface OpenMailOptions {
  intents?: SendIntentStore;
  write?: boolean;
  deps?: SessionDeps;
}

/** Options a calendar open takes. */
export interface OpenCalendarOptions {
  deps?: SessionDeps;
}

/** Options a contacts open takes. */
export interface OpenContactsOptions {
  deps?: SessionDeps;
}

// Bench and tests only: an opener set here stands in for the real adapters when the caller passes no deps.
let benchDeps: SessionDeps | null = null;

export function __setSessionDepsForBench(deps: SessionDeps | null): void {
  benchDeps = deps;
}

/** The preset store to read from when a caller gives none. */
function presetStore(deps: SessionDeps): PresetStore {
  return deps.presets ?? defaultStore;
}

/** A write session needs the SMTP transport, which needs this person's intent table; without one it stays a read. */
function smtpConfig(preset: ResolvedPreset, opts?: OpenMailOptions): SmtpSessionConfig | undefined {
  if (opts?.write !== true || opts.intents === undefined) return undefined;
  return { preset: preset.smtp, intents: opts.intents };
}

/** True when this row's provider and auth pair can be opened at all: oauth rows are google/microsoft, everything
 * else that works here is a password row. Any other pairing is a mismatch. */
function pairingOk(account: LinkedAccountWire): boolean {
  if (account.provider === "google" || account.provider === "microsoft") return account.auth === "oauth";
  return account.auth === "password";
}

/** One mail session for one linked account, chosen by its provider. Throws MailError with a kind only. */
export async function openMailSessionFor(
  actor: { id: string },
  account: LinkedAccountWire,
  verb: LinkedAccountVerb,
  opts?: OpenMailOptions,
): Promise<MailSession> {
  const deps: SessionDeps = opts?.deps ?? benchDeps ?? {};
  // Set once the provider is being signed in to: a not_connected before that is our own setup, not a refused sign-in.
  let signingIn = false;
  try {
    if (!pairingOk(account)) throw new MailError("not_connected");
    const creds: MailCreds = { user: account.account, secret: "" };
    if (account.provider === "microsoft") {
      const tokenSource = microsoftTokenSource(actor, account.id, verb, deps.oauth);
      signingIn = true;
        return await (deps.openGraphMail ?? openGraphMailSession)(creds, {
        tokenSource,
        intents: opts?.write === true ? opts.intents : undefined,
      });
    }
    if (account.provider === "google") {
      const preset = resolvePreset("google", presetStore(deps));
      if (preset === null) throw new MailError("not_connected");
      const tokenSource = googleTokenSource(actor, account.id, verb, deps.oauth);
      // Narrow grant: the OAuth token only works over the Gmail REST API, so open the REST adapter there.
      if (account.granted_scopes.includes("https://www.googleapis.com/auth/gmail.readonly")) {
        signingIn = true;
        return await (deps.openGmail ?? openGmailSession)(creds, {
          tokenSource,
          intents: opts?.write === true ? opts.intents : undefined,
        });
      }
      signingIn = true;
        return await (deps.openImap ?? openImapSession)(creds, preset.imap, { tokenSource, mailIndex: { dataDir, personId: actor.id, accountId: account.id } }, smtpConfig(preset, opts));
    }
    // Password auth: the preset named by the provider, or the iCloud preset for a provider Home does not know.
    const kind: PresetKind = account.provider === "fastmail" || account.provider === "other" ? account.provider : "icloud";
    const preset = resolvePreset(kind, presetStore(deps));
    if (preset === null) throw new MailError("not_connected");
    const secret = secretFor(actor, account.id, verb);
    if (secret === null) throw new MailError("not_connected");
    signingIn = true;
        return await (deps.openImap ?? openImapSession)({ user: account.account, secret }, preset.imap, { mailIndex: { dataDir, personId: actor.id, accountId: account.id } }, smtpConfig(preset, opts));
  } catch (err) {
    // A token failure maps through the mail kinds; anything else that is not already a MailError becomes failed.
    const failure = err instanceof MailError ? err : toMailErrorFromToken(err);
    if (signingIn && failure.kind === "not_connected") await reportAccountFailure(actor.id, account.id);
    throw failure;
  }
}

/** One calendar session for one linked account, chosen by its provider. Throws CalendarError with a kind only. */
/** The server name a provider writes at the top of Authentication-Results, by IMAP host. Only names Home is sure of: a reply whose sender check cannot be made alerts nothing (PA2). */
const AUTHSERV_IDS: Readonly<Record<string, string>> = { "imap.gmail.com": "mx.google.com" };

export type ReplyCheckClient = { client: ImapLike; authservId: string };

/** W3-B2: a connected read-only IMAP client for the reply check, or null when this account cannot be checked (Microsoft, the narrow Gmail grant, a server whose sender stamp Home does not know). */
export async function openReplyCheckClient(
  actor: { id: string },
  account: LinkedAccountWire,
  deps: SessionDeps & { createClient?: (opts: ConstructorParameters<typeof ImapFlow>[0]) => ImapLike } = {},
): Promise<ReplyCheckClient | null> {
  if (!pairingOk(account) || account.provider === "microsoft") return null;
  if (account.provider === "google" && account.granted_scopes.includes("https://www.googleapis.com/auth/gmail.readonly")) return null;
  const kind: PresetKind = account.provider === "google" || account.provider === "fastmail" || account.provider === "other" ? account.provider : "icloud";
  const preset = resolvePreset(kind, presetStore(deps));
  const authservId = preset === null ? undefined : AUTHSERV_IDS[preset.imap.host.toLowerCase()];
  if (preset === null || authservId === undefined) return null;
  let auth: { user: string; pass: string } | { user: string; accessToken: string };
  if (account.provider === "google") {
    auth = { user: account.account, accessToken: await googleTokenSource(actor, account.id, "mail_read", deps.oauth)() };
  } else {
    const secret = secretFor(actor, account.id, "mail_read");
    if (secret === null) return null;
    auth = { user: account.account, pass: secret };
  }
  const opts = { host: preset.imap.host, port: preset.imap.port, secure: preset.imap.secure, auth, logger: false as const };
  const client = deps.createClient?.(opts) ?? imapFlowClient(new ImapFlow(opts));
  await client.connect();
  return { client, authservId };
}

export async function openCalendarSessionFor(
  actor: { id: string },
  account: LinkedAccountWire,
  verb: LinkedAccountVerb,
  opts?: OpenCalendarOptions,
): Promise<CalendarSession> {
  const deps: SessionDeps = opts?.deps ?? benchDeps ?? {};
  try {
    if (!pairingOk(account)) throw new CalendarError("not_connected");
    const creds = { user: account.account, secret: "" };
    if (account.provider === "microsoft") {
      const tokenSource = microsoftTokenSource(actor, account.id, verb, deps.oauth);
      // The account address enables getSchedule (free slots) on the Graph session.
      return await (deps.openGraphCalendar ?? openGraphCalendarSession)({ tokenSource, user: account.account });
    }
    if (account.provider === "google") {
      const preset = resolvePreset("google", presetStore(deps));
      if (preset === null) throw new CalendarError("not_connected");
      if (preset.caldav === null) throw new CalendarError("not_connected");
      const tokenSource = googleTokenSource(actor, account.id, verb, deps.oauth);
      // Narrow grant: the OAuth token only works over the Calendar REST API, so open the REST adapter there.
      if (account.granted_scopes.includes("https://www.googleapis.com/auth/calendar.readonly")) {
        return await (deps.openGoogleCalendar ?? openGoogleCalendarSession)({ tokenSource });
      }
      return await (deps.openCaldav ?? openCaldavSession)(creds, preset.caldav, { tokenSource });
    }
    const kind: PresetKind = account.provider === "fastmail" || account.provider === "other" ? account.provider : "icloud";
    const preset = resolvePreset(kind, presetStore(deps));
    if (preset === null || preset.caldav === null) throw new CalendarError("not_connected");
    const secret = secretFor(actor, account.id, verb);
    if (secret === null) throw new CalendarError("not_connected");
    return await (deps.openCaldav ?? openCaldavSession)({ user: account.account, secret }, preset.caldav);
  } catch (err) {
    // toCalendarError already maps an OAuthError kind (expired -> not_connected, timed_out -> timed_out).
    if (err instanceof CalendarError) throw err;
    throw toCalendarError(err);
  }
}

/** One contacts session for one linked account, chosen by its provider. Throws ContactsError with a kind only. */
export async function openContactsSessionFor(
  actor: { id: string },
  account: LinkedAccountWire,
  verb: LinkedAccountVerb,
  opts?: OpenContactsOptions,
): Promise<ContactsSession> {
  const deps: SessionDeps = opts?.deps ?? {};
  try {
    if (!pairingOk(account)) throw new ContactsError("not_connected");
    const creds = { user: account.account, secret: "" };
    if (account.provider === "microsoft") {
      const tokenSource = microsoftTokenSource(actor, account.id, verb, deps.oauth);
      return await (deps.openGraphContacts ?? openGraphContactsSession)({ tokenSource });
    }
    if (account.provider === "google") {
      const preset = carddavPresetFor("google");
      if (preset === null) throw new ContactsError("not_connected");
      const tokenSource = googleTokenSource(actor, account.id, verb, deps.oauth);
      return await (deps.openCarddav ?? openCarddavSession)(creds, preset, { tokenSource });
    }
    // Password auth: "other" has no CardDAV preset until a typed server URL exists, so it is not connected here.
    if (account.provider === "other") throw new ContactsError("not_connected");
    const kind = account.provider === "fastmail" ? "fastmail" as const : "icloud" as const;
    const preset = carddavPresetFor(kind);
    if (preset === null) throw new ContactsError("not_connected");
    const secret = secretFor(actor, account.id, verb);
    if (secret === null) throw new ContactsError("not_connected");
    return await (deps.openCarddav ?? openCarddavSession)({ user: account.account, secret }, preset);
  } catch (err) {
    // toContactsError already maps an OAuthError kind (expired -> not_connected, timed_out -> timed_out).
    if (err instanceof ContactsError) throw err;
    throw toContactsError(err);
  }
}
