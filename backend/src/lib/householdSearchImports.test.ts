import { test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

test("only packageHost and curiosity import low-level web search doors", () => {
  const root = join(import.meta.dir, "..");
  const allowed = new Set(["packageHost.ts", "curiosity.ts", "searxngHealth.ts"]); // infrastructure canary must observe raw SearXNG, without fallback
  const offenders: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !allowed.has(entry.name)) {
        const source = readFileSync(path, "utf8");
        if (/import[^;]*(?:searchPickedWebSources|searxngSearch)|(?:searchPickedWebSources|searxngSearch)[^;]*from\s+["']@\/lib\/packageHost/.test(source)) offenders.push(path);
      }
    }
  };
  visit(root);
  expect(offenders).toEqual([]);
});
