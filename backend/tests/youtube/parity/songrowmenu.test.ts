import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A YouTube Music row shows Play; blocking and starting a station sit in the row's menu, so a list is not a wall of pills.
type Action = { label: string; group?: string };
const rowActions = (node: unknown): Action[][] => {
  if (Array.isArray(node)) return node.flatMap(rowActions);
  if (!node || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) => (key === "row_actions" ? [value as Action[]] : rowActions(value)));
};

test("block and start station are inside the row menu on every music page", () => {
  for (const page of ["youtube-collection", "search"]) {
    const rows = rowActions(JSON.parse(readFileSync(join(import.meta.dir, `../../../packages/audio/pages/${page}.json`), "utf8")));
    const buried = rows.flat().filter((action) => /^(Block this|Start station)/.test(action.label));
    expect(buried.length).toBeGreaterThan(0);
    for (const action of buried) expect(action.group).toBe("More");
  }
});
