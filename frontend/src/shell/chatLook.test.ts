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
