// Step 8's own natural-language parsing, split from packageHost.ts for
// the same reason spec/interpreters/ts/compute.ts is its own file: real,
// independently testable logic a package's own recipe hands free-typed
// text to, not something to bury inside the host's dispatch switch.
//
// Two different tools for two different reliability needs (a real
// design decision, not an oversight): `remind` needs genuine
// natural-language date resolution ("at 6", "tomorrow at noon", "tonight
// at 8") - a large, well-solved problem `chrono-node` (MIT, actively
// maintained) is the right prebuilt answer for, per the org's own
// "prebuilt over hand-built" rule. `timer` needs the opposite: "ten
// minutes" must mean exactly now+10min, and neither a general NL date
// grammar nor a language model (`llm_complete`) is trustworthy for that
// precision - this is exactly the "mechanical, not a judgment call" case
// the org's own model-role guidance says should never be left to a
// model. A ~15-line deterministic parser, reusing the plain arithmetic
// idea `lib/scheduler.ts`'s own recurrence UNIT_MS already uses (a
// separate, seconds-inclusive map here, not a shared import: that map's
// own keys are recurrence-grammar letters, not the full unit words a
// person actually says).
//
// Known, deliberately unfixed gap found by testing beyond this file's
// own unit tests (code review, 2026-09-06): chrono-node's own matched
// span doesn't always cover a whole compound relative duration - "in an
// hour and a half" resolves as if it were "in an hour" alone, silently
// short by 30 minutes. Rejecting every phrasing chrono can misjudge
// isn't tractable (that's the whole reason a maintained NL date library
// exists instead of a hand-rolled one), so this is documented rather
// than chased: `remind`'s own README says a single time unit ("in 90
// minutes") is the reliable phrasing, not a compound one.
import * as chrono from "chrono-node";
import { HostError } from "@maipai/spec/emulators/ts/host-emulator.js";

export interface ParsedReminder {
  task: string;
  when: string; // ISO datetime, ready for scheduleCoreJob/parseWhen
  when_text: string; // ready-to-speak confirmation
}

// A leading/trailing connector word (or preposition) left over once
// chrono's own matched time phrase is cut out of the middle of the
// sentence. Two real shapes found by testing, not assumed: "at 6 TO
// call Nadia" -> "TO call Nadia" once "at 6" is removed (a trailing
// connector before the match); and "AT noon AND don't forget the cake"
// -> "AT AND don't forget the cake" once chrono matches only "noon", not
// "at noon" (chrono's own match boundary doesn't always cover the whole
// prepositional phrase, leaving "at" dangling in front of a SECOND
// connector, "and"). One pass only handled the first shape - looped
// until nothing more strips, so a leading "at" exposing a leading "and"
// underneath it both come off, not just the outer one.
const LEADING_CONNECTOR = /^(to|that|and|at|on|in|by|for)\s+/i;
const TRAILING_CONNECTOR = /\s+(to|and|at|on|in|by|for)$/i;

// chrono's own matched span sometimes cuts a word in half rather than at
// a word boundary - "tomorrow's show" matches only "tomorrow", leaving a
// stray "'s" glued to the front of whatever comes after the removed
// span ("... 's show"). A code review (2026-09-06) found this by
// testing beyond this file's own cases; stripped from the tail segment
// itself, right where it's created, not from the final joined string -
// by the time before/after are joined there's no way to tell "'s" was
// ever glued to the match rather than typed by the household member.
const STRAY_POSSESSIVE = /^'s\s*/;

// What cutting the time out can leave behind: empty brackets and punctuation at either end.
const EMPTY_BRACKETS = /\(\s*\)|\[\s*\]/g;
const LEADING_MARKS = /^[\s,;:.!)\]-]+/;
const TRAILING_MARKS = /[\s,;:.(\[-]+$/;

function cleanTask(raw: string): string {
  let text = raw.trim().replace(EMPTY_BRACKETS, " ").replace(/\s{2,}/g, " ");
  for (;;) {
    let stripped = text.replace(LEADING_MARKS, "").replace(TRAILING_MARKS, "").replace(LEADING_CONNECTOR, "").replace(TRAILING_CONNECTOR, "").trim();
    // A bracket whose other half went with the time.
    if (stripped.endsWith(")") && !stripped.includes("(")) stripped = stripped.slice(0, -1).trim();
    if (stripped === text) return text;
    text = stripped;
  }
}

function formatWhenText(date: Date): string {
  return date.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** `text` is already the routing pattern's own wildcard capture (the
 * literal "remind me " prefix is never part of it) - e.g. "at 6 to call
 * Nadia". Throws `invalid_input` when no time phrase is found, or when
 * nothing is left to remind about once the time phrase is removed - both
 * real, expected, recoverable cases a household member's own free
 * typing can produce, the same "a clean 400, not a crash" standard
 * `compute`'s own ComputeError already set. */
export function parseReminder(text: string, now: Date = new Date()): ParsedReminder {
  const results = chrono.parse(text, now, { forwardDate: true });
  const match = results[0];
  if (!match) {
    throw new HostError("invalid_input", `I couldn't figure out when to remind you - try saying a time, like "at 6" or "tomorrow at noon".`);
  }
  const before = text.slice(0, match.index);
  // chrono has no concept of recurrence - "every morning at 8" resolves
  // to one specific next occurrence, silently dropping the "every" a
  // household member actually meant. Found by testing beyond this
  // file's own cases (code review, 2026-09-06): rather than confirm a
  // one-shot reminder nobody asked for, reject honestly. Checked only
  // as the word immediately before the matched time phrase - the exact
  // shape "every <time phrase>" takes - so it doesn't false-positive on
  // "every" used as an ordinary word elsewhere in the sentence ("check
  // every window is locked").
  if (/\bevery\s*$/i.test(before)) {
    throw new HostError("invalid_input", `Recurring reminders aren't supported yet - try a one-time reminder, like "remind me at 6 to call Nadia".`);
  }
  const afterRaw = text.slice(match.index + match.text.length);
  const after = afterRaw.replace(STRAY_POSSESSIVE, "");
  const task = cleanTask(`${before} ${after}`);
  if (!task) {
    throw new HostError("invalid_input", "What should I remind you about?");
  }
  const date = match.start.date();
  return { task, when: date.toISOString(), when_text: formatWhenText(date) };
}

/** The time words in `text` as they were said ("at 6 pm"), or null when the parser finds none it can use. */
export function reminderTimePhrase(text: string): string | null {
  try { parseReminder(text); } catch { return null; }
  return chrono.parse(text, new Date(), { forwardDate: true })[0]?.text ?? null;
}

/** A model often hands over the whole request ("remind Nova to water the plants") as the task: the opening words that say
 * whom to remind are cut, only for the speaker or the person the call is for. */
export function withoutRemindOpening(expression: string, forName: string): string {
  const who = ["me", forName.trim()].filter(Boolean).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return expression.replace(new RegExp(`^[\\s,;:.!-]*(?:(?:please|can you|could you)\\s+)*remind\\s+(?:${who})(?![\\p{L}\\p{N}'])\\s*`, "iu"), "");
}

/** REMIND-REPEAT-01: the repeating form of "remind me ...": daily, weekdays, weekends or named days. Null when the words
 * ask for no repeat, so the one-time path reads them. A bare "daily" counts only beside the time, never inside the task
 * ("buy the daily paper"). Monthly, yearly and every-other are refused. */
export function parseRepeatingReminder(text: string, now: Date = new Date()): (ParsedReminder & { days: number[] }) | null {
  if (/\b(?:every|each)\s+(?:other|month|year|week\b(?!\s*(?:day|end))|hour|minute|\d+|two|three)|\b(?:monthly|yearly|annually|weekly|fortnightly)\b(?=\s+at\b)/i.test(text)) {
    throw new HostError("invalid_input", "I can repeat a reminder every day, on weekdays, on weekends or on named days. Try \"remind me every Tuesday at 6 to take the bins out\".");
  }
  const REPEAT_WORDS = `(?:day|weekday|weekend|morning|afternoon|evening|night|${DAY_WORD}(?:\\s*(?:,|and|&)\\s*${DAY_WORD})*)`;
  const found = new RegExp(`\\b(?:(?:on\\s+)?(?:every|each)\\s+${REPEAT_WORDS}|on\\s+(?:weekdays|weekends|${DAY_WORD.slice(0, -1)}(?:\\s*(?:,|and|&)\\s*${DAY_WORD})*)|(?:daily|weekdays|weekends)(?=\\s+at\\b)|(?<=\\bat\\s+\\d{1,2}(?::\\d{2})?(?:\\s*[ap]\\.?m\\.?)?\\s+)(?:daily|weekdays|every\\s*day))\\b`, "i").exec(text);
  if (!found) return null;
  const phrase = found[0];
  const part = /\b(morning|afternoon|evening|night)\b/i.exec(phrase)?.[1];
  const days = part ? [1, 2, 3, 4, 5, 6, 7] : takeRepeatDays(/\bevery\b|\beach\b/i.test(phrase) ? phrase.replace(/\beach\b/i, "every") : `every ${phrase.replace(/^on\s+/i, "")}`).days;
  if (days.length === 0) return null;
  let rest = text.replace(phrase, " ").replace(/\s{2,}/g, " ").trim();
  // "every morning at 8" keeps the part of the day, so a bare 8 is read as the morning.
  if (part) rest = rest.replace(/\bat\s+(\d{1,2}(?::\d{2})?)(?!\s*[:\d]|\s*[ap]\.?m)/i, `at $1 ${part.toLowerCase() === "morning" ? "am" : "pm"}`);
  return { ...parseReminder(rest, now), days };
}

/** Quick add treats a bare hour on tomorrow's item as an afternoon time,
 * matching the Lists composer example "milk tomorrow at 5". All other
 * date extraction and refusal behavior stays on parseReminder. */
export function parseQuickAddReminder(text: string, now: Date = new Date()): ParsedReminder {
  const bareHour = BARE_HOUR.exec(text);
  if (!bareHour || !/\btomorrow\b/i.test(text)) return parseReminder(text, now);

  const hour = Number(bareHour[1]);
  if (hour < 1 || hour > 12) return parseReminder(text, now);

  const minute = Number(bareHour[2] ?? "0");
  const normalized = text.replace(
    BARE_HOUR,
    `at ${hour}:${String(minute).padStart(2, "0")} pm`,
  );
  return parseReminder(normalized, now);
}

/** An alarm request is a reminder whose time is often a bare hour ("for 7 tomorrow called gym"), which chrono does
 * not read as a time. A bare hour gets an am or pm here: for tomorrow, 4 to 11 is the morning and 12 to 3 the
 * afternoon; otherwise the next time that hour comes round. The label defaults to "Alarm". */
const BARE_HOUR = /\b(?:at|for)\s+(\d{1,2})(?::(\d{2}))?(?!\s*(?:[:\d]|am\b|pm\b|a\.m|p\.m|minutes?\b|mins?\b|hours?\b|hrs?\b|seconds?\b|secs?\b|st\b|nd\b|rd\b|th\b))/i;

const HOUR_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const UNITS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS: Record<string, number> = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50 };
const HOUR_WORD = Object.keys(HOUR_WORDS).join("|");
// A time said aloud ("eight seventeen", "six thirty", "seven oh five", "seven o'clock", "seven twenty five"): hour word, then
// o'clock, "oh" and a unit, a teen, or a tens word with an optional unit.
const SPOKEN_TIME = new RegExp(
  `\\b(${HOUR_WORD})\\s+(?:(o'?clock)|oh\\s+(${Object.keys(UNITS).join("|")})|(${Object.keys(TEENS).join("|")})|(${Object.keys(TENS).join("|")})(?:[\\s-](${Object.keys(UNITS).join("|")}))?)\\b`,
  "i",
);
const SPOKEN_HOUR_ONLY = new RegExp(`\\b(at|for)\\s+(${HOUR_WORD})\\b(?!\\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?))`, "i");

/** "eight seventeen" becomes "8:17", "for seven" becomes "for 7": the number words a speech transcript carries. */
function numbersFromWords(text: string): string {
  let out = text.replace(SPOKEN_TIME, (_all, hour: string, oclock?: string, ohUnit?: string, teen?: string, tens?: string, unit?: string) => {
    const h = HOUR_WORDS[hour.toLowerCase()]!;
    let minutes = 0;
    if (oclock) minutes = 0;
    else if (ohUnit) minutes = UNITS[ohUnit.toLowerCase()]!;
    else if (teen) minutes = TEENS[teen.toLowerCase()]!;
    else if (tens) minutes = TENS[tens.toLowerCase()]! + (unit ? UNITS[unit.toLowerCase()]! : 0);
    return `${h}:${String(minutes).padStart(2, "0")}`;
  });
  out = out.replace(SPOKEN_HOUR_ONLY, (_all, prep: string, hour: string) => `${prep} ${HOUR_WORDS[hour.toLowerCase()]}`);
  return out;
}

/** The words a person leaves in front of or behind a time that are not a label. */
function alarmLabel(task: string): string {
  let label = task.trim();
  for (let guard = 0; guard < 4; guard++) {
    const next = label.replace(/^(?:called|named|for|at|on|to|about|the|an?)\b[\s,]*/i, "").replace(/[\s,]*\b(?:for|at|on|to|called|named)$/i, "").trim();
    if (next === label) break;
    label = next;
  }
  return label;
}

export interface ParsedAlarm extends ParsedReminder {
  /** ISO weekdays (Monday is 1); empty for a one-time alarm. */
  days: number[];
}

const DAY_NAMES: Record<string, number> = {
  mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6, sun: 7, sunday: 7,
};
const DAY_WORD = "(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?";
const DAY_LIST = new RegExp(`\\b(?:(?:on|every)\\s+)?${DAY_WORD}(?:\\s*(?:,|and|&)\\s*${DAY_WORD})*\\b`, "i");

/** Pulls a repeat phrase ("on weekdays", "every day", "every Monday and Wednesday") out of an alarm request. A repeat
 * phrase must come out before chrono reads the time, which refuses anything that says "every". */
function takeRepeatDays(text: string): { days: number[]; rest: string } {
  const patterns: Array<[RegExp, number[]]> = [
    [/\b(?:on\s+|every\s+)?weekdays?\b/i, [1, 2, 3, 4, 5]],
    [/\b(?:on\s+|every\s+)?weekends?\b/i, [6, 7]],
    [/\b(?:every\s*day|each\s+day|daily)\b/i, [1, 2, 3, 4, 5, 6, 7]],
  ];
  for (const [pattern, days] of patterns) {
    if (pattern.test(text)) return { days, rest: text.replace(pattern, " ").replace(/\s{2,}/g, " ").trim() };
  }
  const named = DAY_LIST.exec(text);
  // A bare day name ("Friday") is a date for chrono. It is a repeat only with "every" or in the plural ("Mondays").
  if (named && (/\bevery\b/i.test(named[0]) || /days\b/i.test(named[0]))) {
    const days = [...named[0].toLowerCase().matchAll(new RegExp(DAY_WORD, "gi"))]
      .map((m) => DAY_NAMES[m[0].replace(/s$/, "")] ?? DAY_NAMES[m[0]])
      .filter((day): day is number => day !== undefined);
    if (days.length > 0) return { days: [...new Set(days)].sort(), rest: text.replace(DAY_LIST, " ").replace(/\s{2,}/g, " ").trim() };
  }
  return { days: [], rest: text };
}

export function parseAlarmRequest(text: string, now: Date = new Date()): ParsedAlarm {
  const repeat = takeRepeatDays(text);
  let request = numbersFromWords(repeat.rest);
  const bare = BARE_HOUR.exec(request);
  if (bare && Number(bare[1]) >= 1 && Number(bare[1]) <= 12) {
    const hour = Number(bare[1]);
    const minute = Number(bare[2] ?? "0");
    let meridiem: "am" | "pm";
    // A repeating alarm, like tomorrow's, is a morning for 4 to 11 and an afternoon for 12 to 3; "six thirty on weekdays" is not tonight.
    if (/\btomorrow\b/i.test(request) || repeat.days.length > 0) {
      meridiem = hour >= 4 && hour <= 11 ? "am" : "pm";
    } else {
      const at = (pm: boolean) => {
        const d = new Date(now);
        d.setHours((hour % 12) + (pm ? 12 : 0), minute, 0, 0);
        return d.getTime();
      };
      const future = [false, true].filter((pm) => at(pm) > now.getTime());
      meridiem = future[0] === undefined || !future[0] ? "am" : "pm";
    }
    request = request.replace(BARE_HOUR, `at ${hour}:${String(minute).padStart(2, "0")} ${meridiem}`);
  }
  let parsed: ParsedReminder;
  try {
    parsed = parseReminder(request, now);
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    if (error.message === "What should I remind you about?") parsed = parseReminder(`${request} Alarm`, now);
    else throw new HostError("invalid_input", `I couldn't read the time for that alarm. Tell me the time, like "set an alarm for 8:17 pm" or "wake me at 6:30 tomorrow".`);
  }
  return { ...parsed, task: alarmLabel(parsed.task) || "Alarm", days: repeat.days };
}

export interface ParsedTimer {
  label: string;
  when: string; // ISO datetime
  when_text: string;
}

const WORD_NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
};
const TIMER_UNIT_MS: Record<string, number> = { second: 1_000, minute: 60_000, hour: 3_600_000 };
const DURATION_RE = /^(\d+|[a-z]+)\s+(second|minute|hour)s?$/i;

/** `text` is already the routing pattern's own wildcard capture - e.g.
 * "ten minutes" from "set a timer for ten minutes". Deterministic only:
 * no chrono-node, no llm_complete - see this file's own header for why a
 * timer's precision needs exact arithmetic, not natural-language
 * inference. Throws `invalid_input` for anything this narrow grammar
 * doesn't cover, the same "ask again" fallback almanac-holiday's own
 * not-found case takes rather than guessing. */
export function parseTimerDuration(text: string, now: Date = new Date()): ParsedTimer {
  const match = text.trim().toLowerCase().match(DURATION_RE);
  const rawN = match?.[1];
  const unitWord = match?.[2];
  const n = rawN && /^\d+$/.test(rawN) ? Number(rawN) : rawN ? WORD_NUMBERS[rawN] : undefined;
  if (!match || n === undefined || n <= 0 || !unitWord) {
    throw new HostError("invalid_input", `I couldn't understand "${text}" as a length of time - try something like "ten minutes" or "2 hours".`);
  }
  const durationMs = n * TIMER_UNIT_MS[unitWord]!;
  const date = new Date(now.getTime() + durationMs);
  const label = text.trim();
  return { label, when: date.toISOString(), when_text: formatWhenText(date) };
}
