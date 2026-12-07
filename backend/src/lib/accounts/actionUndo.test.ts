// ACTION-UNDO-01: the shared change journal every approved write-class action runs inside.
// The order is fixed (snapshot, store the encrypted entry, apply, finish with the restore recipe), a snapshot or store
// failure means nothing was written, and an undo replays the stored recipe exactly once per entry.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { decryptSecret } from "@/lib/secrets";
import { resetDb } from "../../../tests/reset-db";
import { performCalendarWrite } from "./calWrite";
import type { CalendarEventInput, CalendarEventRef, CalendarSession, CalendarUndo } from "./calendarSession";
import {
  JournalError,
  purgeExpiredJournal,
  readJournalEntry,
  undoJournalEntry,
  withJournal,
  type JournalRestore,
} from "./changeJournal";

resetDb();

function person(displayName: string): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

// Made after resetDb(), the same order every accounts test uses: the reset wipes people, so these must outlive it.
const SAGE = person("sage");
const ALFRED = person("alfred");

// The adapter the tests write through: a plain in-memory map of note id -> text, plus what it currently holds.
function fakeAdapter(seed: Record<string, string>) {
  const rows = new Map<string, string>(Object.entries(seed));
  return {
    rows,
    read: async (id: string): Promise<string | null> => rows.get(id) ?? null,
    write: async (id: string, text: string): Promise<void> => { rows.set(id, text); },
    clear: async (id: string): Promise<void> => { rows.delete(id); },
  };
}

type Adapter = ReturnType<typeof fakeAdapter>;

/** One journaled write of one note: the snapshot is the text being replaced, the restore names the note to put back. */
function writeNote(personId: string, adapter: Adapter, id: string, text: string, over: { actionId: string; batchId?: string } = { actionId: "act-1" }) {
  return withJournal(
    { personId, actionId: over.actionId, tool: "note", ...(over.batchId !== undefined ? { batchId: over.batchId } : {}), taint: { untrusted: false, private: true } },
    async () => ({ snapshot: await adapter.read(id), what: `rewrite note ${id}` }),
    async () => {
      await adapter.write(id, text);
      return { result: { id, text }, restore: { kind: "note_restore", id } satisfies JournalRestore };
    },
  );
}

/** The runner registered for note_restore: put the snapshot back, deleting the note when there was none. */
const runners = {
  note_restore: async (restore: JournalRestore, snapshot: unknown): Promise<void> => {
    const id = restore["id"];
    if (typeof id !== "string") throw new Error("note_restore needs the note id");
    if (snapshot === null) await adapter.clear(id);
    else await adapter.write(id, String(snapshot));
  },
};

let adapter = fakeAdapter({});

beforeEach(() => {
  // reset-db.ts predates change_journal and cannot list it, so this file clears its own rows; people is cleared there.
  db.delete(changeJournal).run();
  adapter = fakeAdapter({ n1: "first", n2: "old" });
});

afterAll(() => { db.delete(changeJournal).run(); });

describe("the shared change journal", () => {
  test("(a) a batch of two writes undoes back to the snapshot", async () => {
    const batchId = "batch-1";
    const one = await writeNote(SAGE.id, adapter, "n1", "second", { actionId: "act-1", batchId });
    const two = await writeNote(SAGE.id, adapter, "n2", "third", { actionId: "act-2", batchId });
    expect(one.entryId).toMatch(/^jrn-[a-z0-9]{6,}$/);
    expect(adapter.rows.get("n1")).toBe("second");
    expect(adapter.rows.get("n2")).toBe("third");
    for (const entryId of [one.entryId, two.entryId]) {
      const row = db.select().from(changeJournal).where(eq(changeJournal.id, entryId)).get();
      expect(row?.status).toBe("applied");
      expect(row?.batchId).toBe(batchId);
      expect(row?.usedAt).toBeNull();
    }
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: one.entryId, runners })).toEqual({ ok: true });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: two.entryId, runners })).toEqual({ ok: true });
    // Both notes hold exactly what their snapshots recorded.
    expect(adapter.rows.get("n1")).toBe("first");
    expect(adapter.rows.get("n2")).toBe("old");
    const used = db.select().from(changeJournal).where(eq(changeJournal.id, one.entryId)).get();
    expect(used?.usedAt).not.toBeNull();
  });

  test("(b) a snapshot that throws blocks the write entirely", async () => {
    let applied = 0;
    let err: unknown;
    try {
      await withJournal(
        { personId: SAGE.id, actionId: "act-x", tool: "note", taint: { untrusted: false, private: false } },
        async () => { throw new Error("adapter unreachable"); },
        async () => { applied += 1; return { result: "written", restore: { kind: "note_restore", id: "n1" } }; },
      );
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(JournalError);
    expect((err as JournalError).kind).toBe("snapshot_failed");
    expect(applied).toBe(0);
    expect(adapter.rows.get("n1")).toBe("first");
    expect(db.select().from(changeJournal).all()).toHaveLength(0);
  });

  test("(c) the stored entry is encrypted and the body carries the taint bits and the restore recipe", async () => {
    const made = await writeNote(SAGE.id, adapter, "n1", "second", { actionId: "act-c" });
    const row = db.select().from(changeJournal).where(eq(changeJournal.id, made.entryId)).get();
    expect(row).toBeDefined();
    expect(row!.entryEncrypted).not.toInclude("rewrite note n1");
    expect(decryptSecret(row!.entryEncrypted)).toInclude("rewrite note n1");
    const body = readJournalEntry(SAGE.id, made.entryId);
    expect(body).not.toBeNull();
    expect(body!.taint).toEqual({ untrusted: false, private: true });
    expect(body!.restore).toEqual({ kind: "note_restore", id: "n1" });
    expect(body!.actionId).toBe("act-c");
    expect(body!.tool).toBe("note");
    expect(body!.what).toBe("rewrite note n1");
    expect(body!.snapshot).toBe("first");
  });

  test("(d) another person reads nothing and gets 404 on undo", async () => {
    const made = await writeNote(SAGE.id, adapter, "n1", "second", { actionId: "act-d" });
    expect(readJournalEntry(ALFRED.id, made.entryId)).toBeNull();
    const denied = await undoJournalEntry({ personId: ALFRED.id, entryId: made.entryId, runners });
    expect(denied).toMatchObject({ ok: false, status: 404 });
    // The refused attempt left sage's entry untouched and still undoable.
    expect(adapter.rows.get("n1")).toBe("second");
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: made.entryId, runners })).toEqual({ ok: true });
  });

  test("(e) a second undo of the same entry is 409", async () => {
    const made = await writeNote(SAGE.id, adapter, "n1", "second", { actionId: "act-e" });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: made.entryId, runners })).toEqual({ ok: true });
    expect(await undoJournalEntry({ personId: SAGE.id, entryId: made.entryId, runners })).toMatchObject({ ok: false, status: 409 });
    expect(adapter.rows.get("n1")).toBe("first");
  });

  test("(f) an apply that throws leaves no entry behind", async () => {
    let err: unknown;
    try {
      await withJournal(
        { personId: SAGE.id, actionId: "act-f", tool: "note", taint: { untrusted: true, private: false } },
        async () => ({ snapshot: await adapter.read("n1"), what: "rewrite note n1" }),
        async () => { throw new Error("adapter refused the write"); },
      );
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(JournalError);
    expect((err as Error).message).toInclude("adapter refused the write");
    expect(db.select().from(changeJournal).all()).toHaveLength(0);
  });

  test("(g) purgeExpiredJournal deletes only entries past their expiry", async () => {
    const now = new Date();
    const live = await writeNote(SAGE.id, adapter, "n1", "second", { actionId: "act-live" });
    db.insert(changeJournal).values({
      id: "jrn-expired01", personId: SAGE.id, batchId: null, actionId: "act-old", tool: "note",
      createdAt: new Date(now.getTime() - 40 * 86_400_000).toISOString(),
      expiresAt: new Date(now.getTime() - 10 * 86_400_000).toISOString(),
      usedAt: null, status: "applied", entryEncrypted: "unused",
    }).run();
    expect(purgeExpiredJournal(now)).toBe(1);
    expect(db.select().from(changeJournal).where(eq(changeJournal.id, "jrn-expired01")).get()).toBeUndefined();
    expect(db.select().from(changeJournal).where(eq(changeJournal.id, live.entryId)).get()).toBeDefined();
  });

  // The calendar side of the same journal: calWrite.ts runs its session call inside withJournal.
  function fakeSession(onAdd?: () => Promise<never>): CalendarSession {
    const ref: CalendarEventRef = { calendar: "https://cal.example.com/personal/", uid: "evt-journal-1" };
    const undo: CalendarUndo = { kind: "delete_created", calendar: ref.calendar, uid: ref.uid };
    return {
      calendars: async () => [],
      list: async () => [],
      add: async () => (onAdd ? await onAdd() : { ref, undo }),
      change: async (r) => ({ ref: r, undo }),
      remove: async (r) => ({ ref: r, undo }),
      applyUndo: async () => {},
      close: async () => {},
    };
  }

  const EVENT: CalendarEventInput = { calendar: "https://cal.example.com/personal/", title: "Dentist", start: "2026-03-02T09:00:00Z", end: "2026-03-02T10:00:00Z", allDay: false };

  function calendarWrite(session: CalendarSession) {
    return performCalendarWrite({
      session,
      personId: SAGE.id,
      band: "adult",
      stepId: "step-journal-1",
      op: { kind: "add", input: EVENT },
      shared: false,
      hasGuests: false,
      actor: { id: SAGE.id, role: "adult", band: "adult" },
      context: [{ source: "account" }],
      mode: "do",
      // The account context taints the run, so the write arrives already approved by the person.
      approved: true,
    });
  }

  test("(h) a calendar write lands one applied journal entry with its restore recipe", async () => {
    const done = await calendarWrite(fakeSession());
    expect(done.status).toBe("done");
    const rows = db.select().from(changeJournal).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tool).toBe("calendar");
    expect(rows[0]!.actionId).toBe("step-journal-1");
    expect(rows[0]!.status).toBe("applied");
    const body = readJournalEntry(SAGE.id, rows[0]!.id);
    expect(body!.restore).toMatchObject({ kind: "calendar_undo" });
    expect(body!.taint).toEqual({ untrusted: true, private: true });
    // The event text never reaches the bare row.
    expect(String(rows[0]!.entryEncrypted)).not.toInclude("Dentist");
  });

  test("(i) a calendar write that fails leaves no journal entry", async () => {
    let failed = false;
    try {
      await calendarWrite(fakeSession(async () => { throw new Error("caldav unreachable"); }));
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(db.select().from(changeJournal).all()).toHaveLength(0);
  });
});
