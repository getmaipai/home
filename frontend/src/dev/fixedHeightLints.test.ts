import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fixedHeightFindings, fixedHeightProblems } from "./fixedHeightLints";

// CHAT-24: large text must grow a bar, not clip it.
const SRC = fileURLToPath(new URL("..", import.meta.url));
const baseline = JSON.parse(readFileSync(fileURLToPath(new URL("./fixed-height-baseline.json", import.meta.url)), "utf8")) as Record<string, number>;
const tokens = readFileSync(fileURLToPath(new URL("../shell/tokens.css", import.meta.url)), "utf8");

describe("fixed height lint (CHAT-24)", () => {
  test("h-13 and h-[48px] fail, min-h-13, h-full and a decorative spacer pass", () => {
    const bad = { "shell/a.tsx": `<header className="hidden h-13 lg:flex">x</header><div className="lg:h-[48px]">y</div>` };
    expect(fixedHeightFindings(SRC, bad)).toEqual({ "shell/a.tsx": 2 });
    const good = { "shell/a.tsx": `<header className="min-h-13 h-full">x</header><div aria-hidden className="h-8" />` };
    expect(fixedHeightFindings(SRC, good)).toEqual({});
  });

  test("a listed text bar may not use a fixed height even when a baseline allows it", () => {
    expect(fixedHeightProblems({ "shell/pages/ChatPage.tsx": 1 }, { "shell/pages/ChatPage.tsx": 1 })[0]).toContain("text bar");
  });

  test("growth and stale entries are reported", () => {
    expect(fixedHeightProblems({ "x.tsx": 2 }, { "x.tsx": 1 })[0]).toContain("grew");
    expect(fixedHeightProblems({}, { "x.tsx": 1 })[0]).toContain("stale");
  });

  test("the real source tree matches the shrink-only baseline and the chat header grows", () => {
    const problems = fixedHeightProblems(fixedHeightFindings(SRC), baseline);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("the settings column, the composer row and its text scale with the text size setting", () => {
    expect(tokens).toMatch(/html\[data-ease-text="160"\]\s*\{[^}]*--settings-column-width:\s*\d+px/);
    for (const name of ["row-height", "text-size"]) expect(tokens).toMatch(new RegExp(`--composer-compact-${name}:\\s*[\\d.]+rem`));
  });
});
