import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// CHAT-02 (owner): finding a control by its label text breaks the moment copy is translated, because the selector embeds
// English words. The lookup goes through a stable hook instead: `data-testid` for tests and tooling, or a ref when the code
// itself needs the element. Every line that reaches into the DOM with querySelector(All), closest or matches against an
// `[aria-label` selector is flagged, so the pattern can only shrink. Test files are skipped: they assert on their own markup.
const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Every `.ts`/`.tsx` under `src`, relative to it, skipping `.test.` files and the `dev` folder. */
function sourceFiles(): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .map((name) => name.replaceAll("\\", "/"))
    .filter((rel) => /\.(?:ts|tsx)$/.test(rel))
    .filter((rel) => !rel.includes(".test."))
    .filter((rel) => !rel.split("/").includes("dev"));
}

/** Lines that look a control up by its aria-label text. */
const LABEL_LOOKUP = /\b(querySelector(All)?|closest|matches)\(.*\[aria-label/;

/** The handful of pre-existing lookups, each pinned to one file and line so a new one still fails. */
const ALLOW: Record<string, number[]> = {
  // Arrow keys walk the Today cards; the handler only acts while focus sits inside the card grid.
  "shell/pages/dashboard/TodaySection.tsx": [109],
};

/** Findings as `file:line`, minus the pinned allowances. */
function findings(): string[] {
  const out: string[] = [];
  for (const rel of sourceFiles()) {
    const allowed = ALLOW[rel] ?? [];
    readFileSync(`${SRC}${rel}`, "utf8").split("\n").forEach((line, i) => {
      if (!LABEL_LOOKUP.test(line)) return;
      if (allowed.includes(i + 1)) return;
      out.push(`${rel}:${i + 1}`);
    });
  }
  return out;
}

describe("DOM label lookup lint (CHAT-02)", () => {
  test("no shipped source finds a control by aria-label text", () => {
    expect(findings()).toEqual([]);
  });

  test("the matcher catches a plain aria-label lookup", () => {
    const line = `document.querySelector('[aria-label="Search"]')`;
    expect(LABEL_LOOKUP.test(line)).toBe(true);
  });
});
