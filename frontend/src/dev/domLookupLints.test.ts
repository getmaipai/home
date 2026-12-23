import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { domLookupFindings, domLookupProblems } from "./domLookupLints";

// CHAT-02: finding a control by label text breaks when copy is translated. Lookups use a stable marker instead.
const SRC = fileURLToPath(new URL("..", import.meta.url));
const baseline = JSON.parse(readFileSync(fileURLToPath(new URL("./dom-lookup-baseline.json", import.meta.url)), "utf8")) as Record<string, number>;

describe("DOM label lookup lint (CHAT-02)", () => {
  test("a bad snippet fails: aria-label selector, label read, text lookup", () => {
    const bad = {
      "a.tsx": `document.querySelector('button[aria-label="Send"]')?.click();`,
      "b.tsx": `const l = el.getAttribute("aria-label");`,
      "c.tsx": `const t = document.activeElement?.textContent;`,
      "d.tsx": `root.closest("[title='Close']"); root.querySelector("textarea[aria-label]");`,
    };
    expect(domLookupFindings(SRC, bad)).toEqual({ "a.tsx": 1, "b.tsx": 1, "c.tsx": 1, "d.tsx": 1 });
    expect(domLookupProblems(domLookupFindings(SRC, bad), {})).toHaveLength(4);
  });

  test("a marker lookup and a JSX label pass", () => {
    const good = {
      "a.tsx": `document.querySelector('[data-control="send"]')?.click(); const x = <button aria-label="Send" data-control="send" />;`,
    };
    expect(domLookupFindings(SRC, good)).toEqual({});
  });

  test("growth and stale entries are reported", () => {
    expect(domLookupProblems({ "x.tsx": 2 }, { "x.tsx": 1 })[0]).toContain("grew");
    expect(domLookupProblems({}, { "x.tsx": 1 })[0]).toContain("stale");
  });

  test("the real source tree matches the shrink-only baseline", () => {
    const problems = domLookupProblems(domLookupFindings(SRC), baseline);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
