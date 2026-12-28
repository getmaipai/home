// CAL-TOOL-01: the calendar tool's gate, spec, short ids, parked asks, stub, taint and budget over a fake
// CalendarSession and the real linked-account store. The canary is the account secret; it must never reach an
// outcome, an audit row or a stub.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { setValue } from "@/lib/settings";
import { db } from "@/db";
import { linkedAccounts, memoryRecords, people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { CalendarError, type CalendarEvent, type CalendarEventInput, type CalendarEventPatch, type CalendarEventRef, type CalendarInfo, type CalendarSession, type CalendarUndo } from "./calendarSession";
import { linkAccount, listAccounts } from "./store";
import { resetDb } from "../../../tests/reset-db";
import {
  CALENDAR_ACTIONS, CALENDAR_BUDGET, CALENDAR_ROLE_DEFAULTS, __resetParkedForTests, calendarAllowed, calendarBudgetFor, calendarStubOutcome, calendarToolSpec, runCalendarTool,
} from "./calendarTool";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import { holidayEvents } from "./calendarExtras";

const CANARY = "canary-pw-7f3a91";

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

function person(role: string): { id: string; role: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  return { id, role };
}

function link(personId: string, over: { verbs?: ("calendar_read" | "calendar_write" | "contacts_read")[] } = {}) {
  return linkAccount(personId, {
    provider: "caldav.example.com", account: "sage@example.com", label: "Calendar", auth: "password",
    verbs: over.verbs ?? ["calendar_read", "calendar_write"], secret: CANARY, provenance: "Linked in Settings",
  });
}

const TWO_CALENDARS: CalendarInfo[] = [
  { id: "cal-1", name: "Personal", readOnly: false },
  { id: "cal-2", name: "Family", readOnly: false },
];

function events(n: number): CalendarEvent[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `e${i + 1}`, calendar: "cal-1", title: `Topic ${i + 1}`,
    start: "2026-12-09T14:00:00", end: "2026-12-09T15:00:00", allDay: false, readOnly: false, uid: `uid-${i + 1}`,
  }));
}

type Fake = {
  session: CalendarSession; closed: number; lists: Array<{ from: string; to: string }>;
  adds: CalendarEventInput[]; changes: Array<{ ref: CalendarEventRef; patch: CalendarEventPatch }>; removes: CalendarEventRef[];
};

function fakeSession(over: { events?: CalendarEvent[]; calendars?: CalendarInfo[]; throwOn?: "change" | "remove" | "add" } = {}): Fake {
  const fake: Fake = { closed: 0, lists: [], adds: [], changes: [], removes: [], session: null as unknown as CalendarSession };
  const written = () => ({ ref: { calendar: "cal-1", uid: "uid-new" }, undo: { kind: "delete_created", calendar: "cal-1", uid: "uid-new" } as CalendarUndo });
  fake.session = {
    async calendars() { return over.calendars ?? [{ id: "cal-1", name: "Personal", readOnly: false }]; },
    async list(q) { fake.lists.push(q); return (over.events ?? events(3)).filter((e) => !fake.removes.some((r) => r.uid === e.uid)); },
    async add(input) {
      if (over.throwOn === "add") throw new CalendarError("failed");
      fake.adds.push(input);
      return written();
    },
    async change(ref, patch) {
      if (over.throwOn === "change") throw new CalendarError("has_guests");
      fake.changes.push({ ref, patch });
      return written();
    },
    async remove(ref) {
      if (over.throwOn === "remove") throw new CalendarError("has_guests");
      fake.removes.push(ref);
      return written();
    },
    async applyUndo() {},
    async rsvp() { return written(); },
    async close() { fake.closed += 1; },
  };
  return fake;
}

const audits: Array<Record<string, unknown>> = [];
const textOf = (outcome: ToolExecutionOutcome): string => outcome.result?.reply?.text ?? "";
const logs: string[] = [];
const native = { log: console.log, error: console.error, warn: console.warn };

test("holidayEvents makes local all-day public and bank holidays, and skips unsupported market data", () => {
  const rows = holidayEvents({ country: "US", subdivision: "CA", kinds: ["public", "bank", "market"], from: "2026-01-01", to: "2026-01-02" });
  expect(rows.some((row) => row.title.includes("New Year") && row.allDay)).toBe(true);
  expect(rows.every((row) => row.start.length === 10 && row.end.length === 10)).toBe(true);
  expect(rows.some((row) => row.title.toLowerCase().includes("market"))).toBe(false);
});

beforeEach(() => {
  db.delete(linkedAccounts).run();
  db.delete(memoryRecords).run();
  resetDb();
  audits.length = 0;
  logs.length = 0;
  __resetParkedForTests();
  console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
});

afterEach(() => { Object.assign(console, native); });

function invoke(over: { actor: { id: string; role: string }; band?: string; args: Record<string, unknown>; callId?: string; run?: object; fake?: Fake; deps?: Parameters<typeof runCalendarTool>[0]["deps"] }): {
  promise: Promise<{ outcome: ToolExecutionOutcome; parked?: { prompt: string } }>; fake: Fake; run: object;
} {
  const fake = over.fake ?? fakeSession();
  const run = over.run ?? {};
  const promise = runCalendarTool({
    actor: over.actor, band: over.band ?? "adult", args: over.args, callId: over.callId ?? "call-1", run,
    deps: over.deps ?? { openSession: () => Promise.resolve(fake.session), audit: (row) => { audits.push(row as unknown as Record<string, unknown>); } },
  });
  return { promise, fake, run };
}

test("calendarAllowed: role table, override, band and account checks", () => {
  const p = person("owner");
  const written = { band: "adult", surfaceClass: "written", spoken: false, bare: false };
  expect(CALENDAR_ROLE_DEFAULTS.owner).toBe(true);
  for (const role of ["child", "teen", "guest", "wizard"]) {
    const q = person(role);
    link(q.id);
    expect(calendarAllowed({ actor: q, ...written })).toBe(false);
  }
  const noAccount = person("adult");
  expect(calendarAllowed({ actor: noAccount, ...written })).toBe(false);
  link(p.id);
  for (const role of ["owner", "admin", "adult"]) {
    const q = person(role);
    link(q.id);
    expect(calendarAllowed({ actor: q, ...written })).toBe(true);
  }
  const teen = person("teen");
  link(teen.id);
  expect(calendarAllowed({ actor: teen, ...written, band: "teen" }, { roleAllowed: (r) => r === "teen" })).toBe(true);
  const guest = person("guest");
  link(guest.id);
  expect(calendarAllowed({ actor: guest, ...written }, { roleAllowed: () => true })).toBe(false);
  // A child band needs the override to name "child" explicitly, even for an allowed adult role.
  const childBand = person("adult");
  link(childBand.id);
  expect(calendarAllowed({ actor: childBand, ...written, band: "child" })).toBe(false);
  expect(calendarAllowed({ actor: childBand, ...written, band: "child" }, { roleAllowed: (r) => (r === "child" ? true : undefined) })).toBe(true);
});

test("the spec stays under 1000 characters and drops write actions without canWrite", () => {
  const full = calendarToolSpec({ canWrite: true, calendars: [{ id: "cal-1", label: "Personal" }] });
  const json = JSON.stringify(full);
  expect(json.length).toBeLessThan(1000);
  expect(json).not.toContain("$ref");
  expect(JSON.stringify(calendarToolSpec({ canWrite: false, calendars: [] })).length).toBeLessThan(1000);
  const readOnly = calendarToolSpec({ canWrite: false, calendars: [] }) as { args: { properties: { action: { enum: string[] } } } };
  expect(readOnly.args.properties.action.enum).toEqual(["list", "family_free"]);
  const two = calendarToolSpec({ canWrite: true, calendars: [{ id: "cal-1", label: "Personal" }, { id: "cal-2", label: "Family" }] }) as { args: { properties: { calendar?: { enum: string[] } } } };
  expect(two.args.properties.calendar?.enum).toEqual(["cal-1", "cal-2"]);
  expect((full as unknown as { args: { properties: { calendar?: unknown } } }).args.properties.calendar).toBeUndefined();
  expect((full as unknown as { args: { properties: { action: { enum: string[] } } } }).args.properties.action.enum).toEqual([...CALENDAR_ACTIONS]);
});

test("list returns at most 20 events as e1..e20 and redacts hostile cells", async () => {
  const p = person("owner");
  link(p.id);
  const many = fakeSession({ events: events(30) });
  const { promise } = invoke({ actor: p, args: { action: "list" }, fake: many });
  const { outcome } = await promise;
  const data = outcome.result?.data as { rows: CalendarEvent[] };
  expect(data.rows).toHaveLength(20);
  const lines = textOf(outcome).split("\n");
  expect(lines).toHaveLength(20);
  expect(lines[0]!.startsWith("e1 | Wed 2026-12-09 14:00-15:00 | Topic 1")).toBe(true);
  expect(lines[19]!.startsWith("e20 |")).toBe(true);
  expect(many.closed).toBe(1);
  // Built from parts so gitleaks sees no literal api-key style query parameter.
  const TAIL = "abc123" + "DEF456" + "ghi";
  const KEY = "tok" + "en";
  const hostile = fakeSession({ events: [{ ...events(1)[0]!, title: `Meet at https://meet.example.com/room?${KEY}=${TAIL} plan` }] });
  const hostileOut = await invoke({ actor: p, args: { action: "list" }, fake: hostile }).promise;
  const text = textOf(hostileOut.outcome);
  expect(text).toContain("[L1 meet.example.com]");
  expect(text).not.toContain(TAIL);
});

test("every date the model sees carries its local weekday", async () => {
  const p = person("owner");
  link(p.id);
  const mixed = fakeSession({ events: [
    { ...events(1)[0]!, start: "2026-12-09T18:00:00", end: "2026-12-09T22:00:00" },
    { ...events(2)[0]!, title: "All day thing", start: "2026-12-10", end: "2026-12-11", allDay: true },
  ] });
  const listed = await invoke({ actor: p, args: { action: "list" }, fake: mixed }).promise;
  const lines = textOf(listed.outcome).split("\n");
  expect(lines[0]).toContain("Wed 2026-12-09 18:00-22:00");
  expect(lines[1]).toContain("Thu 2026-12-10");
  const free = await invoke({ actor: p, args: { action: "free", from: "2026-12-09" }, fake: mixed }).promise;
  expect(textOf(free.outcome)).toContain("Wed 2026-12-09");
  const askRun = {};
  await invoke({ actor: p, args: { action: "list" }, run: askRun, fake: mixed }).promise;
  const removeAsk = await invoke({ actor: p, args: { action: "remove", id: "e1" }, callId: "call-wd", run: askRun, fake: mixed }).promise;
  expect(removeAsk.parked?.prompt).toContain("Wed 2026-12-09 18:00-22:00");
  const fresh = fakeSession({ events: [
    { ...events(1)[0]!, start: "2026-12-09T18:00:00", end: "2026-12-09T22:00:00" },
    { ...events(2)[0]!, title: "All day thing", start: "2026-12-10", end: "2026-12-11", allDay: true },
  ] });
  const rsvpRun = {};
  await invoke({ actor: p, args: { action: "list" }, run: rsvpRun, fake: fresh }).promise;
  const rsvpAsk = await invoke({ actor: p, args: { action: "rsvp", id: "e1", response: "accept" }, callId: "call-wd2", run: rsvpRun, fake: fresh }).promise;
  expect(rsvpAsk.parked?.prompt).toContain("Wed 2026-12-09 18:00-22:00");
});

test("calendar list adds birthdays from only the actor's active contacts_read account as all-day rows", async () => {
  const p = person("owner");
  link(p.id);
  const other = person("owner");
  link(other.id, { verbs: ["contacts_read"] });
  link(p.id, { verbs: ["contacts_read"] });
  const called: string[] = [];
  const result = await invoke({ actor: p, args: { action: "list", from: "2026-12-08", to: "2026-12-10" }, deps: {
    openSession: async () => fakeSession({ events: [] }).session,
    accounts: () => listAccounts(p.id),
    openContacts: async (account: { id: string }) => {
      called.push(account.id);
      return { birthdays: async () => [{ name: "Ada Lovelace", date: "2026-12-09" }], close: async () => {} };
    },
    audit: (row: unknown) => { audits.push(row as Record<string, unknown>); },
  } as never }).promise;
  const rows = result.outcome.result?.data as { rows: CalendarEvent[] };
  expect(called).toHaveLength(1);
  expect(rows.rows).toContainEqual(expect.objectContaining({ title: "Ada Lovelace birthday", start: "2026-12-09", end: "2026-12-10", allDay: true }));
});

test("list ends the window at local midnight of the next calendar day across a fall-back clock change", async () => {
  const p = person("owner");
  link(p.id);
  // On 2026-11-01 in America/New_York the clocks go back, so that day is 25 hours long: adding 86_400_000 ms
  // would still land inside 2026-11-01 and leave an empty window.
  const fake = fakeSession({ events: events(1) });
  const listed = await invoke({ actor: p, args: { action: "list", from: "2026-11-01", to: "2026-11-01" }, fake }).promise;
  expect(listed.outcome.status).toBe("succeeded");
  expect(fake.lists[0]).toEqual({ from: "2026-11-01T00:00:00", to: "2026-11-02T00:00:00" });
});

test("short ids resolve to real refs; an unknown id fails closed with no write", async () => {
  const p = person("owner");
  link(p.id);
  const fake = fakeSession({ events: events(3) });
  const run = {};
  const listed = await invoke({ actor: p, args: { action: "list" }, run, fake }).promise;
  expect(listed.outcome.status).toBe("succeeded");
  // A resumed callId approves the forced ask for a remove, and e2 resolves to the real ref of event 2.
  const removed = await invoke({ actor: p, args: { action: "remove", id: "e2" }, callId: "resumed:1", run, fake }).promise;
  expect(removed.outcome.status).toBe("succeeded");
  expect(fake.removes).toEqual([{ calendar: "cal-1", uid: "uid-2" }]);
  expect(textOf(removed.outcome)).toBe("Removed it.");
  const unknown = await invoke({ actor: p, args: { action: "remove", id: "e9" }, run, fake }).promise;
  expect(unknown.outcome.status).toBe("rejected");
  expect(unknown.outcome.userMessage).toBe("I do not have that event. List the calendar again first.");
  expect(fake.removes).toHaveLength(1);
});

test("a removed event the calendar still lists is said, not confirmed", async () => {
  const p = person("owner");
  link(p.id);
  const fake = fakeSession({ events: events(2) });
  fake.session.remove = async () => ({ ref: { calendar: "cal-1", uid: "uid-1" }, undo: { kind: "delete_created", calendar: "cal-1", uid: "uid-1" } });
  const run = {};
  await invoke({ actor: p, args: { action: "list" }, run, fake }).promise;
  const { outcome } = await invoke({ actor: p, args: { action: "remove", id: "e1" }, callId: "resumed:1", run, fake }).promise;
  expect(textOf(outcome)).toBe("Removed it. It is still showing on the calendar.");
});

test("a remove without approval parks with the exact event and performs nothing", async () => {
  const p = person("owner");
  link(p.id);
  const fake = fakeSession({ events: events(2) });
  const run = {};
  await invoke({ actor: p, args: { action: "list" }, run, fake }).promise;
  const { outcome, parked } = await invoke({ actor: p, args: { action: "remove", id: "e1" }, callId: "call-2", run, fake }).promise;
  expect(outcome.status).toBe("rejected");
  expect(parked?.prompt).toContain("Topic 1");
  expect(parked?.prompt).toContain("2026-12-09 14:00");
  expect(fake.removes).toHaveLength(0);
});

test("the stored result is the cleared stub, and a list carries both taint bits", async () => {
  const p = person("owner");
  link(p.id);
  const { outcome } = await invoke({ actor: p, args: { action: "list" } }).promise;
  const stub = calendarStubOutcome(outcome);
  expect(JSON.stringify(stub)).not.toContain("Topic 1");
  expect(JSON.stringify(stub)).not.toContain(CANARY);
  expect(stub.args).toEqual({ action: "list" });
  const parsed = JSON.parse(stub.result!.reply!.text!) as { results_cleared: boolean; source_count: number };
  expect(parsed).toEqual({ results_cleared: true, source_count: 3 });
  expect(stub.result!.data).toBeUndefined();
  expect((outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
});

test("a teen cannot write a shared calendar, and an event with guests is refused", async () => {
  const p = person("teen");
  link(p.id);
  const fake = fakeSession({ calendars: TWO_CALENDARS });
  const deps = { openSession: () => Promise.resolve(fake.session), audit: (row: { personId: string; tool: string; action: string; decision: string; band: string; count?: number; temporary?: boolean }) => { audits.push(row as unknown as Record<string, unknown>); }, roleAllowed: (r: string) => r === "teen" };
  const added = await invoke({ actor: p, band: "teen", args: { action: "add", title: "Ball game", start: "2026-12-10T16:00:00", calendar: "cal-2" }, deps, fake }).promise;
  expect(added.outcome.status).toBe("failed");
  expect(added.outcome.userMessage).toContain("approve");
  expect(fake.adds).toHaveLength(0);
  // An event with guests: the session itself refuses change and remove.
  const adult = person("adult");
  link(adult.id);
  const guests = fakeSession({ events: events(1), throwOn: "change" });
  const run = {};
  await invoke({ actor: adult, args: { action: "list" }, run, fake: guests }).promise;
  const changed = await invoke({ actor: adult, args: { action: "change", id: "e1", title: "Moved" }, callId: "call-2", run, fake: guests }).promise;
  expect(changed.outcome.status).toBe("failed");
  expect(changed.outcome.userMessage).toStartWith("I cannot change an event that has guests.");
});

test("budget: the 6th list in one run is refused, a fresh run starts over", async () => {
  const p = person("owner");
  link(p.id);
  const fake = fakeSession();
  const run = {};
  let last;
  for (let i = 0; i <= CALENDAR_BUDGET.queries; i += 1) last = (await invoke({ actor: p, args: { action: "list" }, run, fake }).promise).outcome;
  expect(last!.status).toBe("failed");
  expect(last!.userMessage).toBe("I have used my calendar lookups for this question. Ask again to look further.");
  expect(calendarBudgetFor(run).queries).toBe(CALENDAR_BUDGET.queries);
  const fresh = await invoke({ actor: p, args: { action: "list" }, fake }).promise;
  expect(fresh.outcome.status).toBe("succeeded");
});

test("the list's data rows carry no raw link or sign-in code (they reach the prompt as JSON)", async () => {
  const p = person("owner");
  link(p.id);
  const TAIL = "Qm4Rt7Uv9Xy2" + "Zb5Cd8Ef";
  const hostile = fakeSession({ events: [{ ...events(1)[0]!, title: "Board call", location: `https://meet.example.net/j/8841?pwd=${TAIL} passcode 553821` }] });
  const { outcome } = await invoke({ actor: p, args: { action: "list" }, fake: hostile }).promise;
  const raw = JSON.stringify(outcome.result?.data);
  expect(raw).not.toContain(TAIL);
  expect(raw).not.toContain("553821");
});

test("a remove in the next turn finds the event: the short ids of a list outlive the run object within one conversation", async () => {
  const p = person("owner");
  link(p.id);
  const fake = fakeSession({ events: events(2) });
  await invoke({ actor: p, args: { action: "list" }, run: { conversationId: "conv-ids-1" }, fake }).promise;
  const next = await invoke({ actor: p, args: { action: "remove", id: "e1" }, callId: "call-9", run: { conversationId: "conv-ids-1" }, fake }).promise;
  expect(next.parked?.prompt).toContain("Topic 1");
  const other = await invoke({ actor: p, args: { action: "remove", id: "e1" }, callId: "call-10", run: { conversationId: "conv-ids-2" }, fake }).promise;
  expect(other.outcome.userMessage).toBe("I do not have that event. List the calendar again first.");
});

test("birthdays use the listed window's year, not the birth year, across new year and on Feb 29", async () => {
  const p = person("owner");
  link(p.id);
  link(p.id, { verbs: ["contacts_read"] });
  const listed = async (from: string, to: string) => {
    const result = await invoke({ actor: p, args: { action: "list", from, to }, deps: {
      openSession: async () => fakeSession({ events: [] }).session,
      accounts: () => listAccounts(p.id),
      openContacts: async () => ({ close: async () => {}, birthdays: async () => [
        { name: "Full", date: "1984-12-25" }, { name: "January", date: "01-05" }, { name: "Leap", date: "2000-02-29" },
      ] }),
    } as never }).promise;
    return (result.outcome.result?.data as { rows: CalendarEvent[] }).rows.map((row) => `${row.title} ${row.start}`);
  };
  expect(await listed("2026-12-20", "2027-01-10")).toEqual(["Full birthday 2026-12-25", "January birthday 2027-01-05"]);
  expect(await listed("2027-02-20", "2027-03-05")).toEqual(["Leap birthday 2027-02-28"]);
  expect(await listed("2028-02-20", "2028-03-05")).toEqual(["Leap birthday 2028-02-29"]);
});

// FAMILY-CAL-01 slice 2: the chat answer to "when is everyone free", from the screen's merge and switch.
function sharing(name: string): { id: string; role: string } {
  const who = person("adult");
  db.update(people).set({ displayName: name }).where(eq(people.id, who.id)).run();
  link(who.id);
  const row = db.select().from(people).where(eq(people.id, who.id)).get()!;
  expect(setValue(row, `person:${who.id}`, "calendar.share_free_busy", true).ok).toBe(true);
  return who;
}
const familyFakes = (byPerson: Record<string, CalendarEvent[]>, opened: string[] = []) => ({
  openSession: async (member: { id: string }) => {
    opened.push(member.id);
    const mine = byPerson[member.id];
    return { ...fakeSession().session, list: async () => { if (!mine) throw new Error("provider said: Clinic visit"); return mine; } };
  },
});
const clinic: CalendarEvent = { id: "e1", calendar: "cal-1", title: "Clinic visit", location: "12 Hidden Lane", start: "2026-12-12T09:00:00", end: "2026-12-12T11:00:00", allDay: false, readOnly: false, uid: "uid-1" };
const NOW = () => new Date("2026-12-10T12:00:00");
const ask = (actor: { id: string; role: string }, over: Partial<NonNullable<Parameters<typeof runCalendarTool>[0]["deps"]>> = {}, args: Record<string, unknown> = {}) =>
  invoke({ actor, args: { action: "family_free", from: "2026-12-12", ...args }, deps: { now: NOW, audit: (row) => { audits.push(row as unknown as Record<string, unknown>); }, openSession: () => Promise.reject(new Error("the speaker's own account is not opened")), ...over } }).promise;

test("family_free answers with shared free time, names and Could not check, never an event", async () => {
  const sage = sharing("Sage");
  const nova = sharing("Nova");
  const bruno = sharing("Bruno");
  const quiet = person("adult");
  db.update(people).set({ displayName: "Willow" }).where(eq(people.id, quiet.id)).run();
  link(quiet.id);
  const opened: string[] = [];
  const { outcome } = await ask(sage, { family: familyFakes({ [sage.id]: [clinic], [nova.id]: [] }, opened) });
  const text = textOf(outcome);
  expect(outcome.status).toBe("succeeded");
  expect(text).toContain("Sat 2026-12-12, everyone free: 08:00-09:00, 11:00-20:00");
  expect(text).toContain("Could not check: Bruno");
  expect(text).toContain("Main calendar only for Google and Outlook.");
  expect(opened).not.toContain(quiet.id);
  const data = outcome.result?.data as { basedOn: string[]; couldNotCheck: string[]; taint: unknown };
  expect([...data.basedOn].sort()).toEqual(["Nova", "Sage"]);
  expect(data.couldNotCheck).toEqual(["Bruno"]);
  expect(data.taint).toBeTruthy();
  const all = JSON.stringify(outcome) + logs.join(" ") + JSON.stringify(audits);
  for (const hidden of ["Clinic", "Hidden Lane", "Willow", quiet.id, nova.id, bruno.id]) expect(all).not.toContain(hidden);
});

test("family_free is refused on a paired device and on spoken or robot turns, reading nobody", async () => {
  const sage = sharing("Sage");
  const opened: string[] = [];
  const family = familyFakes({ [sage.id]: [] }, opened);
  const written = { surface: "chat", surfaceClass: "written", spoken: false, pairedDevice: false };
  for (const turn of [{ ...written, pairedDevice: true }, { ...written, spoken: true }, { ...written, surface: "robot" }, { ...written, surfaceClass: "spoken" }]) {
    const { outcome } = await ask(sage, { family, turn });
    expect(outcome.status).toBe("rejected");
  }
  expect(opened).toEqual([]);
});

test("family_free keeps the screen's 90-day window and counts against the query budget", async () => {
  const sage = sharing("Sage");
  for (const from of ["2026-12-09", "2027-03-11"]) {
    const { outcome } = await ask(sage, { family: familyFakes({}) }, { from });
    expect(textOf(outcome) + JSON.stringify(outcome)).toContain("Choose days from today up to 90 days ahead");
  }
  const run = {};
  calendarBudgetFor(run).queries = CALENDAR_BUDGET.queries;
  const spent = await invoke({ actor: sage, args: { action: "family_free" }, run }).promise;
  expect(spent.outcome.status).toBe("failed");
});

test("the spec drops family_free on a paired device", () => {
  expect(JSON.stringify(calendarToolSpec({ canWrite: true, calendars: [], familyFree: false }))).not.toContain("family_free");
});
