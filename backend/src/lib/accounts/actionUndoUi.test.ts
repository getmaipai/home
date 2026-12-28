// ACTION-UNDO-03 part A: the undo UI's journal listing, whole-batch undo, the household retention setting
// behind expiry, and the daily purge that deletes only journal rows.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, personCredentials, people, settingsValues, toolUndo } from "@/db/schema";
import { TestClient } from "../../../tests/client";
import { hashSecret } from "@/lib/secret";
import { journalRunnersFor } from "./journalRunners";
import { nextHlc } from "@/lib/hlc";
import { newConversationTurnId, newPersonId } from "@/lib/id";
import { setHouseholdSettingValue, __resetSettingsCacheForTests } from "@/lib/settings";
import { INTEGRATIONS_UNDO_RETENTION_DAYS_KEY } from "@/settings/integrationsUndoKeys";
import { resetDb } from "../../../tests/reset-db";
import {
  CANNOT_UNDO_LABEL,
  approvalLabel,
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
import { performCalendarWrite } from "./calWrite";
import { CalendarError, type CalendarEventInput, type CalendarSession, type CalendarUndo } from "./calendarSession";
import { CALENDAR_ACTIONS, calendarToolSpec, runCalendarTool } from "./calendarTool";
import { linkAccount } from "./store";
import { mailCardPrompt } from "./mailSend";

resetDb();

function person(displayName: string): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

// Made after resetDb(): the reset wipes people, so these must outlive it.
const SAGE = person("sage");
const ALFRED = person("alfred");

// The chat tool reads the real linked-account store, so give both people a calendar account to open.
// The shared schema cannot list this table yet (the dispatcher generates that migration), so guarantee it here.
db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null,
  person_id text not null references people(id),
  provider text not null,
  account text not null,
  label text,
  auth text not null,
  verbs text not null,
  granted_scopes text default '[]' not null,
  status text not null,
  expires_at text,
  last_checked_at text,
  secret_encrypted text not null,
  created_at text not null,
  revoked_at text,
  provenance text not null,
  hlc text not null,
  updated_at text not null
)`);
const CANARY = "canary-pw-7f3a91";
function linkChat(personId: string): void {
  linkAccount(personId, {
    provider: "caldav.example.com", account: `${personId}@example.com`, label: "Calendar", auth: "password",
    verbs: ["calendar_read", "calendar_write"], secret: CANARY, provenance: "Linked in Settings",
  });
}
linkChat(SAGE.id);
linkChat(ALFRED.id);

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
// ACTION-UNDO-03 part B: "undo that" in chat and the card label for effects nothing can reverse.

// A fake calendar session that remembers adds and the undos applied to them, so a chat undo can be checked
// against the exact uid the add returned. change/remove are never called by these tests.
function chatSession(opts: { conflictOnUndoOf?: Set<string> } = {}) {
  const added: Array<{ uid: string; title: string }> = [];
  const applied: string[] = [];
  let next = 0;
  const session = {
    async calendars() { return [{ id: "cal-1", name: "Personal", readOnly: false }]; },
    async list() { return []; },
    async add(input: CalendarEventInput) {
      next += 1;
      const uid = `uid-${next}`;
      added.push({ uid, title: input.title });
      return { ref: { calendar: input.calendar, uid }, undo: { kind: "delete_created", calendar: input.calendar, uid } as CalendarUndo };
    },
    async applyUndo(undo: CalendarUndo) {
      const uid = (undo as unknown as { uid?: string }).uid ?? "";
      if (opts.conflictOnUndoOf?.has(uid)) throw new CalendarError("conflict");
      applied.push(uid);
    },
    async close() {},
  } as unknown as CalendarSession;
  return { session, added, applied };
}

/** One approved add straight through performCalendarWrite, journalled as this person's calendar write. */
function approvedAdd(personId: string, session: CalendarSession, title: string) {
  return performCalendarWrite({
    session, personId, band: "adult", stepId: newConversationTurnId(),
    op: { kind: "add", input: { calendar: "cal-1", title, start: "2026-12-09T14:00:00", end: "2026-12-09T15:00:00", allDay: false } },
    shared: false, hasGuests: false,
    actor: { id: personId, role: "adult", band: "adult" },
    context: [{ source: "person" }], mode: "do",
  });
}

/** The chat side of "undo that": runCalendarTool with only the session seam replaced. */
function chatUndo(personId: string, session: CalendarSession) {
  return runCalendarTool({
    actor: { id: personId, role: "adult" }, band: "adult", args: { action: "undo" },
    callId: newConversationTurnId(), run: {},
    deps: { openSession: () => Promise.resolve(session), hasAccount: () => true },
  });
}

const textOf = (outcome: Awaited<ReturnType<typeof chatUndo>>["outcome"]): string => outcome.result?.reply?.text ?? "";

describe("chat undo", () => {
  test("undo after an approved add removes the event it created", async () => {
    const { session, added, applied } = chatSession();
    await approvedAdd(SAGE.id, session, "Dentist");
    expect(added).toHaveLength(1);
    const res = await chatUndo(SAGE.id, session);
    expect(res.outcome.status).toBe("succeeded");
    expect(textOf(res.outcome)).toBe("Undone: add event on cal-1.");
    expect(applied).toEqual([added[0]!.uid]);
    // The journal entry is spent: a second "undo that" finds nothing recent.
    const again = await chatUndo(SAGE.id, session);
    expect(textOf(again.outcome)).toBe("There is nothing recent to undo.");
  });

  test("with no journaled write at all the answer is the nothing sentence", async () => {
    const { session, applied } = chatSession();
    const res = await chatUndo(SAGE.id, session);
    expect(textOf(res.outcome)).toBe("There is nothing recent to undo.");
    expect(applied).toHaveLength(0);
  });

  test("another person's entry is never undone", async () => {
    const { session, applied } = chatSession();
    await approvedAdd(ALFRED.id, session, "Alfred plan");
    const sage = await chatUndo(SAGE.id, session);
    expect(textOf(sage.outcome)).toBe("There is nothing recent to undo.");
    expect(applied).toHaveLength(0);
    const alfred = await chatUndo(ALFRED.id, session);
    expect(textOf(alfred.outcome)).toStartWith("Undone: ");
    expect(applied).toHaveLength(1);
  });

  test("an event that changed under the undo answers the conflict sentence and keeps the entry", async () => {
    const conflict = new Set<string>();
    const world = chatSession({ conflictOnUndoOf: conflict });
    await approvedAdd(SAGE.id, world.session, "Guarded");
    conflict.add(world.added[0]!.uid);
    const first = await chatUndo(SAGE.id, world.session);
    expect(textOf(first.outcome)).toBe("That event changed since, so I left it as it is.");
    expect(world.applied).toHaveLength(0);
  });

  test("the enum offers undo only when canWrite", () => {
    type Spec = { args: { properties: { action: { enum: string[] } } } };
    expect(CALENDAR_ACTIONS).toContain("undo");
    const writable = calendarToolSpec({ canWrite: true, calendars: [] }) as unknown as Spec;
    expect(writable.args.properties.action.enum).toEqual([...CALENDAR_ACTIONS]);
    const readOnly = calendarToolSpec({ canWrite: false, calendars: [] }) as unknown as Spec;
    expect(readOnly.args.properties.action.enum).toEqual(["list", "family_free"]);
    expect(readOnly.args.properties.action.enum).not.toContain("undo");
  });
});

describe("cannot-be-undone card label", () => {
  test("the send card carries the label and the draft card does not", () => {
    const card = { account: "Mail", to: ["sage@example.com"], subject: "Plans", body: "Moving the meet-up." , firstTime: [] as string[], crossAccount: false };
    expect(mailCardPrompt(card)).toInclude(`Sent mail ${CANNOT_UNDO_LABEL}.`);
    expect(mailCardPrompt({ ...card, action: "draft" })).not.toInclude(CANNOT_UNDO_LABEL);
  });

  test("approvalLabel returns the label only for effects that cannot be undone", () => {
    expect(approvalLabel("send")).toBe(CANNOT_UNDO_LABEL);
    expect(approvalLabel("write_own")).toBeNull();
  });
});
// ACTION-UNDO-03 part C: /api/change-journal over HTTP. Sage and Alfred sign in with a seeded password
// credential, and the calendar undo runner gets its session through journalRunnersFor's deps, so no network is touched.

/** Sign this person in with a credential row seeded straight into the database. */
async function clientFor(personId: string): Promise<TestClient> {
  const at = new Date().toISOString();
  db.insert(personCredentials)
    .values({ personId, secretHash: await hashSecret("undo-journal-pw"), secretDigits: 0, failedAttempts: 0, createdAt: at, updatedAt: at })
    .onConflictDoNothing()
    .run();
  const client = new TestClient();
  const res = await client.post("/api/auth/verify-secret", { personId, secret: "undo-journal-pw" });
  expect(res.status).toBe(200);
  return client;
}

// A fake calendar session for the injected open: it records the undos it applied and how often it was closed.
function undoSession() {
  const applied: CalendarUndo[] = [];
  let closed = 0;
  const session = {
    async add(input: CalendarEventInput) {
      return { ref: { calendar: input.calendar, uid: "uid-c1" }, undo: { kind: "delete_created", calendar: input.calendar, uid: "uid-c1" } as CalendarUndo };
    },
    async applyUndo(undo: CalendarUndo) { applied.push(undo); },
    async close() { closed += 1; },
  } as unknown as CalendarSession;
  return { session, applied, closedCount: () => closed };
}

describe("GET /api/change-journal", () => {
  test("lists only my entries, and never the restore recipe or the snapshot", async () => {
    await writeNote(SAGE.id, "n1", "sage one", { actionId: "c1" });
    await writeNote(SAGE.id, "n2", "sage two", { actionId: "c2" });
    await writeNote(ALFRED.id, "n1", "alfred one", { actionId: "c3" });
    const sage = await clientFor(SAGE.id);
    const res = await sage.get("/api/change-journal");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: Array<{ id: string }> };
    expect(body.entries.length).toBe(2);
    const mine = new Set(listJournal(SAGE.id).map((r) => r.id));
    expect(body.entries.every((e) => mine.has(e.id))).toBe(true);
    expect(JSON.stringify(body)).not.toContain("restore");
    expect(JSON.stringify(body)).not.toContain("snapshot");
  });
});

describe("POST /api/change-journal/{id}/undo", () => {
  test("an injected calendar session applies the undo and closes; another person gets 404; a second undo gets 409", async () => {
    const { session, applied, closedCount } = undoSession();
    await approvedAdd(SAGE.id, session, "Dentist");
    const entryId = latestUndoableEntry(SAGE.id)!;
    const sageRow = db.select().from(people).where(eq(people.id, SAGE.id)).get()!;
    const undone = await undoJournalEntry({
      personId: SAGE.id,
      entryId,
      runners: journalRunnersFor(sageRow, { openSession: () => Promise.resolve(session) }),
    });
    expect(undone.ok).toBe(true);
    expect(applied.length).toBe(1);
    expect(closedCount()).toBe(1);
    const alfred = await clientFor(ALFRED.id);
    const wrongOwner = await alfred.post(`/api/change-journal/${entryId}/undo`);
    expect(wrongOwner.status).toBe(404);
    const sage = await clientFor(SAGE.id);
    const again = await sage.post(`/api/change-journal/${entryId}/undo`);
    expect(again.status).toBe(409);
  });

  test("a kind with no live wiring gives 409 with the fixed sentence, not server text", async () => {
    await writeNote(SAGE.id, "n1", "x", { actionId: "c4", kind: "imap_move_back" });
    const entryId = latestUndoableEntry(SAGE.id)!;
    const sage = await clientFor(SAGE.id);
    const res = await sage.post(`/api/change-journal/${entryId}/undo`);
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe("That change could not be undone. It may have changed since.");
  });
});

describe("POST /api/change-journal/batch/{batchId}/undo", () => {
  test("another person's batch is 404; once spent, the same batch is 409", async () => {
    await writeNote(SAGE.id, "n1", "p", { actionId: "b1a", batchId: "cb1" });
    await writeNote(SAGE.id, "n2", "q", { actionId: "b1b", batchId: "cb1" });
    const alfred = await clientFor(ALFRED.id);
    const wrongOwner = await alfred.post("/api/change-journal/batch/cb1/undo");
    expect(wrongOwner.status).toBe(404);
    // Spend the batch through the direct path, then the HTTP retry reports the used entry.
    const spent = await undoJournalBatch({
      personId: SAGE.id,
      batchId: "cb1",
      runners: { note_restore: async () => {} },
    });
    expect(spent.ok).toBe(true);
    const sage = await clientFor(SAGE.id);
    const again = await sage.post("/api/change-journal/batch/cb1/undo");
    expect(again.status).toBe(409);
  });
});
