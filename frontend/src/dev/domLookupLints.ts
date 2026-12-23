import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

// CHAT-02: non-test code never finds a control by its label text. A translated or reworded label would break the lookup, so the
// code reaches for a stable marker (`data-control`, `data-slot`, `data-testid`) or a ref instead.

/** Attribute selectors that carry copy: `[aria-label...]`, `[title=...]`, `[placeholder=...]`, `[alt=...]`. */
const LABEL_SELECTOR = /\[(?:aria-label|aria-labelledby)\b|\[(?:title|placeholder|alt)[~|^$*]?=/;
/** Reading a label back off an element to compare it. */
const LABEL_READ = /getAttribute\(\s*["'](?:aria-label|title|placeholder)["']\s*\)/;
/** Text of a node found in the live document (matching on what the user reads). */
const TEXT_LOOKUP = /\b(?:document|activeElement|querySelector(?:All)?\([^)]*\))[^;]*\.(?:textContent|innerText)\b|:(?:contains|has-text)\(/;

export const DOM_LOOKUP_PATTERNS: Array<[string, RegExp]> = [["label selector", LABEL_SELECTOR], ["label attribute read", LABEL_READ], ["text lookup", TEXT_LOOKUP]];

/** Number of label-based lookups in one source text. Lines of JSX that only set `aria-label="..."` do not match. */
export function domLookupCount(source: string): number {
  return source.split("\n").filter((line) => DOM_LOOKUP_PATTERNS.some(([, pattern]) => pattern.test(line))).length;
}

function sourceFiles(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[])
    .map((name) => name.replaceAll("\\", "/"))
    .filter((rel) => /\.(?:ts|tsx)$/.test(rel) && !/\.test\.[jt]sx?$/.test(rel) && !rel.split("/").some((part) => part === "dev" || part === "tests"))
    .map((rel) => join(root, rel));
}

/** Per-file counts for the source tree (or for fixture sources). */
export function domLookupFindings(srcRoot: string, fixtures?: Record<string, string>): Record<string, number> {
  const sources = fixtures ?? Object.fromEntries(sourceFiles(srcRoot).map((path) => [relative(srcRoot, path), readFileSync(path, "utf8")]));
  const out: Record<string, number> = {};
  for (const [file, source] of Object.entries(sources)) {
    const count = domLookupCount(source);
    if (count > 0) out[file] = count;
  }
  return out;
}

/** Shrink-only comparison: new files, growth and stale (too high) baseline numbers are problems. */
export function domLookupProblems(measured: Record<string, number>, baseline: Record<string, number>): string[] {
  const problems: string[] = [];
  for (const [file, count] of Object.entries(measured)) {
    if (baseline[file] === undefined) problems.push(`${file}: ${count} label lookup(s); use a data-control marker or a ref`);
    else if (count > baseline[file]) problems.push(`${file}: grew from ${baseline[file]} to ${count}; use a data-control marker or a ref`);
  }
  for (const [file, count] of Object.entries(baseline)) if ((measured[file] ?? 0) < count) problems.push(`${file}: baseline is stale (${count}, measured ${measured[file] ?? 0}); lower it`);
  return problems;
}
