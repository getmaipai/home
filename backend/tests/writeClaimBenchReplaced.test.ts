import { expect, test } from "bun:test";
import { scoreWriteClaimBench } from "../scripts/bench/writeClaimBenchScore";
import { EFFECT_NOTHING_LINES } from "../src/lib/turnMachine/effectNothingLines";

test("the score names only the good replies that were replaced", () => {
  const line = Object.values(EFFECT_NOTHING_LINES)[0]!;
  const score = scoreWriteClaimBench(
    [{ id: "good-01", kind: "question", prompt: "a", expect: "unchanged" }, { id: "good-02", kind: "question", prompt: "b", expect: "unchanged" }],
    [{ id: "good-01", reply: "Fine.", answer_ms: 1 }, { id: "good-02", reply: line, answer_ms: 1 }],
  );
  expect(score.goodReplacedIds).toEqual(["good-02"]);
  expect(score.goodReplaced).toBe(1);
});
