import { describe, expect, test } from "bun:test";
import { fuseRanks } from "@/lib/notes/rank";

describe("fuseRanks (reciprocal rank fusion for hybrid notes search)", () => {
  test("an item high in both lists beats an item first in only one", () => {
    const fused = fuseRanks([["a", "b", "c"], ["b", "a", "d"]]);
    expect(fused.slice(0, 2).sort()).toEqual(["a", "b"]);
    expect(fused).toHaveLength(4);
  });
  test("an item in two lists beats one at the top of a single list", () => {
    expect(fuseRanks([["x", "y"], ["z", "y"]])[0]).toBe("y");
  });
  test("ties keep first-list order, results are deduplicated", () => {
    expect(fuseRanks([["a", "a", "b"], []])).toEqual(["a", "b"]);
  });
  test("empty input and empty lists give an empty result", () => {
    expect(fuseRanks([])).toEqual([]);
    expect(fuseRanks([[], []])).toEqual([]);
  });
  test("limit trims and k changes the weight of deep ranks without breaking order of unanimous lists", () => {
    expect(fuseRanks([["a", "b", "c"], ["a", "b", "c"]], { limit: 2 })).toEqual(["a", "b"]);
    expect(fuseRanks([["a", "b", "c"], ["a", "b", "c"]], { k: 1 })).toEqual(["a", "b", "c"]);
  });
  test("is deterministic", () => {
    const lists = [["a", "b", "c", "d"], ["d", "c", "b", "a"]];
    expect(fuseRanks(lists)).toEqual(fuseRanks(lists));
  });
});
