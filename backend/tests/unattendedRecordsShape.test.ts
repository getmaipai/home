// MODEL-BG-SPEC-01 gate half: the SHAPE of the two unattended-turn tables in lib/modelCatalog.ts. No network, no model.
// The coverage half (every shipped chat model has a measured result) needs real bench runs and stays in
// tests/unattendedRecords.test.ts, which runs only in the bench lane.
import { describe, expect, test } from "bun:test";
import * as catalog from "@/lib/modelCatalog";

type Table = Readonly<Record<string, string>>;

/** Every way a record in the two tables is malformed; an empty list means the shape is right. */
export function shapeProblems(passes: Table, misses: Table): string[] {
  const problems: string[] = [];
  for (const [name, table] of [["MEASURED_UNATTENDED", passes], ["MEASURED_UNATTENDED_FAIL", misses]] as const) {
    for (const [id, line] of Object.entries(table)) {
      if (id.trim() === "" || id !== id.toLowerCase() || /\s/.test(id)) problems.push(`${name}: bad model id "${id}"`);
      if (typeof line !== "string" || line.trim() === "") problems.push(`${name}.${id}: empty source line`);
      else {
        if (!/AGENT-ACTION-BENCH-01/.test(line)) problems.push(`${name}.${id}: source line does not name AGENT-ACTION-BENCH-01`);
        if (!/20\d\d-\d\d-\d\d/.test(line)) problems.push(`${name}.${id}: source line has no date`);
      }
    }
  }
  for (const id of Object.keys(passes)) if (id in misses) problems.push(`${id}: in both tables`);
  return problems;
}

describe("unattended-turn records have the right shape", () => {
  const passes = catalog.MEASURED_UNATTENDED;
  const misses = catalog.MEASURED_UNATTENDED_FAIL;

  test("both tables exist and are not empty", () => {
    expect(Object.keys(passes).length).toBeGreaterThan(0);
    expect(Object.keys(misses).length).toBeGreaterThan(0);
  });

  test("every record names its bench run and a date, and no model is in both tables", () => {
    expect(shapeProblems(passes, misses)).toEqual([]);
  });

  test("the checker catches each broken rule", () => {
    const good = "AGENT-ACTION-BENCH-01 run, 2026-12-16";
    expect(shapeProblems({ a: "no run named 2026-12-16" }, {})).toHaveLength(1);
    expect(shapeProblems({ a: "AGENT-ACTION-BENCH-01 undated" }, {})).toHaveLength(1);
    expect(shapeProblems({ a: "" }, {}).length).toBeGreaterThan(0);
    expect(shapeProblems({ a: good }, { a: good })).toEqual(["a: in both tables"]);
    expect(shapeProblems({ A: good }, {})).toHaveLength(1);
  });
});
