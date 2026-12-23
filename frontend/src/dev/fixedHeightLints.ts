import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// CHAT-24: at the largest text size a bar with a fixed height clips its label. A bar that holds text uses `min-h-*` (it grows) and
// never `h-<n>`. Decorative pieces (aria-hidden spacers, progress tracks, switches) are exempt.
const FIXED_HEIGHT = /(?<![\w:[-])(?:(?:sm|md|lg|xl|max-sm|max-lg):)*h-(?:\d+(?:\.\d+)?|\[\d+(?:\.\d+)?(?:px|rem)\])(?![\w.-])/g;
const DECORATIVE = /aria-hidden|role="progressbar"|role="switch"|progress|data-testid="[^"]*(?:clearance|track)[^"]*"/;

/** Shell and chat files that hold bars with text: no fixed height at all, no baseline. */
export const TEXT_BAR_FILES = ["shell/pages/ChatPage.tsx", "shell/phoneMenuLinks.tsx", "shell/StatusIndicator.tsx", "shell/InstallDockRow.tsx"];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(path);
  }
  return out;
}

/** Fixed-height tokens per file (relative to src), on lines that are not decorative. */
export function fixedHeightFindings(src: string, sources?: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {};
  const entries: [string, string][] = sources
    ? Object.entries(sources)
    : ["shell", "apps/chat"].flatMap((dir) => sourceFiles(join(src, dir)).map((path): [string, string] => [relative(src, path), readFileSync(path, "utf8")]));
  for (const [file, text] of entries) {
    let count = 0;
    for (const line of text.split("\n")) if (!DECORATIVE.test(line)) count += line.match(FIXED_HEIGHT)?.length ?? 0;
    if (count) out[file] = count;
  }
  return out;
}

export function fixedHeightProblems(found: Record<string, number>, baseline: Record<string, number>): string[] {
  const problems: string[] = [];
  for (const file of TEXT_BAR_FILES) if (found[file]) problems.push(`${file}: a text bar has a fixed height (${found[file]}); use min-h-*`);
  for (const [file, count] of Object.entries(found)) {
    if (TEXT_BAR_FILES.includes(file)) continue;
    const allowed = baseline[file] ?? 0;
    if (count > allowed) problems.push(`${file}: fixed heights grew from ${allowed} to ${count}; use min-h-* so large text grows the bar`);
  }
  for (const [file, allowed] of Object.entries(baseline)) if ((found[file] ?? 0) < allowed) problems.push(`${file}: baseline is stale (${allowed} allowed, ${found[file] ?? 0} found); lower it`);
  return problems;
}
