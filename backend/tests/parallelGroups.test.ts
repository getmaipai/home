import { expect, test } from "bun:test";
import { parallelGroups } from "@/lib/parallelGroups";

test("reads run together, anything that changes runs alone, order kept", () => {
  const r = (id: string) => ({ id, readOnly: true });
  const w = (id: string) => ({ id, readOnly: false });
  expect(parallelGroups([r("a"), r("b"), w("c"), r("d"), w("e"), w("f")]).map((g) => g.map((c) => c.id))).toEqual([["a", "b"], ["c"], ["d"], ["e"], ["f"]]);
  expect(parallelGroups([])).toEqual([]);
});
