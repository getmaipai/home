// ACTION-UNDO-03 part C: the undo-runner table for one person, shaped the way undoJournalEntry expects.
// Only calendar_undo is live-wired: it lazily opens this person's own calendar write session (the same account
// choice and secret calendarTool uses for a write), applies the stored recipe, and closes the session. Every
// other recipe kind throws the not-connected sentence until its write actions land; the route maps any throw to 409.
import type { PersonRow } from "@/types";
import type { JournalRestore } from "./changeJournal";
import type { CalendarCreds, CalendarSession } from "./calendarSession";
import { openCalendarSessionFor } from "./sessions";
import { buildRestoreRunners } from "./restoreRecipes";
import { defaultAccountFor, secretFor, type LinkedAccountWire } from "./store";

/** What a caller may replace: the calendar session open, so tests inject a fake session. */
export interface JournalRunnerDeps {
  openSession?: (creds: CalendarCreds, account: LinkedAccountWire) => Promise<CalendarSession>;
}

type UndoRunner = (restore: JournalRestore, snapshot: unknown) => Promise<void>;

/** The sentence every not-yet-wired recipe kind throws; the write code replaces these runners when its actions land. */
const NOT_CONNECTED_MESSAGE = "this kind of undo is not connected yet";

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
    rules_restore: notConnected(),
  };
}
