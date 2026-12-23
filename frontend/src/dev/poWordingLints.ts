// Wording lint over every locale catalog (docs/STYLE.md): no em dash (U+2014) and none of the banned filler words in a
// msgid or msgstr. The counts are entries per locale, pinned in po-wording-baseline.json; the baseline only shrinks.
import { readFileSync } from "node:fs";
import { parsePo } from "../../scripts/po";

export const FILLER = /\b(delve[sd]?|delving|seamless(ly)?|robust(ly|ness)?|leverag(e|es|ed|ing)|empower(s|ed|ing|ment)?|streamlin(e|es|ed|ing)|game-?changers?)\b/i;
export type PoWordingBaseline = Record<string, number>;

/** Ids of entries whose id or translation breaks the wording rules. */
export function poWordingFindings(po: string): string[] {
  return parsePo(po).filter((entry) => [entry.id, entry.msgstr].some((text) => text.includes("\u2014") || FILLER.test(text))).map((entry) => entry.id);
}

export function poWordingProblems(measured: Record<string, number>, baseline: PoWordingBaseline): string[] {
  const problems: string[] = [];
  for (const [locale, count] of Object.entries(measured)) {
    const allowed = baseline[locale];
    if (allowed === undefined) problems.push(`${locale}: no pinned baseline; add it to po-wording-baseline.json`);
    else if (count > allowed) problems.push(`${locale}: ${count} catalog entries break the wording rules, baseline allows ${allowed}; remove the em dash or filler word`);
    else if (count < allowed) problems.push(`${locale}: stale baseline (${allowed} allowed, ${count} found); lower it`);
  }
  return problems;
}

export function measureCatalogs(locales: string[], read: (locale: string) => string = (locale) => readFileSync(new URL(`../locales/${locale}/messages.po`, import.meta.url), "utf8")): Record<string, number> {
  return Object.fromEntries(locales.map((locale) => [locale, poWordingFindings(read(locale)).length]));
}
