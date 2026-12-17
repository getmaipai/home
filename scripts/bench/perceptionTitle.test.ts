// PERCEPT-01: the title bench passes only with 20 different scored clips and a verdict that matches the score.
import { expect, test } from "bun:test";
import { namesTitle, problems, verdictFor, type TitleResult } from "./perceptionTitle";

const rows = (correct: number, count = 20) => Array.from({ length: count }, (_, i) => ({ sha256: `clip-${i}`, title: `Title ${i}`, answer: i < correct ? `Title ${i}` : "I cannot tell", correct: i < correct }));

test("an answer names a title whatever its case, punctuation or leading article", () => {
  expect(namesTitle("This looks like the Quiet Harbor, season two.", "The Quiet Harbor")).toBe(true);
  expect(namesTitle("I cannot tell", "The Quiet Harbor")).toBe(false);
  expect(namesTitle("Uptown", "Up")).toBe(false);
});

test("fewer than 20 clips, a repeated clip, a wrong score or a wrong verdict do not pass", () => {
  const good: TitleResult = { rows: rows(15), verdict: verdictFor(15) };
  expect(problems(good)).toEqual([]);
  expect(problems(null)).not.toEqual([]);
  expect(problems({ rows: rows(15, 19), verdict: verdictFor(15) })).not.toEqual([]);
  expect(problems({ ...good, rows: good.rows.map((row) => ({ ...row, sha256: "same" })) })).not.toEqual([]);
  expect(problems({ ...good, rows: good.rows.map((row) => ({ ...row, correct: true })) })).not.toEqual([]);
  expect(problems({ rows: rows(3), verdict: verdictFor(15) })).not.toEqual([]);
});
