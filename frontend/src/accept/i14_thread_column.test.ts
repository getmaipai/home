// I14: the thread has one text column (notice, speaker label and reply share a left offset) and one type system set by tokens.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");

describe("I14 thread column", () => {
  test("the notice and the speaker label use the reply's px-2 inset", () => {
    const notice = src("apps/code/ComputerNotice.tsx");
    const parts = src("apps/code/codeThreadParts.tsx");
    expect(notice).toMatch(/quiet \? "[^"]*\bpx-2\b/);
    expect(parts).toMatch(/data-slot="code-author"[^>]*className="-mb-4 [^"]*\bpx-2\b/);
  });

  test("body type, column width and the action bar overlap come from tokens", () => {
    const tokens = src("shell/tokens.css");
    expect(tokens).toMatch(/--aui-message-font-size:\s*0\.9375rem/);
    expect(tokens).toMatch(/--aui-message-line-height:\s*1\.5/);
    expect(tokens).toMatch(/--aui-message-action-bar-overlap:\s*1\.875rem/);
    expect(tokens).toMatch(/--status-footer-font-size:\s*0\.8125rem/);
    expect(tokens).not.toMatch(/\[data-slot="aui_assistant-message-content"\]\s*\{\s*font-size/);
  });
});
