// Guard: the header comment of lib/backup.ts must match what the module does.
// Every function the header names must exist, every file and setting it names must exist,
// and every function the module exports must be named in the header.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as backup from "@/lib/backup";

const root = join(import.meta.dir, "..");
const source = readFileSync(join(root, "src/lib/backup.ts"), "utf8");
const header = source.split("\n").filter((l, i, all) => l.startsWith("//") && all.slice(0, i).every((p) => p.startsWith("//"))).join("\n");

describe("lib/backup.ts header matches the module", () => {
  test("the header exists and is at the top of the file", () => {
    expect(header.length).toBeGreaterThan(200);
  });

  test("every function the header names is defined in the module", () => {
    const named = [...header.matchAll(/\b([A-Za-z]+)\(\)/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(3);
    // Defined here, or re-exported from lib/restoreStaging.ts.
    const body = source.slice(source.indexOf("\nimport "));
    for (const fn of named) expect(body).toMatch(new RegExp(`function ${fn}\\b|^\\s+${fn},$`, "m"));
  });

  test("every file the header names exists", () => {
    const files = [...header.matchAll(/\b(lib\/[A-Za-z]+\.ts)/g)].map((m) => m[1]!);
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) expect(existsSync(join(root, "src", f))).toBe(true);
  });

  test("every setting key the header names is registered", () => {
    const keys = [...header.matchAll(/`(backup\.[a-z_]+)`/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(0);
    const registry = readFileSync(join(root, "src/settings/backupKeys.ts"), "utf8");
    for (const k of keys) expect(registry).toContain(`"${k}"`);
  });

  test("every function the module exports is named in the header", () => {
    const fns = Object.entries(backup).filter(([, v]) => typeof v === "function").map(([k]) => k);
    expect(fns.length).toBeGreaterThan(5);
    const missing = fns.filter((f) => !header.includes(f));
    expect(missing).toEqual([]);
  });
});
