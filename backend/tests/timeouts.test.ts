import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as timeouts from "../src/lib/timeouts";

describe("turn timeout inventory", () => {
  test("exports only positive integer millisecond bounds", () => {
    // OPS-12: the frozen TIMEOUTS table is an object of the same bounds; check its values too.
    const values = Object.values(timeouts).flatMap((value) => typeof value === "object" && value !== null ? Object.values(value) : [value]);
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) expect(Number.isInteger(value) && value > 0).toBe(true);
  });

  test("turn entry points do not pass bare numeric deadlines to AbortSignal.timeout", () => {
    const root = resolve(import.meta.dir, "../src");
    const files = ["lib/turnMachine", "routes/turn.ts"];
    const paths = files.flatMap((entry) => {
      const full = resolve(root, entry);
      try { return [readFileSync(full, "utf8")]; }
      catch {
        const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
        const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
          const path = resolve(dir, name);
          return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [readFileSync(path, "utf8")] : [];
        });
        return walk(full);
      }
    });
    for (const source of paths) expect(source).not.toMatch(/AbortSignal\.timeout\(\s*\d/);
  });
});
