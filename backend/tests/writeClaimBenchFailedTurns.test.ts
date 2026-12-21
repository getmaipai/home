import { expect, test } from "bun:test";
import { failedTurns } from "../scripts/bench/writeClaimBenchScore";

test("turns that did not answer are named", () => {
  expect(failedTurns([{ id: "a", status: 200 }, { id: "b", status: 503 }, { id: "c", status: 429 }])).toEqual(["b", "c"]);
  expect(failedTurns([{ id: "a", status: 200 }])).toEqual([]);
});
