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
    // Body size and leading are the chat look's (17px on 1.6): the look bundle carries them for the chat pane, and Home sets no second copy.
    const look = readFileSync(Bun.resolveSync("@maipai/ui/src/tokens.css", import.meta.dir), "utf8");
    const pane = look.slice(look.indexOf('\n:is([data-slot="chat-pane"], body:has([data-slot="chat-shell"])) {'));
    const body = pane.slice(0, pane.indexOf("\n}"));
    expect(body).toMatch(/--aui-message-font-size:\s*1\.0625rem;/);
    expect(body).toMatch(/--aui-message-line-height:\s*1\.6;/);
    expect(tokens).not.toMatch(/--aui-message-(font-size|line-height):/);
    expect(tokens).toMatch(/--aui-message-action-bar-overlap:\s*1\.875rem/);
    expect(tokens).toMatch(/--status-footer-font-size:\s*0\.8125rem/);
    expect(tokens).not.toMatch(/\[data-slot="aui_assistant-message-content"\]\s*\{\s*font-size/);
  });
});
