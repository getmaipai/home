import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// I1 (owner, 2026-12-26): the chat list column read squished. Rows get more height (a min-height, never a fixed one) and a wider column at
// desktop width, set through the kit's own tokens on the chat rail, so no className touches a kit Element (rule 9).
const css = readFileSync(join(import.meta.dir, "../shell/tokens.css"), "utf8");

function railTokenPx(name: string): number {
  const blocks = [...css.matchAll(/(\[data-slot="chat-rail"\][^{]*)\{([^}]*)\}/g)].filter((m) => m[2]!.includes(name));
  expect(blocks.length).toBeGreaterThan(0);
  const raw = new RegExp(`${name}:\\s*([0-9.]+)(px|rem)`).exec(blocks[blocks.length - 1]![2]!)!;
  return raw[2] === "rem" ? Number(raw[1]) * 16 : Number(raw[1]);
}

test("chat list rows are at least 44px tall and not fixed", () => {
  expect(railTokenPx("--aui-thread-list-item-min-height")).toBeGreaterThanOrEqual(44);
  expect(railTokenPx("--aui-thread-list-row-min-height")).toBeGreaterThanOrEqual(44);
  expect(css).not.toMatch(/\[data-slot="chat-rail"\][^{]*\{[^}]*(?<![-\w])height:\s*\d/);
});

test("row padding and nested project rows have more room", () => {
  expect(railTokenPx("--aui-thread-list-row-padding-x")).toBeGreaterThanOrEqual(12);
  expect(railTokenPx("--aui-thread-list-project-items-indent")).toBeGreaterThanOrEqual(28);
  expect(railTokenPx("--aui-thread-list-project-show-more-height")).toBeGreaterThanOrEqual(40);
});

test("nested helper rows and the second line have room", () => {
  expect(railTokenPx("--aui-thread-list-children-indent")).toBeGreaterThanOrEqual(24);
  expect(railTokenPx("--aui-thread-list-line-height")).toBeGreaterThanOrEqual(20);
});

test("the chat column is 320px wide at desktop width", () => {
  const m = /@media\s*\(min-width:\s*1280px\)\s*\{\s*\[data-slot="section-sidebar"\]:has\(\[data-slot="chat-rail"\]\)\s*\{\s*--settings-column-width:\s*(\d+)px/.exec(css);
  expect(m).toBeTruthy();
  expect(Number(m![1])).toBeGreaterThanOrEqual(320);
});
