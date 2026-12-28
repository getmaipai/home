/** FAMILY-CAL-01: when family members are free. Computed on request, nothing stored. A member is read only after
 * their own opt-in, as themselves, and anything that cannot be read completely is "unknown", never free. The result
 * is built field by field: person id, name, status, date, start, end. */
import { listActivePeople } from "@/lib/access";
import { dropIneligibleShares, mayShareFreeBusy, sharesFreeBusy } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { freeSlots, intersectFree, type FreeSlot } from "./calFreebusy";
import type { CalendarSession } from "./calendarSession";
import { openCalendarSessionFor } from "./sessions";
import { listAccounts, type LinkedAccountWire } from "./store";

export const FAMILY_FREE_MAX_DAYS = 14;
/** Planning only: nobody walks back through another person's past, or far ahead. */
export const FAMILY_FREE_DAYS_AHEAD = 90;
const MIN_MINUTES = 30;
const MEMBER_TIMEOUT_MS = 15_000;

export type FamilyDay = { date: string; free: FreeSlot[] };
export type FamilyMember = { personId: string; name: string; status: "ok" | "unknown"; days: FamilyDay[] };
export type FamilyFree = {
  members: FamilyMember[];
  /** Time everyone in basedOn is free. Both are empty unless two or more members could be read. */
  everyone: { basedOn: Array<{ personId: string; name: string }>; free: FreeSlot[] };
};

export type FamilyFreeDeps = {
  openSession?: (member: { id: string }, account: LinkedAccountWire) => Promise<CalendarSession>;
  timeoutMs?: number;
};

/** YYYY-MM-DD days from..to inclusive, or null for a bad, reversed or too wide range. */
export function familyDays(from: string, to: string): string[] | null {
  const parse = (day: string): number | null => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const ms = Date.parse(`${day}T00:00:00Z`);
    return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day ? null : ms;
  };
  const a = parse(from);
  const b = parse(to);
  if (a === null || b === null || b < a) return null;
  const count = Math.round((b - a) / 86_400_000) + 1;
  if (count > FAMILY_FREE_MAX_DAYS) return null;
  return Array.from({ length: count }, (_, n) => new Date(a + n * 86_400_000).toISOString().slice(0, 10));
}

/** The days a caller may ask about: a usable range inside today (hub time) to FAMILY_FREE_DAYS_AHEAD, else null. */
export function familyWindow(from: string, to: string, now: Date = new Date()): string[] | null {
  const days = familyDays(from, to);
  const day = (offset: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  return days && days[0]! >= day(0) && days[days.length - 1]! <= day(FAMILY_FREE_DAYS_AHEAD) ? days : null;
}

export const FAMILY_WINDOW_SENTENCE = `Choose days from today up to ${FAMILY_FREE_DAYS_AHEAD} days ahead, at most ${FAMILY_FREE_MAX_DAYS} at once, written like 2027-01-31.`;
export const FAMILY_UNAVAILABLE_SENTENCE = "Family free time is not available here. Open it from your own sign-in on your own browser.";

/** A linked account that holds a calendar: it has a calendar permission, or the provider granted a calendar scope.
 * A revoked one was unlinked by the person and is left out. */
function calendarAccounts(personId: string): LinkedAccountWire[] {
  return listAccounts(personId).filter((account) => account.status !== "revoked"
    && (account.verbs.some((verb) => verb.startsWith("calendar_")) || account.granted_scopes.some((scope) => /calendar/i.test(scope))));
}

/** One account's free slots per day. Throws when any of it cannot be read. */
async function accountDays(session: CalendarSession, days: string[]): Promise<FreeSlot[]> {
  return freeSlots(session, { from: days[0]!, to: days[days.length - 1]!, minMinutes: MIN_MINUTES, maxSlots: Number.POSITIVE_INFINITY });
}

/** Free slots common to every calendar account the member linked, or null (unknown) if any one cannot be read. */
async function memberSlots(member: PersonRow, days: string[], deps: FamilyFreeDeps): Promise<FreeSlot[] | null> {
  const accounts = calendarAccounts(member.id);
  if (accounts.length === 0 || accounts.some((a) => a.status !== "active" || !a.verbs.includes("calendar_read"))) return null;
  const open = deps.openSession ?? ((person: { id: string }, account: LinkedAccountWire) => openCalendarSessionFor(person, account, "calendar_read"));
  const read = async (account: LinkedAccountWire): Promise<FreeSlot[]> => {
    const session = await open({ id: member.id }, account);
    try {
      return await accountDays(session, days);
    } finally {
      await session.close().catch(() => undefined);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed_out")), deps.timeoutMs ?? MEMBER_TIMEOUT_MS);
    });
    const perAccount = await Promise.race([Promise.all(accounts.map(read)), timeout]);
    return perAccount.reduce((all, next) => intersectFree(all, next, MIN_MINUTES));
  } catch {
    // The provider's words stay here: the answer only says this member could not be checked.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Null when the viewer may not use the family calendar. The caller validates the range with familyDays. */
export async function familyFree(viewer: PersonRow, days: string[], deps: FamilyFreeDeps = {}): Promise<FamilyFree | null> {
  // A role or age change since someone opted in ends their sharing here.
  dropIneligibleShares();
  if (!mayShareFreeBusy(viewer)) return null;
  const shared = listActivePeople().filter((person) => person.enabled && mayShareFreeBusy(person) && sharesFreeBusy(person.id));
  const read = await Promise.all(shared.map(async (person) => ({ person, slots: await memberSlots(person, days, deps) })));
  // Someone who switched sharing off while the calendars were being read is left out.
  const still = read.filter(({ person }) => sharesFreeBusy(person.id));
  const members: FamilyMember[] = still.map(({ person, slots }) => ({
    personId: person.id,
    name: person.displayName,
    status: slots === null ? "unknown" : "ok",
    days: slots === null ? [] : days.map((date) => ({
      date,
      free: slots.filter((slot) => slot.start.startsWith(date)).map((slot) => ({ start: slot.start, end: slot.end })),
    })),
  }));
  const known = still.filter((entry): entry is { person: PersonRow; slots: FreeSlot[] } => entry.slots !== null);
  const enough = known.length >= 2;
  return {
    members,
    everyone: {
      basedOn: enough ? known.map(({ person }) => ({ personId: person.id, name: person.displayName })) : [],
      free: enough ? known.map((k) => k.slots).reduce((all, next) => intersectFree(all, next, MIN_MINUTES)) : [],
    },
  };
}
