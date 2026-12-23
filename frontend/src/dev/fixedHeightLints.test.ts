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

  // CHAT-24b: the kit pads the rail in rem but sizes it in px, so at the larger text sizes the item shrank below its icon and the
  // status dot sat on top of it. Home widens the rail with the text; the kit sets the width on `body.style-*`, so the rule is on `body[class]`.
  test("the rail widens with the text size so its icons are not squeezed", () => {
    const widths: Record<string, number> = {};
    const icons: Record<string, number> = {};
    for (const size of ["120", "140", "160"]) {
      const block = tokens.match(new RegExp(`html\\[data-ease-text="${size}"\\] body\\[class\\]\\s*\\{([^}]*)\\}`));
      expect(block, `rail tokens for text ${size}`).not.toBeNull();
      const read = (name: string) => Number(block![1]!.match(new RegExp(`--rail-${name}:\\s*(\\d+)px`))?.[1]);
      widths[size] = read("width");
      icons[size] = read("icon-size");
      // The icon and the row grow with the text, so the rem-sized status dot stays a corner badge instead of covering the icon.
      expect(icons[size]!).toBeGreaterThan(14);
      expect(read("row-height")).toBeGreaterThan(32);
    }
    expect(widths["120"]!).toBeGreaterThan(48);
    expect(widths["140"]!).toBeGreaterThan(widths["120"]!);
    expect(widths["160"]!).toBeGreaterThan(widths["140"]!);
    // The kit's nav padding is 0.45rem a side and an item needs its icon plus 2 x 8px padding: width >= 2 x pad + 30.
    for (const [size, width] of Object.entries(widths)) expect(width).toBeGreaterThanOrEqual(Math.ceil(2 * 0.45 * 16 * (Number(size) / 100) + icons[size]! + 16));
  });
});
