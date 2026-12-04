import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// The kit fills item_subtitle_field as a template ("{subtitle}"); a bare word is printed as that word on every tile (seen on Video Edit).
const root = join(import.meta.dir, "..", "packages");
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? (name === "node_modules" ? [] : files(path)) : name.endsWith(".json") ? [path] : [];
});
const bare = (node: unknown, path: string, out: string[]): void => {
  if (Array.isArray(node)) { node.forEach((item, index) => bare(item, `${path}[${index}]`, out)); return; }
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === "item_subtitle_field" && typeof value === "string" && !value.includes("{")) out.push(`${path}/${key}=${value}`);
    bare(value, `${path}/${key}`, out);
  }
};

test("every item_subtitle_field in a package page is a template with braces", () => {
  const found: string[] = [];
  for (const file of files(root)) {
    try { bare(JSON.parse(readFileSync(file, "utf8")), file.slice(root.length), found); } catch { /* not a page */ }
  }
  expect(found).toEqual([]);
});
