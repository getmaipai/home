// P2-T3 (decision 18): OpenCode and the local lane are gone from Home's source. Pi is the one agent on a computer and in the sandbox.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const full = join(dir, name); return statSync(full).isDirectory() ? (name === "migrations" ? [] : walk(full)) : /\.(ts|tsx|json|md)$/.test(name) ? [full] : []; });

test("no source file under backend/src names opencode or local-lane", () => {
  const hits = walk(join(import.meta.dir, "..", "src")).filter((file) => /opencode|local-lane/i.test(readFileSync(file, "utf8")) || /opencode/i.test(file));
  expect(hits.map((f) => f.slice(f.indexOf("backend/")))).toEqual([]);
});
