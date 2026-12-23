// AUTO-02 scorer helper: does an answer state the date an expected answer names, in any ordinary form?
// Month name or abbreviation, optional ordinal, optional year. A day-first or month-first number pair counts
// only when exactly one reading is possible (a day above 12, or equal numbers).
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export type DateParts = { month: number; day: number; year: number | null };

const NAME = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthOf = (word: string): number => MONTHS.indexOf(word.toLowerCase().slice(0, 3)) + 1;
const MONTH_FIRST = new RegExp(`\\b${NAME}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:\\s*,?\\s*(\\d{4})(?!\\d))?`, "gi");
const DAY_FIRST = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${NAME}\\b(?:\\.?\\s*,?\\s*(\\d{4})(?!\\d))?`, "gi");
const ISO = /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g;
const SLASH = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?![\d/])/g;

const valid = (month: number, day: number): boolean => month >= 1 && month <= 12 && day >= 1 && day <= 31;

export function datesIn(text: string): DateParts[] {
  const out: DateParts[] = [];
  const add = (month: number, day: number, year: string | undefined): void => { if (valid(month, day)) out.push({ month, day, year: year ? Number(year) : null }); };
  for (const m of text.matchAll(MONTH_FIRST)) add(monthOf(m[1]!), Number(m[2]), m[3]);
  for (const m of text.matchAll(DAY_FIRST)) add(monthOf(m[2]!), Number(m[1]), m[3]);
  for (const m of text.matchAll(ISO)) add(Number(m[2]), Number(m[3]), m[1]);
  for (const m of text.matchAll(SLASH)) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a > 12 && b <= 12) add(b, a, m[3]);
    else if (b > 12 && a <= 12) add(a, b, m[3]);
    else if (a === b) add(a, b, m[3]);
  }
  return out;
}

/** The first date in `needle`, or null when the needle is not a date. */
export function parseDate(needle: string): DateParts | null {
  return datesIn(needle)[0] ?? null;
}

/** True when `haystack` states the date `needle` names. A year in the needle must match a year in the haystack. */
export function containsDate(haystack: string, needle: string): boolean {
  const want = parseDate(needle);
  if (!want) return false;
  return datesIn(haystack).some((got) => got.month === want.month && got.day === want.day && (want.year === null || got.year === null || got.year === want.year));
}
