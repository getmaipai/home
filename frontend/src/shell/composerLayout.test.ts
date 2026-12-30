import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ELT-COMPOSER-KIT-01: the compact composer layout (48px row, 30px controls,
// 32px Send, 48px hit areas, the wrapped-text row, the 160px field cap) lives
// in the kit's `composerDensity: "compact"` (thread-composer.css), and the
// pixel contract is measured in a real browser by
// `bun run screenshots --composer-layout-review`. Home only selects the
// variant and sets colour tokens, so these tests pin that Home carries no
// structural rule against the kit's composer.
const read = (path: string) => readFileSync(join(import.meta.dir, path), "utf8");
const tokens = read("tokens.css");
const touchTargets = read("../shell/pages/chatTouchTargets.css");

describe("composer in Home (ELT-COMPOSER-KIT-01)", () => {
  test("the chat selects the kit's compact composer density", () => {
    expect(read("../apps/chat/elementBindings.ts")).toMatch(/composerDensity:\s*"compact"/);
  });

  test("Home's CSS holds no selector against the kit's composer markup", () => {
    for (const css of [tokens, touchTargets]) {
      expect(css).not.toContain("aui_composer-shell");
      expect(css).not.toContain("aui-composer-");
      expect(css).not.toContain("model-selector-trigger");
    }
  });

  test("PH3: on a phone the round mic, voice and send buttons are 44px (tokens only)", () => {
    const start = tokens.indexOf("@media (max-width: 639px) {\n  [data-slot=\"chat-pane\"] {\n  --composer-compact-row-height");
    expect(start).toBeGreaterThan(-1);
    const block = tokens.slice(start, tokens.indexOf("\n}\n", start));
    expect(block).toContain("--composer-compact-control-size: 44px");
    expect(block).toContain("--composer-compact-send-size: 44px");
  });

  test("Home only sets the kit's size and colour tokens for the composer", () => {
    const start = tokens.indexOf('[data-slot="chat-pane"] {\n  --composer-compact-row-height');
    expect(start).toBeGreaterThan(-1);
    const block = tokens.slice(start, tokens.indexOf("}", start));
    const declarations = block.split("\n").filter((line) => line.includes(":")).map((line) => line.trim().split(":")[0]!.replace("{", "").trim());
    expect(declarations.filter((name) => name.startsWith("--composer-compact-"))).toEqual([
      "--composer-compact-row-height",
      "--composer-compact-control-size",
      "--composer-compact-send-size",
      "--composer-compact-text-size",
      "--composer-compact-text-line",
      "--composer-compact-radius",
      "--composer-compact-inset-y",
      "--composer-compact-inset-start",
      "--composer-compact-inset-end",
      "--composer-compact-bg",
      "--composer-compact-border",
      "--composer-compact-border-focus",
    ]);
    expect(block).not.toMatch(/(^|\n)\s*(width|height|min-height|padding|display|border-radius|grid-template-areas)\s*:/);
  });

  test("PREP-21 and CHAT-24: the empty row is 42px (2.625rem) at the standard text size, with 28px controls, 26px Send and 14px text; the row and the text are rem so large text grows them", () => {
    const px = (name: string) => tokens.match(new RegExp(`${name}:\\s*(\\d+)px`))?.[1];
    const rem = (name: string) => Number(tokens.match(new RegExp(`${name}:\\s*([\\d.]+)rem`))?.[1]) * 16;
    expect(rem("--composer-compact-row-height")).toBe(42);
    expect(px("--composer-compact-control-size")).toBe("28");
    expect(px("--composer-compact-send-size")).toBe("26");
    expect(rem("--composer-compact-text-size")).toBe(14);
    expect(px("--composer-compact-inset-y")).toBe("0");
  });

  test("the Add menu and the text field pass no sizing class to kit parts", () => {
    expect(read("../apps/chat/composerAddMenu.tsx")).not.toContain("before:-inset");
    const waveform = read("../apps/chat/composerDictationWaveform.tsx");
    expect(waveform).toContain("ComposerInputField");
    expect(waveform).not.toContain("data-multiline");
    expect(waveform).not.toContain("max-h-");
  });
});

describe("chat history projects match the chat rows (COMPACT-03)", () => {
  test("project rows use the chat row size through the kit's row tokens", () => {
    expect(tokens).toContain("--aui-thread-list-row-min-height: 44px;");
    expect(tokens).toContain("--aui-thread-list-row-font-size: 0.875rem;");
    expect(tokens).toContain("--aui-thread-list-row-padding-x: 0.75rem;");
  });
  test("no per-row chevron (projects start open), and chats nest under the project name", () => {
    expect(tokens).toContain("--aui-thread-list-project-chevron-display: none;");
    expect(tokens).toContain("--aui-thread-list-project-items-indent: 1.75rem;");
    expect(tokens).toContain("--aui-thread-list-project-show-more-height: 2.75rem;");
    expect(tokens).toContain("--aui-assistant-action-bar-min-height: 1.75rem;");
  });
});
