import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// SCROLL-AXIS-01 (owner, 2026-12-03: the All / Songs / Sounds filter row scrolled up and down). CSS turns a one-axis scroll
// container into a two-axis one: `overflow-x: auto` makes `overflow-y` compute to `auto` as well, so a row a pixel taller than
// its box (a focus ring, a shadow, a rounded chip) scrolls vertically. Every sideways-scrolling row must say what happens on
// the other axis: `overflow-y-hidden` (or `overflow-y-clip`), or a vertical scroll on purpose with `overflow-y-auto`.
const SRC = fileURLToPath(new URL("..", import.meta.url));

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(path);
  }
  return out;
}

/** The only places a sideways scroller may leave the other axis unsaid. */
const ALLOW: { file: string; reason: string }[] = [];

describe("scroll axis lint", () => {
  test("every overflow-x-auto or overflow-x-scroll row also sets overflow-y", () => {
    const findings: string[] = [];
    for (const path of files(SRC)) {
      const rel = relative(SRC, path);
      if (ALLOW.some((a) => a.file === rel)) continue;
      readFileSync(path, "utf8").split("\n").forEach((line, i) => {
        if (/(?<![\w-])overflow-x-(auto|scroll)(?![\w-])/.test(line) && !/(?<![\w-])overflow-y-/.test(line)) findings.push(`${rel}:${i + 1} ${line.trim().slice(0, 110)}`);
      });
    }
    expect(findings).toEqual([]);
  });
});
