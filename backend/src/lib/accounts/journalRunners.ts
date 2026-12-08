// ACTION-UNDO-03 part C: the undo-runner table for one person, shaped the way undoJournalEntry expects.
// calendar_undo lazily opens this person's own calendar write session (the same account choice and secret
// calendarTool uses for a write). CONTACTS-UNDO-WIRE-01 adds the two contacts runners: contacts_book_restore opens the
// default contacts_write account's CardDAV write client, google_groups_restore its Google groups client; tests inject
// fakes through deps. MAIL-ANALYZE-04 part B wires the four mail restore kinds the same way: the caller injects the
// IMAP, Graph or rules adapter through deps. Every other recipe kind throws the not-connected sentence until its
// write actions land; the route maps any throw to 409.
import type { PersonRow } from "@/types";
import type { JournalRestore } from "./changeJournal";
import type { CalendarCreds, CalendarSession } from "./calendarSession";
import { openCalendarSessionFor } from "./sessions";
import { buildRestoreRunners, type GraphRestoreLike, type ImapRestoreLike, type RulesRestoreLike } from "./restoreRecipes";
import { defaultAccountFor, listAccounts, secretFor, type LinkedAccountWire } from "./store";
import { openOrganizeSessionFor, type OrganizeSessionDeps } from "./organizeSessions";
import { openLocalRuleStore } from "./mailRulesStore";
import { contactsBookRestoreRunner, type DavContactsWriteLike } from "./contactsSnapshot";
import { googleGroupsRestoreRunner, type GoogleGroupsLike } from "./contactsWriteCloud";
import { carddavPresetFor, openCarddavWriteClient } from "./contactsDav";
import { googlePeopleGroups } from "./googlePeopleGroups";
import { googleTokenSource } from "./google";
import { householdRunnersFor } from "@/lib/household/undo";

/** What a caller may replace: the calendar session open, the two contacts write clients and the three mail restore
 * adapters, so tests inject fakes. The mail openers are handed the linked account id the recipe recorded; an
 * injected fake may ignore it. With no opener the runner opens a real organize session through deps.organize. */
export interface JournalRunnerDeps {
  openSession?: (creds: CalendarCreds, account: LinkedAccountWire) => Promise<CalendarSession>;
  openContactsWrite?: (account: LinkedAccountWire, secret: string | null) => Promise<DavContactsWriteLike>;
  openGoogleGroups?: (account: LinkedAccountWire) => Promise<GoogleGroupsLike>;
  openImapRestore?: (account: string) => Promise<ImapRestoreLike>;
  openGraphRestore?: (account: string) => Promise<GraphRestoreLike>;
  openRulesRestore?: (account: string) => Promise<RulesRestoreLike>;
  /** Deps for the real organize-session open when no mail restore adapter is injected. */
  organize?: OrganizeSessionDeps;
}

type UndoRunner = (restore: JournalRestore, snapshot: unknown) => Promise<void>;

/** The sentence every not-yet-wired recipe kind throws; the write code replaces these runners when its actions land. */
const NOT_CONNECTED_MESSAGE = "this kind of undo is not connected yet";

/** What the mail undo runners say when the account the recipe recorded is no longer linked: the next step, named. */
const NO_ACCOUNT_MESSAGE = "that mail account is no longer linked; reconnect it in Settings to undo this";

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

/** The linked account id a mail restore recipe recorded; recipes that name none give the empty string. */
function recipeAccountId(restore: JournalRestore): string {
  return typeof restore["account"] === "string" ? restore["account"] : "";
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
  // Opens the adapter for the account the recipe recorded, builds only its runners and drives one kind; used for
  // the mail restore kinds whose write actions are wired. Both imap kinds share openImapRestore.
  const restoreKind = <A>(open: (account: string) => Promise<A>, build: (adapter: A) => Record<string, UndoRunner>, kind: string): UndoRunner =>
    async (restore, snapshot) => {
      const adapter = await open(recipeAccountId(restore));
      const runner = build(adapter)[kind];
      if (!runner) throw new Error(`no undo runner for ${kind}`);
      await runner(restore, snapshot);
    };
  // No adapter injected: the linked account the recipe recorded, or the sentence naming the next step. A recipe
  // that names no account at all keeps the old not-connected sentence.
  const linkedMailAccount = (restore: JournalRestore): LinkedAccountWire => {
    const accountId = recipeAccountId(restore);
    if (accountId === "") throw new Error(NOT_CONNECTED_MESSAGE);
    const account = listAccounts(actor.id).find((a) => a.id === accountId && a.status !== "revoked");
    if (account === undefined) throw new Error(NO_ACCOUNT_MESSAGE);
    return account;
  };
  // Opens this person's real organize session for the recorded account, drives one kind, always closes the session.
  const liveMailRestore = (kind: "imap_move_back" | "imap_flags_back" | "graph_restore"): UndoRunner =>
    async (restore, snapshot) => {
      const account = linkedMailAccount(restore);
      const session = await openOrganizeSessionFor(actor, account, "mail_send", { deps: deps.organize });
      try {
        // The recipe kind picks the adapter family: graph_restore drives the session's request seam, the imap
        // kinds drive its moveMessage/setFlags seam; the session behind either seam is the same organize session.
        const runners = kind === "graph_restore"
          ? buildRestoreRunners({ graph: session as GraphRestoreLike })
          : buildRestoreRunners({ imap: session as ImapRestoreLike });
        const runner = runners[kind];
        if (!runner) throw new Error(`no undo runner for ${kind}`);
        await runner(restore, snapshot);
      } finally {
        await session.close();
      }
    };
  // Rules need no session: the stored set for this person and account is the adapter.
  const liveRulesRestore: UndoRunner = async (restore, snapshot) => {
    const account = linkedMailAccount(restore);
    const runner = buildRestoreRunners({ rules: openLocalRuleStore(actor.id, account.id) })["rules_restore"];
    if (!runner) throw new Error("no undo runner for rules_restore");
    await runner(restore, snapshot);
  };
  const imapRunner = (kind: "imap_move_back" | "imap_flags_back"): UndoRunner =>
    deps.openImapRestore === undefined ? liveMailRestore(kind) : restoreKind(deps.openImapRestore, (a) => buildRestoreRunners({ imap: a }), kind);
  const graphRunner = deps.openGraphRestore === undefined
    ? liveMailRestore("graph_restore")
    : restoreKind(deps.openGraphRestore, (a) => buildRestoreRunners({ graph: a }), "graph_restore");
  const rulesRunner = deps.openRulesRestore === undefined
    ? liveRulesRestore
    : restoreKind(deps.openRulesRestore, (a) => buildRestoreRunners({ rules: a }), "rules_restore");
  return {
    calendar_undo: calendarUndo,
    imap_move_back: imapRunner("imap_move_back"),
    imap_flags_back: imapRunner("imap_flags_back"),
    dav_event_restore: notConnected(),
    dav_vcard_restore: notConnected(),
    graph_restore: graphRunner,
    contacts_book_restore: contactsBookRestore,
    google_groups_restore: googleGroupsRestore,
    rules_restore: rulesRunner,
    // HOUSEHOLD-TOOLS-00: household service writes (an Overseerr request withdraws).
    ...householdRunnersFor(actor),
  };
}
