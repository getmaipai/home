import { expect, test } from "bun:test";
import { damerauLevenshtein, fuzzyWordMatch, typoAllowance } from "./fuzzyMatch";

test("shared typo matcher folds case and accents and counts an adjacent swap once", () => {
  expect(damerauLevenshtein("Nová", "nova")).toBe(0);
  expect(damerauLevenshtein("abdc", "abcd")).toBe(1);
  expect(fuzzyWordMatch("abdc", "abcd")).toBe(true);
});

test("shared typo allowance follows typed word length exactly", () => {
  expect(["cat", "mail", "calendar", "reference"].map(typoAllowance)).toEqual([0, 1, 1, 2]);
  expect(fuzzyWordMatch("cat", "car")).toBe(false);
  expect(fuzzyWordMatch("calendar", "calender")).toBe(true);
  expect(fuzzyWordMatch("reference", "referenxe")).toBe(true);
});
