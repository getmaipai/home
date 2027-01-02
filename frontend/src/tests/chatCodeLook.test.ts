// Look audit (chat and code): the slips that made these screens read as unfinished, held as source rules so they do not come back.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (path: string): string => readFileSync(join(import.meta.dir, "..", path), "utf8");

describe("chat and code look", () => {
  test("the add menu's headings are the kit's menu label, not a larger hand-made one", () => {
    const menu = source("apps/chat/composerAddMenu.tsx");
    expect(menu).not.toContain("uppercase");
    expect(menu).toContain("<ComposerMenuLabel>");
  });
  test("the Changes tab does not repeat its own tab name as a heading, and file names use the small code size", () => {
    const tabs = source("apps/code/SessionTabs.tsx");
    expect(tabs).not.toMatch(/<h3[^>]*>\{i18n\._\(\{ id: "Changes"/);
    expect(tabs).not.toMatch(/font-mono text-body/);
  });
  test("progress cards draw their state icon instead of an empty circle", () => {
    const cards = source("apps/progress/ProgressTab.tsx").match(/<StatusCard [^\n]*/g) ?? [];
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) expect(card).toContain('textStyle="status"');
  });
  test("the chat title wraps to a second line before it is cut, and the run cards fill the column", () => {
    expect(source("apps/chat/chatHeaderBar.tsx").match(/line-clamp-2/g)?.length).toBeGreaterThanOrEqual(2);
    const thread = source("apps/code/CodeThread.tsx");
    for (const card of ["<TerminalBlock ", "<ChangedFiles "]) expect(thread.slice(thread.indexOf(card)).split("\n")[0]).toContain('width="fill"');
  });
  test("a nearly empty context window draws no bar", () => {
    expect(source("apps/code/CodeThread.tsx")).toMatch(/contextFraction\([^)]*\) \?\? 1\) >= 0\.01/);
  });
});
