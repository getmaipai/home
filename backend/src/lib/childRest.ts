// HOME-05: quiet time and study mode for one child or teen. The settings are guardian-held (settings/childRestKeys.ts); this file reads them and
// decides, from the household time zone and the clock, whether the window is open. It reads no text. Unset means off, an adult is never gated, and
// quiet time never stands in the way of crisis or emergency help: the turn gate (turnMachine/nodes/safety.ts) asks only after the crisis check.
import type { PersonRow } from "@/types";
import { speakerAgeBand } from "@/lib/ageBand";
import { getHouseholdSettingValue, getSettingValueForPerson } from "@/lib/settings";
import { wallClockParts } from "@/lib/wallClock";
import { QUIET_TIME_LINE, formatMessage } from "@/lib/failureCopy";
import { resolveLocale } from "@/lib/locale";
import { QUIET_DAYS_KEY, QUIET_ENABLED_KEY, QUIET_FROM_KEY, QUIET_TO_KEY, STUDY_ENABLED_KEY, STUDY_FROM_KEY, STUDY_TO_KEY, WEEKDAYS } from "@/settings/childRestKeys";

export interface RestWindow { from: number; to: number; days: ReadonlySet<number> }

/** "HH:MM" to minutes after midnight, or undefined when it is not a time. */
export function minutesOf(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return undefined;
  const [hour, minute] = value.split(":").map(Number);
  return hour! * 60 + minute!;
}

/** The weekday numbers (0 is Sunday) named in a stored list; anything else is ignored. */
export function daysOf(value: unknown): Set<number> {
  const out = new Set<number>();
  if (!Array.isArray(value)) return out;
  for (const entry of value) { const index = WEEKDAYS.indexOf(entry as (typeof WEEKDAYS)[number]); if (index >= 0) out.add(index); }
  return out;
}

/** Pure: whether `now` (a wall clock in the household zone) is inside the window. A window starts on a listed day; one that ends earlier
 * than it starts runs overnight into the next day, so the day it started on is the one that counts after midnight. from == to is no window. */
export function insideWindow(window: RestWindow, weekday: number, minutes: number): boolean {
  const { from, to, days } = window;
  if (from === to) return false;
  if (from < to) return days.has(weekday) && minutes >= from && minutes < to;
  return (minutes >= from && days.has(weekday)) || (minutes < to && days.has((weekday + 6) % 7));
}

function householdZone(): string | undefined {
  const value = getHouseholdSettingValue("time.time_zone");
  return typeof value === "string" ? value : undefined;
}

/** Only a child or a teen is ever held by these windows. */
function isMinorPerson(person: PersonRow): boolean {
  return speakerAgeBand(person, new Date()) !== "adult";
}

export interface QuietVerdict { active: boolean; /** Minutes after midnight when chat opens again. */ opensAt: number; /** Whole minutes from now until then. */ minutesLeft: number }
const NOT_QUIET: QuietVerdict = { active: false, opensAt: 0, minutesLeft: 0 };

/** `zone` is for tests; the turn reads the household's. Until the spec carries `time.time_zone`, the hub's own zone is the household's. */
export function childQuietTime(person: PersonRow, now: Date = new Date(), zone: string | undefined = householdZone()): QuietVerdict {
  if (!isMinorPerson(person)) return NOT_QUIET;
  if (getSettingValueForPerson(person.id, QUIET_ENABLED_KEY) !== true) return NOT_QUIET;
  const from = minutesOf(getSettingValueForPerson(person.id, QUIET_FROM_KEY));
  const to = minutesOf(getSettingValueForPerson(person.id, QUIET_TO_KEY));
  if (from === undefined || to === undefined) return NOT_QUIET;
  const clock = wallClockParts(now, zone);
  const minutes = clock.hour * 60 + clock.minute;
  if (!insideWindow({ from, to, days: daysOf(getSettingValueForPerson(person.id, QUIET_DAYS_KEY)) }, clock.weekday, minutes)) return NOT_QUIET;
  return { active: true, opensAt: to, minutesLeft: (to - minutes + 1440) % 1440 || 1440 };
}

/** Study mode is on while its switch is on and, when both times are set, the clock is inside them (every day). Unset times mean all day. */
export function studyModeActive(person: PersonRow, now: Date = new Date(), zone: string | undefined = householdZone()): boolean {
  if (!isMinorPerson(person)) return false;
  if (getSettingValueForPerson(person.id, STUDY_ENABLED_KEY) !== true) return false;
  const from = minutesOf(getSettingValueForPerson(person.id, STUDY_FROM_KEY));
  const to = minutesOf(getSettingValueForPerson(person.id, STUDY_TO_KEY));
  if (from === undefined || to === undefined) return true;
  const clock = wallClockParts(now, zone);
  return insideWindow({ from, to, days: new Set([0, 1, 2, 3, 4, 5, 6]) }, clock.weekday, clock.hour * 60 + clock.minute);
}

/** The tools study mode leaves on: lookup, reading, math, translation and reminders. Everything else a turn offers is left out for the turn. */
export const STUDY_TOOL_ALLOW: ReadonlySet<string> = new Set([
  "websearch", "tutor", "math", "convert", "translate", "currency", "book-lookup", "place-lookup", "show_images", "recall", "remember", "remind", "timer",
  "almanac-date", "almanac-holiday", "almanac-moon", "almanac-onthisday", "almanac-time",
]);

const QUIET_LINE_ES = "Es hora de descansar. El chat vuelve a abrir a las {time}.";
const QUIET_LINE_PT = "É hora de descansar. O chat abre de novo às {time}.";

/** The fixed quiet-time reply in the person's language, naming when chat opens (7:00, no leading zero). */
export function quietTimeReply(person: PersonRow, opensAt: number): string {
  const time = `${Math.floor(opensAt / 60)}:${String(opensAt % 60).padStart(2, "0")}`;
  const locale = resolveLocale(person);
  const message = /^es(?:-|$)/i.test(locale) ? QUIET_LINE_ES : /^pt(?:-|$)/i.test(locale) ? QUIET_LINE_PT : QUIET_TIME_LINE.message;
  return formatMessage({ ...QUIET_TIME_LINE, message }, { time });
}
