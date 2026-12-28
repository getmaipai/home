// FAMILY-CAL-01: family free/busy. Fakes only, no network.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people, settingsValues } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { __resetSettingsCacheForTests, setHouseholdSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { resetDb } from "../../../tests/reset-db";
import type { CalendarEvent, CalendarSession } from "./calendarSession";
import { familyDays, familyFree } from "./familyFree";
import { linkAccount, markExpired, markAccountFailing } from "./store";

const D = "2026-12-09";
const DAYS = [D];
const KEY = "calendar.share_free_busy";

beforeEach(() => {
  db.delete(linkedAccounts).run();
  resetDb();
  __resetSettingsCacheForTests();
});

function person(displayName: string, role = "adult"): PersonRow {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName, role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}
function link(who: PersonRow, verbs: Array<"calendar_read" | "calendar_write" | "mail_read"> = ["calendar_read"], account = "sage@example.com") {
  return linkAccount(who.id, { provider: "caldav.example.com", account, label: "Calendar", auth: "password", verbs, secret: "pw-fam-1", provenance: "Linked in Settings" });
}
function sharer(displayName: string, role = "adult"): PersonRow {
  const who = person(displayName, role);
  link(who);
  expect(setValue(who, `person:${who.id}`, KEY, true).ok).toBe(true);
  return who;
}
const busy = (from: string, to: string): CalendarEvent => ({
  id: "e1", calendar: "Secret Calendar", title: "Clinic visit", location: "12 Hidden Lane", start: `${D}T${from}:00`, end: `${D}T${to}:00`, allDay: false, readOnly: false, uid: "uid-1",
});
function session(list: CalendarSession["list"]): CalendarSession {
  const no = async () => { throw new Error("read only"); };
  return { calendars: async () => [], list, add: no, change: no, remove: no, applyUndo: no, close: async () => {} };
}
/** A fake opener: events by person id; a person with none throws a provider error. */
function opener(byPerson: Record<string, CalendarEvent[]>, opened: string[] = []) {
  return async (member: { id: string }) => {
    opened.push(member.id);
    return session(async () => {
      const events = byPerson[member.id];
      if (!events) throw new Error("provider said: Clinic visit at 12 Hidden Lane");
      return events;
    });
  };
}
const slot = (from: string, to: string) => ({ start: `${D}T${from}`, end: `${D}T${to}` });

test("a member with the switch off, the default, is never read", async () => {
  const sage = sharer("Sage");
  const marlow = person("Marlow");
  link(marlow);
  const opened: string[] = [];
  const result = (await familyFree(sage, DAYS, { openSession: opener({ [sage.id]: [] }, opened) }))!;
  expect(opened).toEqual([sage.id]);
  expect(result.members.map((m) => m.name)).toEqual(["Sage"]);
  expect(result.everyone).toEqual({ basedOn: [], free: [] });
});

test("an on value nobody but the person wrote is not consent", async () => {
  const sage = person("Sage");
  link(sage);
  db.insert(settingsValues).values({ scope: `person:${sage.id}`, key: KEY, value: "true", hlc: nextHlc(), source: "user", updatedAt: new Date().toISOString(), setBy: null }).run();
  const opened: string[] = [];
  expect((await familyFree(sage, DAYS, { openSession: opener({}, opened) }))!.members).toEqual([]);
  expect(opened).toEqual([]);
});

test("busy times overlap correctly, a failed member is unknown, and only allowlisted fields come back", async () => {
  const sage = sharer("Sage");
  const marlow = sharer("Marlow");
  const nova = sharer("Nova");
  const openSession = opener({ [sage.id]: [busy("09:00", "10:00")], [marlow.id]: [busy("15:00", "16:00")] });
  const result = (await familyFree(sage, DAYS, { openSession }))!;
  const member = (name: string) => result.members.find((m) => m.name === name)!;
  expect(member("Nova")).toEqual({ personId: nova.id, name: "Nova", status: "unknown", days: [] });
  expect(member("Sage").days).toEqual([{ date: D, free: [slot("08:00", "09:00"), slot("10:00", "20:00")] }]);
  expect(result.everyone.basedOn.map((p) => p.name).sort()).toEqual(["Marlow", "Sage"]);
  expect(result.everyone.free).toEqual([slot("08:00", "09:00"), slot("10:00", "15:00"), slot("16:00", "20:00")]);
  const text = JSON.stringify(result);
  for (const secret of ["Clinic", "Hidden Lane", "Secret Calendar", "provider said", "uid-1", "sage@example.com"]) expect(text).not.toContain(secret);
});

test("every calendar account counts: one expired, failing, unreadable or slow makes the member unknown", async () => {
  const cases: Array<(who: PersonRow) => void> = [
    (who) => markExpired(who.id, link(who, ["calendar_read"], "two@example.com").id),
    (who) => markAccountFailing(who.id, link(who, ["calendar_read"], "two@example.com").id),
    (who) => link(who, ["calendar_write"], "two@example.com"),
  ];
  for (const add of cases) {
    db.delete(linkedAccounts).run();
    resetDb();
    __resetSettingsCacheForTests();
    const sage = sharer("Sage");
    add(sage);
    const opened: string[] = [];
    expect((await familyFree(sage, DAYS, { openSession: opener({ [sage.id]: [] }, opened) }))!.members[0]!.status).toBe("unknown");
    expect(opened).toEqual([]);
  }
  db.delete(linkedAccounts).run();
  resetDb();
  __resetSettingsCacheForTests();
  const sage = sharer("Sage");
  const hang = async () => session(() => new Promise<CalendarEvent[]>(() => {}));
  expect((await familyFree(sage, DAYS, { openSession: hang, timeoutMs: 20 }))!.members[0]!.status).toBe("unknown");
});

test("two accounts intersect, a mail-only account is ignored, and no calendar account is unknown", async () => {
  const sage = sharer("Sage");
  link(sage, ["calendar_read"], "two@example.com");
  link(sage, ["mail_read"], "mail@example.com");
  const marlow = person("Marlow");
  expect(setValue(marlow, `person:${marlow.id}`, KEY, true).ok).toBe(true);
  let opens = 0;
  const openSession = async (_member: { id: string }, account: { account: string }) => {
    opens += 1;
    return session(async () => [account.account === "two@example.com" ? busy("12:00", "13:00") : busy("09:00", "10:00")]);
  };
  const result = (await familyFree(sage, DAYS, { openSession }))!;
  expect(opens).toBe(2);
  expect(result.members.find((m) => m.name === "Sage")!.days[0]!.free).toEqual([slot("08:00", "09:00"), slot("10:00", "12:00"), slot("13:00", "20:00")]);
  expect(result.members.find((m) => m.name === "Marlow")!.status).toBe("unknown");
});

test("a day with a full page of events is unknown, not free", async () => {
  const sage = sharer("Sage");
  const full = Array.from({ length: 20 }, () => busy("09:00", "09:10"));
  expect((await familyFree(sage, DAYS, { openSession: opener({ [sage.id]: full }) }))!.members[0]!.status).toBe("unknown");
});

test("teens and children follow tools.calendar.roles, for opting in, being read and viewing; a guest never", async () => {
  const sage = sharer("Sage");
  const willow = person("Willow", "teen");
  const bramble = person("Bramble", "child");
  const guest = person("Rover", "guest");
  for (const who of [willow, bramble, guest]) {
    expect(setValue(who, `person:${who.id}`, KEY, true).ok).toBe(false);
    expect(await familyFree(who, DAYS, { openSession: opener({}) })).toBeNull();
  }
  setHouseholdSettingValue("tools.calendar.roles", "everyone_known");
  for (const who of [willow, bramble]) {
    link(who);
    expect(setValue(who, `person:${who.id}`, KEY, true).ok).toBe(true);
    expect(await familyFree(who, DAYS, { openSession: opener({}) })).not.toBeNull();
  }
  expect(setValue(guest, `person:${guest.id}`, KEY, true).ok).toBe(false);
  // Back to adults only: the stored yes stops counting at once, and the calendar is not opened.
  setHouseholdSettingValue("tools.calendar.roles", "adults");
  const opened: string[] = [];
  const result = (await familyFree(sage, DAYS, { openSession: opener({ [sage.id]: [] }, opened) }))!;
  expect(opened).toEqual([sage.id]);
  expect(result.members.map((m) => m.name)).toEqual(["Sage"]);
});

test("a disabled or deleted member is left out", async () => {
  const sage = sharer("Sage");
  const marlow = sharer("Marlow");
  const nova = sharer("Nova");
  db.update(people).set({ enabled: false }).where(eq(people.id, marlow.id)).run();
  db.update(people).set({ deletedAt: new Date().toISOString() }).where(eq(people.id, nova.id)).run();
  const result = (await familyFree(sage, DAYS, { openSession: opener({ [sage.id]: [] }) }))!;
  expect(result.members.map((m) => m.name)).toEqual(["Sage"]);
});

test("the range is at most 14 real days", () => {
  expect(familyDays(D, D)).toEqual([D]);
  expect(familyDays("2026-12-01", "2026-12-14")).toHaveLength(14);
  for (const [from, to] of [["2026-12-01", "2026-12-15"], [D, "2026-12-08"], ["2026-02-30", "2026-03-01"], ["today", D]]) expect(familyDays(from!, to!)).toBeNull();
});
