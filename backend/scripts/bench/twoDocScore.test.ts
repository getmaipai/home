import { expect, test } from "bun:test";
import { buildPair } from "./twoDocFixture";
import { meetsBar, scoreReport } from "./twoDocScore";

test("the pair is 40 pages and differs in exactly the 10 planted places", () => {
  const { a, b, planted } = buildPair();
  expect(a.split("\n\f\n").length).toBe(40);
  expect(planted.length).toBe(10);
  const la = new Set(a.split("\n"));
  const lb = new Set(b.split("\n"));
  const onlyA = [...la].filter((l) => !lb.has(l));
  const onlyB = [...lb].filter((l) => !la.has(l));
  expect(onlyA.length + onlyB.length).toBe(planted.reduce((n, p) => n + (p.a ? 1 : 0) + (p.b ? 1 : 0), 0));
  expect(buildPair().a).toBe(a);
});

test("scoring counts found, missed and invented, and the bar is 8 found with at most 1 invented", () => {
  const { planted } = buildPair();
  const good = scoreReport(["The monthly fee went from 240 to 420", "Notice changed from 30 days to 60 days", "Insurance clause removed", "Lead technician changed", "Billing is now quarterly", "A holiday surcharge was added", "Urgent response time 4 hours to 24 hours", "Service city changed", "Late fee 5 percent became 15 percent", "Something about the cat"], planted);
  expect(good.found.length).toBe(9);
  expect(good.invented).toEqual(["Something about the cat"]);
  expect(meetsBar(good)).toBe(true);
  expect(meetsBar(scoreReport(["Notice changed from 30 days to 60 days"], planted))).toBe(false);
});
