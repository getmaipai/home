// ACTION-UNDO-03 part C: the undo-runner table for one person, shaped the way undoJournalEntry expects.
// calendar_undo lazily opens this person's own calendar write session (the same account choice and secret
// calendarTool uses for a write). CONTACTS-UNDO-WIRE-01 adds the two contacts runners: contacts_book_restore opens the
// default contacts_write account's CardDAV write client, google_groups_restore its Google groups client; tests inject
// fakes through deps. Every other recipe kind throws the not-connected sentence until its write actions land; the
// route maps any throw to 409.
import type { PersonRow } from "@/types";
import type { JournalRestore } from "./changeJournal";
import type { CalendarCreds, CalendarSession } from "./calendarSession";
import { openCalendarSessionFor } from "./sessions";
import { buildRestoreRunners } from "./restoreRecipes";
import { defaultAccountFor, secretFor, type LinkedAccountWire } from "./store";
import { contactsBookRestoreRunner, type DavContactsWriteLike } from "./contactsSnapshot";
import { googleGroupsRestoreRunner, type GoogleGroupsLike } from "./contactsWriteCloud";
import { carddavPresetFor, openCarddavWriteClient } from "./contactsDav";
import { googlePeopleGroups } from "./googlePeopleGroups";
import { googleTokenSource } from "./google";

/** What a caller may replace: the calendar session open and the two contacts write clients, so tests inject fakes. */
export interface JournalRunnerDeps {
  openSession?: (creds: CalendarCreds, account: LinkedAccountWire) => Promise<CalendarSession>;
  openContactsWrite?: (account: LinkedAccountWire, secret: string | null) => Promise<DavContactsWriteLike>;
  openGoogleGroups?: (account: LinkedAccountWire) => Promise<GoogleGroupsLike>;
}

type UndoRunner = (restore: JournalRestore, snapshot: unknown) => Promise<void>;

/** The sentence every not-yet-wired recipe kind throws; the write code replaces these runners when its actions land. */
const NOT_CONNECTED_MESSAGE = "this kind of undo is not connected yet";

/** The person's contacts_write account and, for a password account, its secret; messages name the next step. */
function contactsWriteAccount(actor: PersonRow): { account: LinkedAccountWire; secret: string | null } {
  const account = defaultAccountFor(actor.id, "contacts_write");
  if (account === null) throw new Error("no contacts account with edit access is linked for this person");
  // An OAuth account holds no stored password; its token source signs the writes instead.
  if (account.auth === "password") {
    const secret = secretFor(actor, account.id, "contacts_write");
    if (secret === null) throw new Error("the contacts account has no secret; reconnect it in Settings");
    return { account, secret };
  }
  return { account, secret: null };
}

/** The real CardDAV write client: the same preset and token-source choices openContactsSessionFor makes. */
async function defaultOpenContactsWrite(
  actor: PersonRow,
  account: LinkedAccountWire,
  secret: string | null,
): Promise<DavContactsWriteLike> {
  const kind = account.provider === "google" ? "google" as const
    : account.provider === "fastmail" ? "fastmail" as const
      : account.provider === "icloud" ? "icloud" as const : null;
  const preset = kind === null ? null : carddavPresetFor(kind);
  if (preset === null) throw new Error("this contacts account has no CardDAV write endpoint yet");
  const tokenSource = account.provider === "google" ? googleTokenSource(actor, account.id, "contacts_write") : undefined;
  return openCarddavWriteClient({ user: account.account, secret: secret ?? "" }, preset, tokenSource);
}

/** The real Google groups client; groups exist only on Google accounts. */
async function defaultOpenGoogleGroups(actor: PersonRow, account: LinkedAccountWire): Promise<GoogleGroupsLike> {
  if (account.provider !== "google") throw new Error("Google contact groups are only on Google accounts");
  return googlePeopleGroups(googleTokenSource(actor, account.id, "contacts_write"));
}

/** This person's runner table for undoJournalEntry, keyed by restore recipe kind. */
export function journalRunnersFor(actor: PersonRow, deps: JournalRunnerDeps = {}): Record<string, UndoRunner> {
  const calendarUndo: UndoRunner = async (restore, snapshot) => {
    // The same account choice and secret a chat calendar write makes: the default calendar_write account.
    const account = defaultAccountFor(actor.id, "calendar_write");
    if (account === null) throw new Error("no calendar with edit access is linked for this person");
    const secret = secretFor(actor, account.id, "calendar_write");
    if (secret === null) throw new Error("the calendar account has no secret; reconnect it in Settings");
    const openSession = deps.openSession ?? ((creds: CalendarCreds, acct: LinkedAccountWire) =>
      openCalendarSessionFor(actor, acct, "calendar_write"));
    const session = await openSession({ user: account.account, secret }, account);
    try {
      const { calendar_undo } = buildRestoreRunners({ calendar: session });
      if (!calendar_undo) throw new Error("no undo runner for calendar_undo");
      await calendar_undo(restore, snapshot);
    } finally {
      await session.close();
    }
  };
  const contactsBookRestore: UndoRunner = async (restore, snapshot) => {
    const { account, secret } = contactsWriteAccount(actor);
    const open = deps.openContactsWrite ?? ((acct: LinkedAccountWire, sec: string | null) =>
      defaultOpenContactsWrite(actor, acct, sec));
    const client = await open(account, secret);
    await contactsBookRestoreRunner(client)(restore, snapshot);
  };
  const googleGroupsRestore: UndoRunner = async (restore, snapshot) => {
    const { account } = contactsWriteAccount(actor);
    const open = deps.openGoogleGroups ?? ((acct: LinkedAccountWire) => defaultOpenGoogleGroups(actor, acct));
    const client = await open(account);
    await googleGroupsRestoreRunner(client)(restore, snapshot);
  };
  const notConnected = (): UndoRunner => async () => {
    throw new Error(NOT_CONNECTED_MESSAGE);
  };
  return {
    calendar_undo: calendarUndo,
    imap_move_back: notConnected(),
    imap_flags_back: notConnected(),
    dav_event_restore: notConnected(),
    dav_vcard_restore: notConnected(),
    graph_restore: notConnected(),
    contacts_book_restore: contactsBookRestore,
    google_groups_restore: googleGroupsRestore,
    rules_restore: notConnected(),
  };
}
