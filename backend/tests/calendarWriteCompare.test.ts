import { expect, test } from "bun:test";
import { beforeEach } from "bun:test";
import { db } from "@/db";
import { linkedAccounts, people } from "@/db/schema";
import { runCalendarTool } from "@/lib/accounts/calendarTool";
import type { CalendarEvent, CalendarSession, CalendarUndo } from "@/lib/accounts/calendarSession";
import { linkAccount } from "@/lib/accounts/store";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "./reset-db";

beforeEach(() => { db.delete(linkedAccounts).run(); resetDb(); });

function fakeSession(mode: "matching" | "shifted" | "same-digits-different-zone" | "missing"): CalendarSession {
  const event: CalendarEvent = { id: "x", calendar: "cal", uid: "uid-new", title: "Plan", start: "2026-12-21T10:00:00", end: "2026-12-21T11:00:00", allDay: false, readOnly: false };
  return {
    async calendars() { return [{ id: "cal", name: "Main", readOnly: false }]; },
    async list() { return mode === "missing" ? [] : [{ ...event, start: mode === "shifted" ? "2026-12-21T11:00:00" : mode === "same-digits-different-zone" ? "2026-12-21T10:00:00-05:00" : "2026-12-21T05:00:00-05:00" }]; },
    async add() { return { ref: { calendar: "cal", uid: "uid-new" }, undo: { kind: "delete_created", calendar: "cal", uid: "uid-new" } as CalendarUndo }; },
    async change() { return this.add({} as never); },
    async remove() { return this.add({} as never); },
    async applyUndo() {}, async close() {},
  };
}

async function invoke(mode: "matching" | "shifted" | "same-digits-different-zone" | "missing") {
  const session = fakeSession(mode);
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  linkAccount(id, { provider: "caldav.example.com", account: "sage@example.com", label: "Calendar", auth: "password", verbs: ["calendar_read", "calendar_write"], secret: "test-secret", provenance: "test" });
  const saved = runCalendarTool({
    actor: { id, role: "adult" }, band: "adult", callId: "call-test", run: {},
    args: { action: "add", title: "Plan", start: "2026-12-21T10:00:00", end: "2026-12-21T11:00:00" },
    deps: { openSession: async () => session, perform: async () => ({ status: "done", effect: "write_own", ref: { calendar: "cal", uid: "uid-new" }, undoId: "undo" }) as never, audit: () => {} },
  });
  return (await saved).outcome.result?.reply?.text ?? "";
}

test("calendar writes compare instants, dates, and recurring instances accurately", async () => {
  expect(await invoke("shifted")).toContain("date or time differs");
  expect(await invoke("same-digits-different-zone")).toContain("date or time differs");
  expect(await invoke("missing")).toContain("could not confirm");
  expect(await invoke("matching")).toBe('Added "Plan".');
});
