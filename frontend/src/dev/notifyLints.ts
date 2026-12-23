import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

export type NotifyBaseline = Record<string, number>;
export type NotifyFinding = { file: string; count: number };

/** CHAT-13: every notice goes through `notify` in lib/notify.ts. This counts direct sonner calls
 * (`toast(` and its dot variants) outside the helper. Dev fixtures and tests are not product code. */
const HELPER = "lib/notify.ts";
const TOAST_CALL = /(?<![\w.$])toast(?:\.(?:error|success|message|info|warning|loading|promise|custom|dismiss))?\s*\(/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

export function notifyFindings(srcRoot: string, fixtures?: Record<string, string>): NotifyFinding[] {
  const sources = fixtures ?? Object.fromEntries(sourceFiles(srcRoot).map((path) => [relative(srcRoot, path), readFileSync(path, "utf8")]));
  const found: NotifyFinding[] = [];
  for (const [file, source] of Object.entries(sources)) {
    if (file === HELPER) continue;
    if (!fixtures && (/\.test\.tsx?$/.test(file) || file.startsWith("dev/"))) continue;
    const count = [...withoutComments(source).matchAll(TOAST_CALL)].length;
    if (count) found.push({ file, count });
  }
  return found;
}

export function notifyBaselineProblems(findings: NotifyFinding[], baseline: NotifyBaseline): string[] {
  const problems: string[] = [];
  const measured = Object.fromEntries(findings.map((finding) => [finding.file, finding.count]));
  for (const [file, count] of Object.entries(measured)) {
    if (baseline[file] === undefined) problems.push(`${file}: new direct toast call(s) (${count}); use notify from lib/notify instead`);
    else if (count > baseline[file]) problems.push(`${file}: grew from ${baseline[file]} to ${count}; use notify from lib/notify instead`);
  }
  for (const [file, count] of Object.entries(baseline)) {
    const actual = measured[file] ?? 0;
    if (actual < count) problems.push(`${file}: baseline is stale (${count}, measured ${actual}); lower the baseline number`);
  }
  return problems;
}
