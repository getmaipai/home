// ACTION-UNDO-03 part A: the undo UI's journal listing, whole-batch undo, the household retention setting
// behind expiry, and the daily purge that deletes only journal rows.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, people, settingsValues, toolUndo } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue, __resetSettingsCacheForTests } from "@/lib/settings";
import { INTEGRATIONS_UNDO_RETENTION_DAYS_KEY } from "@/settings/integrationsUndoKeys";
import { resetDb } from "../../../tests/reset-db";
import {
  CANNOT_UNDO_LABEL,
  canBeUndone,
  journalRetentionDays,
  latestUndoableEntry,
  listJournal,
  purgeExpiredJournal,
  undoJournalBatch,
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

// Made after resetDb(): the reset wipes people, so these must outlive it.
const SAGE = person("sage");
const ALFRED = person("alfred");

// The fake world the writes touch: notes in a map, plus a fake calendar store the purge must never enter.
const notes = new Map<string, string>();
const calendarFake = new Map<string, string>();
// Kinds the fake runner refuses to reverse, so a batch can be made to stop at a failure.
const failingKinds = new Set<string>();
const undoOrder: string[] = [];

interface WriteOpts { actionId: string; batchId?: string; now?: Date; retentionDays?: number; kind?: string }

/** One journaled note write: the snapshot is the text being replaced, the restore names the note to put back. */
function writeNote(personId: string, id: string, text: string, i: WriteOpts) {
  const kind = i.kind ?? "note_restore";
  return withJournal(
    {
      personId,
      actionId: i.actionId,
      tool: "note",
      ...(i.batchId !== undefined ? { batchId: i.batchId } : {}),
      ...(i.retentionDays !== undefined ? { retentionDays: i.retentionDays } : {}),
      ...(i.now !== undefined ? { now: i.now } : {}),
      taint: { untrusted: false, private: true },
    },
    async () => ({ snapshot: notes.get(id) ?? null, what: `rewrite note ${id}` }),
    async () => {
      notes.set(id, text);
      return { result: { id }, restore: { kind, id } satisfies JournalRestore };
    },
  );
}

const runners = {
  note_restore: async (restore: JournalRestore, snapshot: unknown): Promise<void> => {
    const id = restore["id"];
    if (typeof id !== "string") throw new Error("note_restore needs the note id");
    undoOrder.push(id);
    if (snapshot === null) notes.delete(id);
    else notes.set(id, String(snapshot));
  },
  flaky_restore: async (): Promise<void> => {
    if (failingKinds.has("flaky_restore")) throw new Error("the flaky restore failed");
  },
};

const DAY = 86_400_000;

beforeEach(() => {
  // reset-db.ts cannot list every table, so this file clears its own rows between tests.
  db.delete(changeJournal).run();
  db.delete(settingsValues).run();
  __resetSettingsCacheForTests();
  db.delete(toolUndo).run();
  notes.clear();
  calendarFake.clear();
  failingKinds.clear();
  undoOrder.length = 0;
  notes.set("n1", "first");
  notes.set("n2", "old");
});

describe("listJournal", () => {
  test("returns only this person's rows, newest first, with no secret text beyond what", async () => {
    const t1 = new Date(Date.now() - 2 * DAY);
    const t2 = new Date(Date.now() - 1 * DAY);
    const t3 = new Date();
    await writeNote(SAGE.id, "n1", "sage newer", { actionId: "a1", now: t1 });
    await writeNote(SAGE.id, "n2", "sage newest", { actionId: "a2", now: t2 });
    await writeNote(ALFRED.id, "n1", "alfred row", { actionId: "a3", now: t3 });
    const rows = listJournal(SAGE.id);
    expect(rows.map((r) => r.at)).toEqual([t2.toISOString(), t1.toISOString()]);
    expect(rows.every((r) => r.what.startsWith("rewrite note "))).toBe(true);
    expect(rows.every((r) => r.undoable)).toBe(true);
    expect(rows.every((r) => !r.cannotBeUndone)).toBe(true);
    // The snapshot texts stay inside the encrypted body: the listing carries only the one-line what.
    expect(JSON.stringify(rows)).not.toContain("first");
    expect(JSON.stringify(rows)).not.toContain("sage newest");
    expect(listJournal(SAGE.id, { limit: 1 }).map((r) => r.at)).toEqual([t2.toISOString()]);
  });

  test("batchId keeps only that batch's rows", async () => {
    await writeNote(SAGE.id, "n1", "x", { actionId: "a1", batchId: "batch-a" });
    await writeNote(SAGE.id, "n2", "y", { actionId: "a2", batchId: "batch-b" });
    const rows = listJournal(SAGE.id, { batchId: "batch-a" });
    expect(rows.length).toBe(1);
    expect(rows[0]!.batchId).toBe("batch-a");
  });
});

describe("undoJournalBatch", () => {
  test("undoes every entry of a batch newest first; a second call is 409", async () => {
    await writeNote(SAGE.id, "n1", "v1", { actionId: "a1", batchId: "b1" });
    await writeNote(SAGE.id, "n2", "v2", { actionId: "a2", batchId: "b1" });
    const res = await undoJournalBatch({ personId: SAGE.id, batchId: "b1", runners });
    expect(res).toEqual({ ok: true, undone: 2 });
    expect(undoOrder).toEqual(["n2", "n1"]);
    expect(notes.get("n1")).toBe("first");
    expect(notes.get("n2")).toBe("old");
    const again = await undoJournalBatch({ personId: SAGE.id, batchId: "b1", runners });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.status).toBe(409);
  });

  test("404 when this person has no such batch; stops at the first failing entry", async () => {
    const missing = await undoJournalBatch({ personId: SAGE.id, batchId: "nope", runners });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(404);
    failingKinds.add("flaky_restore");
    await writeNote(SAGE.id, "n1", "p", { actionId: "a1", batchId: "b2", kind: "flaky_restore" });
    await writeNote(SAGE.id, "n2", "q", { actionId: "a2", batchId: "b2", kind: "flaky_restore" });
    const res = await undoJournalBatch({ personId: SAGE.id, batchId: "b2", runners });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res).toMatchObject({ status: 409, undone: 0 });
  });
});

describe("latestUndoableEntry", () => {
  test("skips used and expired entries", async () => {
    const now = new Date();
    const older = (await writeNote(SAGE.id, "n1", "a", { actionId: "o", now: new Date(now.getTime() - 30 * DAY), retentionDays: 365 })).entryId;
    const used = (await writeNote(SAGE.id, "n2", "b", { actionId: "u", now: new Date(now.getTime() - 10 * DAY) })).entryId;
    await writeNote(SAGE.id, "n1", "c", { actionId: "x", now: new Date(now.getTime() - 5 * DAY), retentionDays: 1 });
    await undoJournalEntry({ personId: SAGE.id, entryId: used, runners });
    expect(latestUndoableEntry(SAGE.id)).toBe(older);
    await undoJournalEntry({ personId: SAGE.id, entryId: older, runners });
    expect(latestUndoableEntry(SAGE.id)).toBe(null);
  });
});

describe("journalRetentionDays", () => {
  test("reads the household setting; 7 days set means expiresAt is 7 days out, unset means 30", async () => {
    const set = setHouseholdSettingValue(INTEGRATIONS_UNDO_RETENTION_DAYS_KEY, 7);
    expect(set.ok).toBe(true);
    expect(journalRetentionDays()).toBe(7);
    const now = new Date("2026-02-01T00:00:00.000Z");
    const wrote = await writeNote(SAGE.id, "n1", "v", { actionId: "r", now });
    const row = db.select().from(changeJournal).where(eq(changeJournal.id, wrote.entryId)).get();
    expect(Date.parse(row!.expiresAt) - Date.parse(row!.createdAt)).toBe(7 * DAY);
    db.delete(settingsValues).run();
    __resetSettingsCacheForTests();
    expect(journalRetentionDays()).toBe(30);
    const fell = await writeNote(SAGE.id, "n2", "w", { actionId: "d", now });
    const row2 = db.select().from(changeJournal).where(eq(changeJournal.id, fell.entryId)).get();
    expect(Date.parse(row2!.expiresAt) - Date.parse(row2!.createdAt)).toBe(30 * DAY);
  });
});

describe("canBeUndone", () => {
  test("is false for exactly the four named classes plus send, and the label is fixed", () => {
    for (const effect of ["send_mail", "unsubscribe", "browser_form_submit", "permanent_delete", "send"]) {
      expect(canBeUndone(effect)).toBe(false);
    }
    for (const effect of ["move_message", "flag_message", "create_event", "delete_note", ""]) {
      expect(canBeUndone(effect)).toBe(true);
    }
    expect(CANNOT_UNDO_LABEL).toBe("cannot be undone");
  });
});

describe("purgeExpiredJournal", () => {
  test("removes only the expired journal row", async () => {
    const now = new Date();
    const expired = await writeNote(SAGE.id, "n1", "gone", { actionId: "e1", now: new Date(now.getTime() - 10 * DAY), retentionDays: 1 });
    const fresh = await writeNote(SAGE.id, "n2", "kept", { actionId: "e2", now });
    db.insert(toolUndo).values({
      id: "tu-1",
      personId: SAGE.id,
      turnId: null,
      tool: "mail",
      action: "move_message",
      inverseJson: "{}",
      expiresAt: new Date(now.getTime() - 9 * DAY).toISOString(),
      usedAt: null,
    }).run();
    calendarFake.set("event-1", "unchanged");
    const purged = purgeExpiredJournal(now);
    expect(purged).toBe(1);
    const ids = db.select({ id: changeJournal.id }).from(changeJournal).all().map((r) => r.id);
    expect(ids).toEqual([fresh.entryId]);
    expect(db.select({ id: toolUndo.id }).from(toolUndo).all().length).toBe(1);
    expect(calendarFake.get("event-1")).toBe("unchanged");
    void expired;
  });
});
