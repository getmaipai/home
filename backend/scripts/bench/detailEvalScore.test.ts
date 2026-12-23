import { describe, expect, test } from "bun:test";
import { ROWS } from "./detailEvalRows";
import { badReplies, idealReplies, scoreAll, scoreSitting } from "./detailEvalScore";

describe("the 30 row detail eval scorer", () => {
  test("there are 30 rows, numbered 1 to 30", () => expect(ROWS.map((r) => r.id)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1)));
  test("the human-ideal replies pass every row", () => {
    const result = scoreAll(idealReplies());
    expect(result.rows.filter((r) => !r.pass).map((r) => `${r.id}: ${r.failures.join("; ")}`)).toEqual([]);
  });
  test("today's bad replies fail the scored rows, including the five in a row", () => {
    const result = scoreAll(badReplies());
    const failing = new Set(result.rows.filter((r) => !r.pass).map((r) => r.id));
    for (const id of [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 14, 18, 19, 20, 21, 24, 28]) expect(failing.has(id)).toBe(true);
    expect(scoreSitting(Array(5).fill("I see you there in glasses and a hoodie sitting in that gaming chair.")).length).toBeGreaterThan(2);
  });
  test("a missing reply is a failure, never a pass", () => expect(scoreAll({}).passed).toBe(0));
});
