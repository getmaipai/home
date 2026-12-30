import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const tokens = readFileSync(join(import.meta.dir, "tokens.css"), "utf8");

describe("chat look", () => {
  test("the reading column is 720px", () => {
    expect(tokens).toMatch(/\.aui-root\.aui-thread-root\s*\{\s*--thread-max-width:\s*45rem\s*!important;/);
  });

  test("the user message is the kit's own bubble, with no Home override", () => {
    expect(tokens).not.toContain("aui-user-message-content");
  });
});

// PREP-21 (owner, 2026-12-30): the composer radius is now Home's 14px token.
test("Home leaves the chat look's type alone", () => {
  const css = ["tokens.css", "pages/chatReplyMarkdown.css"].map((f) => readFileSync(join(import.meta.dir, f), "utf8")).join("\n");
  for (const token of ["--aui-message-font-size:", "--aui-message-line-height:"]) expect(css).not.toContain(token);
});

test("the chat pane's surfaces come from the look, not from the body tones", () => {
  const css = readFileSync(join(import.meta.dir, "tokens.css"), "utf8");
  expect(css).toMatch(/\[data-slot="chat-pane"\]\s*\{\s*--shell-main:\s*var\(--background\);\s*--shell-composer-bg:\s*var\(--card\);/);
});
