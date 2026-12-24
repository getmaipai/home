import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// One-off diagnostic scripts (names starting with two underscores) must never be committed under backend/src.
function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/^__.*\.(ts|tsx|js|mjs|sh)$/.test(e.name)) out.push(p);
  }
}

test("no stray one-off scripts (files named __*) are committed under backend/src", () => {
  const found: string[] = [];
  walk(join(import.meta.dir, "..", "src"), found);
  expect(found).toEqual([]);
});
