import { describe, expect, test } from "bun:test";
import { byAisle } from "./aisles";

const item = (text: string, aisle?: "produce" | "frozen") => ({ id: `item-${text}00`, text, done: false, due_at: null, created_at: "2026-12-29T00:00:00.000Z", aisle: aisle ?? null, aisle_by: null });

describe("byAisle", () => {
  test("unsorted first, then sections in store order, empty ones left out", () => {
    const out = byAisle([item("peas", "frozen"), item("thing"), item("kale", "produce")]);
    expect(out.map((group) => [group.aisle, group.items.map((i) => i.text)])).toEqual([[null, ["thing"]], ["produce", ["kale"]], ["frozen", ["peas"]]]);
  });
});
