// ACTION-UNDO-02: restore recipes and undo runners for the mail, DAV, Graph and rules adapters.
// Each adapter family gets an in-memory fake that records calls; every undo runs through withJournal plus
// undoJournalEntry so the claim/unclaim behaviour is exercised with the real journal, not a mock of it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { undoJournalEntry, withJournal, type JournalRestore } from "./changeJournal";
import type { CalendarSession, CalendarUndo } from "./calendarSession";
import {
  RestoreConflictError,
  buildRestoreRunners,
  type DavRestoreLike,
  type GraphRestoreLike,
  type ImapRestoreLike,
  type RulesRestoreLike,
} from "./restoreRecipes";

resetDb();

function person(displayName: string): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

// Made after resetDb(): the reset wipes people, so these must outlive it.
const SAGE = person("sage");
const ALFRED = person("alfred");

/** One applied journal entry carrying this restore recipe, so undoJournalEntry has something real to claim. */
function journalEntry(personId: string, tool: string, restore: JournalRestore, snapshot: unknown = { before: true }): Promise<{ entryId: string }> {
  return withJournal(
    { personId, actionId: `act-${tool}`, tool, taint: { untrusted: false, private: true } },
    async () => ({ snapshot, what: `${tool} write` }),
    async () => ({ result: null, restore }),
  );
}

/** An IMAP fake holding each message's current folder. It offers expunge, which no runner may ever call. */
function fakeImap(initial: Record<string, string>) {
  const boxes = new Map<string, string>(Object.entries(initial));
  const calls: { uid: string; from: string; to: string }[] = [];
  const flagCalls: { folder: string; uid: string; add: string[]; remove: string[] }[] = [];
  let expungeCalls = 0;
  const imap = {
    boxes,
    calls,
    flagCalls,
    moveMessage: async (uid: string, from: string, to: string): Promise<void> => {
      calls.push({ uid, from, to });
      if (boxes.get(uid) !== from) throw new Error(`message ${uid} is not in ${from}`);
      boxes.set(uid, to);
    },
    setFlags: async (folder: string, uid: string, add: string[], remove: string[]): Promise<void> => {
      flagCalls.push({ folder, uid, add, remove });
    },
    expunge: async (_uid: string): Promise<void> => {
      expungeCalls += 1;
    },
    expungeCalls: (): number => expungeCalls,
  };
  // The fake must honor the seam; buildRestoreRunners below checks that structurally while keeping the recording fields visible.
  return imap;
}

/** A DAV fake recording puts and deletes; failWith makes the next put or delete report a given conflict shape. */
function fakeDav() {
  const puts: { url: string; data: string; headers?: Record<string, string> }[] = [];
  const deletes: { collection: string; uid: string }[] = [];
  let failNext: unknown = null;
  const maybeFail = () => {
    if (failNext) {
      const err = failNext;
      failNext = null;
      throw err;
    }
  };
  const dav: DavRestoreLike = {
    put: async (url, data, headers) => {
      maybeFail();
      puts.push({ url, data, headers });
    },
    delete: async (collection, uid) => {
      maybeFail();
      deletes.push({ collection, uid });
    },
  };
  return { dav, puts, deletes, failWith: (err: unknown) => { failNext = err; } };
}

function fakeGraph() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const graph: GraphRestoreLike = {
    request: async (method, path, body) => {
      calls.push({ method, path, body });
    },
  };
  return { graph, calls };
}

function fakeRules() {
  const calls: { account: string; rules: unknown }[] = [];
  const rules: RulesRestoreLike = {
    setRules: async (account, r) => {
      calls.push({ account, rules: r });
    },
  };
  return { rules, calls };
}

/** A calendar session whose only live method is applyUndo, which records what it was handed. */
function fakeCalendar() {
  const applied: CalendarUndo[] = [];
  const session = {
    calendars: async () => [],
    list: async () => [],
    add: async () => {
      throw new Error("unused");
    },
    change: async () => {
      throw new Error("unused");
    },
    remove: async () => {
      throw new Error("unused");
    },
    applyUndo: async (undo: CalendarUndo) => {
      applied.push(undo);
    },
    close: async () => {},
  } satisfies CalendarSession;
  return { session, applied };
}

beforeEach(() => {
  // reset-db.ts predates change_journal and cannot list it, so this file clears its own rows.
  db.delete(changeJournal).run();
});

afterEach(() => {
  db.delete(changeJournal).run();
});

/** Reads back used_at to prove a failed undo gave the entry back unclaimed. */
function entryUsedAt(entryId: string): string | null {
  return db.select().from(changeJournal).where(eq(changeJournal.id, entryId)).get()?.usedAt ?? null;
}

describe("imap_move_back", () => {
  test("moves each message back by uid", async () => {
    // After the write, uid 41 sits in Archive; the recipe says it came from INBOX.
    const imap = fakeImap({ "41": "Archive" });
    const runners = buildRestoreRunners({ imap });
    const { entryId } = await journalEntry(SAGE.id, "mail", {
      kind: "imap_move_back",
      account: "imap-sage",
      moves: [{ uid: "41", from: "INBOX", to: "Archive" }],
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId, runners })).toEqual({ ok: true });
    expect(imap.calls).toEqual([{ uid: "41", from: "Archive", to: "INBOX" }]);
    expect(imap.boxes.get("41")).toBe("INBOX");
  });

  test("a delete is restored by moving out of Trash, and nothing ever expunges", async () => {
    const imap = fakeImap({ "52": "Trash" });
    const runners = buildRestoreRunners({ imap });
    const { entryId } = await journalEntry(ALFRED.id, "mail", {
      kind: "imap_move_back",
      account: "imap-alfred",
      moves: [{ uid: "52", from: "INBOX", to: "Trash" }],
    });
    expect(await undoJournalEntry({ personId: ALFRED.id, entryId, runners })).toEqual({ ok: true });
    expect(imap.calls).toEqual([{ uid: "52", from: "Trash", to: "INBOX" }]);
    expect(imap.boxes.get("52")).toBe("INBOX");
    // The fake offers expunge, but the runner never permanently deletes.
    expect(imap.expungeCalls()).toBe(0);
  });
});

describe("imap_flags_back", () => {
  test("re-adds the removed flags and removes the added ones", async () => {
    const imap = fakeImap({ "7": "INBOX" });
    const runners = buildRestoreRunners({ imap });
    const { entryId } = await journalEntry(SAGE.id, "mail", {
      kind: "imap_flags_back",
      account: "imap-sage",
      folder: "INBOX",
      items: [{ uid: "7", add: ["\\Seen"], remove: ["\\Flagged"] }],
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId, runners })).toEqual({ ok: true });
    expect(imap.flagCalls).toEqual([{ folder: "INBOX", uid: "7", add: ["\\Seen"], remove: ["\\Flagged"] }]);
  });
});

describe("dav_event_restore", () => {
  test("update sends If-Match with the stored etag", async () => {
    const { dav, puts } = fakeDav();
    const runners = buildRestoreRunners({ dav });
    const { entryId } = await journalEntry(SAGE.id, "calendar", {
      kind: "dav_event_restore",
      calendar: "cal-work",
      uid: "evt-1",
      ics: "BEGIN:VCALENDAR..1..END:VCALENDAR",
      etag: "\"e1\"",
      mode: "update",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId, runners })).toEqual({ ok: true });
    expect(puts).toEqual([{ url: "cal-work/evt-1", data: "BEGIN:VCALENDAR..1..END:VCALENDAR", headers: { "If-Match": "\"e1\"" } }]);
  });

  test("recreate sends If-None-Match \"*\", delete_created deletes", async () => {
    const { dav, puts, deletes } = fakeDav();
    const runners = buildRestoreRunners({ dav });
    const recreate = await journalEntry(SAGE.id, "calendar", {
      kind: "dav_event_restore", calendar: "cal-work", uid: "evt-2", ics: "BEGIN:VCALENDAR..2..END:VCALENDAR", mode: "recreate",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: recreate.entryId, runners })).toEqual({ ok: true });
    expect(puts).toEqual([{ url: "cal-work/evt-2", data: "BEGIN:VCALENDAR..2..END:VCALENDAR", headers: { "If-None-Match": "*" } }]);
    const created = await journalEntry(SAGE.id, "calendar", {
      kind: "dav_event_restore", calendar: "cal-work", uid: "evt-3", ics: "", mode: "delete_created",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: created.entryId, runners })).toEqual({ ok: true });
    expect(deletes).toEqual([{ collection: "cal-work", uid: "evt-3" }]);
  });

  test("a 412 or a conflict error surfaces as RestoreConflictError and leaves the entry claimable", async () => {
    const { dav, failWith } = fakeDav();
    const runners = buildRestoreRunners({ dav });
    const { entryId } = await journalEntry(ALFRED.id, "calendar", {
      kind: "dav_event_restore", calendar: "cal-work", uid: "evt-1", ics: "x", etag: "\"stale\"", mode: "update",
    });
    failWith(Object.assign(new Error("precondition failed"), { status: 412 }));
    let saw412: unknown = null;
    try {
      await undoJournalEntry({ personId: ALFRED.id, entryId, runners });
    } catch (err) {
      saw412 = err;
    }
    expect(saw412).toBeInstanceOf(RestoreConflictError);
    expect(entryUsedAt(entryId)).toBeNull();
    // The retry after re-reading sees the adapter-shaped conflict (kind "conflict") and reports it the same way.
    failWith(Object.assign(new Error("conflict"), { kind: "conflict" }));
    let sawKind: unknown = null;
    try {
      await undoJournalEntry({ personId: ALFRED.id, entryId, runners });
    } catch (err) {
      sawKind = err;
    }
    expect(sawKind).toBeInstanceOf(RestoreConflictError);
    expect((sawKind as Error).message).toInclude("dav_event_restore");
    expect(entryUsedAt(entryId)).toBeNull();
  });
});

describe("dav_vcard_restore", () => {
  test("update sends If-Match, recreate sends If-None-Match \"*\", delete_created deletes", async () => {
    const { dav, puts, deletes } = fakeDav();
    const runners = buildRestoreRunners({ dav });
    const upd = await journalEntry(SAGE.id, "contacts", {
      kind: "dav_vcard_restore", addressBook: "contacts", uid: "vc-1", vcard: "BEGIN:VCARD..1..END:VCARD", etag: "\"v1\"", mode: "update",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: upd.entryId, runners })).toEqual({ ok: true });
    expect(puts[0]).toEqual({ url: "contacts/vc-1", data: "BEGIN:VCARD..1..END:VCARD", headers: { "If-Match": "\"v1\"" } });
    const rec = await journalEntry(SAGE.id, "contacts", {
      kind: "dav_vcard_restore", addressBook: "contacts", uid: "vc-2", vcard: "BEGIN:VCARD..2..END:VCARD", mode: "recreate",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: rec.entryId, runners })).toEqual({ ok: true });
    expect(puts[1]?.headers).toEqual({ "If-None-Match": "*" });
    const del = await journalEntry(SAGE.id, "contacts", {
      kind: "dav_vcard_restore", addressBook: "contacts", uid: "vc-3", vcard: "", mode: "delete_created",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: del.entryId, runners })).toEqual({ ok: true });
    expect(deletes).toEqual([{ collection: "contacts", uid: "vc-3" }]);
  });

  test("a conflict is reported and the entry stays claimable", async () => {
    const { dav, failWith } = fakeDav();
    const runners = buildRestoreRunners({ dav });
    const { entryId } = await journalEntry(ALFRED.id, "contacts", {
      kind: "dav_vcard_restore", addressBook: "contacts", uid: "vc-1", vcard: "x", etag: "\"stale\"", mode: "update",
    });
    failWith(new Error("conflict"));
    let caught: unknown = null;
    try {
      await undoJournalEntry({ personId: ALFRED.id, entryId, runners });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RestoreConflictError);
    expect(entryUsedAt(entryId)).toBeNull();
  });
});

describe("graph_restore", () => {
  test("a message move goes back through the move endpoint", async () => {
    const { graph, calls } = fakeGraph();
    const runners = buildRestoreRunners({ graph });
    const { entryId } = await journalEntry(SAGE.id, "mail", {
      kind: "graph_restore", resource: "message", id: "m-1", method: "MOVE", path: "/me/messages/m-1", destinationId: "folder-inbox",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId, runners })).toEqual({ ok: true });
    expect(calls).toEqual([{ method: "POST", path: "/me/messages/m-1/move", body: { destinationId: "folder-inbox" } }]);
  });

  test("an event PATCH replays the stored body", async () => {
    const { graph, calls } = fakeGraph();
    const runners = buildRestoreRunners({ graph });
    const { entryId } = await journalEntry(SAGE.id, "calendar", {
      kind: "graph_restore", resource: "event", id: "e-1", method: "PATCH", path: "/me/events/e-1", body: { subject: "standup" },
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId, runners })).toEqual({ ok: true });
    expect(calls).toEqual([{ method: "PATCH", path: "/me/events/e-1", body: { subject: "standup" } }]);
  });

  test("a contact recreate POSTs the stored card", async () => {
    const { graph, calls } = fakeGraph();
    const runners = buildRestoreRunners({ graph });
    const { entryId } = await journalEntry(ALFRED.id, "contacts", {
      kind: "graph_restore", resource: "contact", id: "c-9", method: "POST", path: "/me/contacts", body: { givenName: "Nova" },
    });
    expect(await undoJournalEntry({ personId: ALFRED.id, entryId, runners })).toEqual({ ok: true });
    expect(calls).toEqual([{ method: "POST", path: "/me/contacts", body: { givenName: "Nova" } }]);
  });
});

describe("rules_restore", () => {
  test("replays the full prior rule set for the account", async () => {
    const { rules, calls } = fakeRules();
    const runners = buildRestoreRunners({ rules });
    const prior = [{ id: "r-1", when: "from:sage", then: "file:work" }];
    const { entryId } = await journalEntry(SAGE.id, "rules", {
      kind: "rules_restore", account: "imap-sage", rules: prior,
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId, runners })).toEqual({ ok: true });
    expect(calls).toEqual([{ account: "imap-sage", rules: prior }]);
  });
});

describe("google account reuse", () => {
  test("the same imap and dav recipes run against a Google account with no extra code path", async () => {
    // Google reuses IMAP and CalDAV/CardDAV with an OAuth token source, so the runner table is unchanged.
    const imap = fakeImap({ "11": "Trash" });
    const { dav, puts } = fakeDav();
    const runners = buildRestoreRunners({ imap, dav });
    const mail = await journalEntry(SAGE.id, "mail", {
      kind: "imap_move_back", account: "gmail-sage", moves: [{ uid: "11", from: "INBOX", to: "Trash" }],
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: mail.entryId, runners })).toEqual({ ok: true });
    const cal = await journalEntry(SAGE.id, "calendar", {
      kind: "dav_event_restore", calendar: "gmail-cal", uid: "g-evt-1", ics: "BEGIN:VCALENDAR..g..END:VCALENDAR", etag: "\"g1\"", mode: "update",
    });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: cal.entryId, runners })).toEqual({ ok: true });
    expect(imap.calls).toEqual([{ uid: "11", from: "Trash", to: "INBOX" }]);
    expect(puts).toEqual([{ url: "gmail-cal/g-evt-1", data: "BEGIN:VCALENDAR..g..END:VCALENDAR", headers: { "If-Match": "\"g1\"" } }]);
  });
});

describe("calendar_undo through the shared journal", () => {
  test("the existing calendar_undo kind restores via session.applyUndo", async () => {
    const { session, applied } = fakeCalendar();
    const runners = buildRestoreRunners({ calendar: session });
    const undo: CalendarUndo = { kind: "restore_previous", calendar: "cal-work", uid: "evt-9", ics: "BEGIN:VCALENDAR..9..END:VCALENDAR", etag: "\"e9\"" };
    // Same shape calWrite.ts stores: withJournal finishing the entry with { kind: "calendar_undo", undo }.
    const { entryId } = await journalEntry(SAGE.id, "calendar", { kind: "calendar_undo", undo });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId, runners })).toEqual({ ok: true });
    expect(applied).toEqual([undo]);
  });
});

describe("a missing adapter", () => {
  test("fails with a clear message and leaves the entry claimable", async () => {
    const empty = buildRestoreRunners({});
    const { entryId } = await journalEntry(ALFRED.id, "mail", {
      kind: "graph_restore", resource: "message", id: "m-2", method: "DELETE", path: "/me/messages/m-2",
    });
    let caught: unknown = null;
    try {
      await undoJournalEntry({ personId: ALFRED.id, entryId, runners: empty });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toInclude("cannot undo graph_restore");
    expect((caught as Error).message).toInclude("no Graph restore adapter");
    expect(entryUsedAt(entryId)).toBeNull();
    // Wiring the adapter later makes the very same entry undoable again.
    const { graph } = fakeGraph();
    expect(await undoJournalEntry({ personId: ALFRED.id, entryId, runners: buildRestoreRunners({ graph }) })).toEqual({ ok: true });
  });
});
