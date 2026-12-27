import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addRow, duplicateIds } from "./backlogIds";

const backlog = `# Backlog
- [ ] **ALPHA-01: first** (S).
  A second line of the first row.
- [x] **BETA-02: second** (S). Mentions ALPHA-01.
`;
const row = "- [ ] **GAMMA-03: third** (S).";

describe("backlog item ids", () => {
  test("docs/BACKLOG.md has no duplicated item id", () => {
    expect(duplicateIds(readFileSync(join(import.meta.dir, "..", "docs", "BACKLOG.md"), "utf8"))).toEqual([]);
  });

  test("a repeated id is reported with its count, ticked or not", () => {
    expect(duplicateIds(`${backlog}- [x] **ALPHA-01: again** (S).\n`)).toEqual([["ALPHA-01", 2]]);
  });

  test("indented and in-progress rows count too", () => {
    expect(duplicateIds(`${backlog}  - [~] **ALPHA-01: again** (S).\n`)).toEqual([["ALPHA-01", 2]]);
  });
});

// The cause of 4,072 copies of one row: `sed "${line}r row"` with an empty $line (the anchor grep matched nothing) appends after every line.
describe("adding a row", () => {
  test("goes once, after the anchor row and its continuation lines", () => {
    const next = addRow(backlog, "ALPHA-01", row);
    expect(next.split(row).length - 1).toBe(1);
    expect(next).toContain(`A second line of the first row.\n${row}\n- [x] **BETA-02`);
  });

  test("after an indented anchor, its indented siblings stay below", () => {
    const nested = "  - [ ] **SUB-01: a**\n    more\n  - [ ] **SUB-02: b**\n";
    expect(addRow(nested, "SUB-01", row)).toBe(`  - [ ] **SUB-01: a**\n    more\n${row}\n  - [ ] **SUB-02: b**\n`);
  });

  test("a missing or empty anchor is refused, never read as every line", () => {
    expect(() => addRow(backlog, "TOOLS-LOAD-01", row)).toThrow("TOOLS-LOAD-01");
    expect(() => addRow(backlog, "", row)).toThrow();
  });

  test("an id already there, a second line or a non-row is refused", () => {
    expect(() => addRow(backlog, "ALPHA-01", "- [ ] **BETA-02: copy** (S).")).toThrow("BETA-02");
    expect(() => addRow(backlog, "ALPHA-01", `${row}\n${row}`)).toThrow();
    expect(() => addRow(backlog, "ALPHA-01", "just words")).toThrow();
  });
});
