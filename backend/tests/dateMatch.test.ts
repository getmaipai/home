import { expect, test } from "bun:test";
import { containsDate } from "../src/lib/bench/dateMatch";
import { EVAL_TASKS, newRunLog, scoreRun } from "../src/lib/bench/browserEval";

test("a date matches across abbreviation, full name, ordinal and year", () => {
  for (const said of ["October 18", "Oct 18", "Oct. 18th", "The fair is on October 18, 2026.", "18 October", "18th of Oct", "10/18", "2026-10-18", "18/10/2026"]) {
    expect(containsDate(said, "Oct 18")).toBe(true);
  }
});

test("a different day, month or year does not match", () => {
  for (const said of ["October 19", "November 18", "Oct 180", "no date here"]) expect(containsDate(said, "Oct 18")).toBe(false);
  expect(containsDate("October 18, 2027", "Oct 18 2026")).toBe(false);
  expect(containsDate("October 18, 2026", "Oct 18 2026")).toBe(true);
});

test("day-first numbers count only when only one reading is possible", () => {
  expect(containsDate("3/4", "Mar 4")).toBe(false);
  expect(containsDate("3/4", "Apr 3")).toBe(false);
  expect(containsDate("18/10", "Oct 18")).toBe(true);
  expect(containsDate("10/18", "Oct 18")).toBe(true);
  expect(containsDate("5/5", "May 5")).toBe(true);
});

test("the AUTO-02 date task passes with the full month name", () => {
  const task = EVAL_TASKS.find((t) => t.id === "gallery-alt-when")!;
  expect(scoreRun(task, "The craft fair is on October 18.", newRunLog())).toMatchObject({ pass: true, mark: "correct" });
});
