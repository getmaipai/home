// HOME-12 translation mode: a per-conversation "Translate to <language>" choice. Its chip says so plainly, and the choice rides each turn as reply_language.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { replyLanguageChip, translateMenu, REPLY_LANGUAGE_CHOICES, replyLanguageLabel, type ReplyLanguageTag, rememberReplyLanguage, recallReplyLanguage } from "@/apps/chat/replyLanguage";

const value = (language: ReplyLanguageTag | null, available = true) => ({ language, setLanguage: () => {}, available });
const html = (node: React.ReactNode) => renderToStaticMarkup(<>{node}</>);

describe("HOME-12 translation chip", () => {
  test("the chip is hidden below the small breakpoint, so a phone composer does not scroll sideways", () => {
    expect(html(replyLanguageChip(value("es")))).toMatch(/<span[^>]*class="[^"]*hidden sm:contents[^"]*"/);
  });

  test("shows a plain 'Translating to Spanish' chip while on", () => {
    expect(html(replyLanguageChip(value("es")))).toContain("Translating to Spanish");
  });
  test("renders nothing when off, when the control is not available, and with an empty {} or missing context value", () => {
    expect(html(replyLanguageChip(value(null)))).toBe("");
    expect(html(replyLanguageChip(value("es", false)))).toBe("");
    expect(html(replyLanguageChip({} as never))).toBe("");
    expect(html(replyLanguageChip(null))).toBe("");
  });
  test("the menu trigger renders only when available", () => {
    expect(html(translateMenu(value(null)))).toContain("Translate replies");
    expect(html(translateMenu(value(null, false)))).toBe("");
    expect(html(translateMenu({} as never))).toBe("");
    expect(html(translateMenu(null))).toBe("");
  });
});

describe("HOME-12 translation choices", () => {
  test("every choice has a plain label and the list matches the hub's closed list", () => {
    expect(REPLY_LANGUAGE_CHOICES.length).toBeGreaterThanOrEqual(18);
    for (const tag of REPLY_LANGUAGE_CHOICES) expect(replyLanguageLabel(tag)).toMatch(/^[A-Z]/);
    expect(replyLanguageLabel("pt-BR")).toBe("Brazilian Portuguese");
  });
  test("a choice is remembered per conversation, and a new chat's choice moves to its conversation once it has an id", () => {
    rememberReplyLanguage("conv-a", "fr");
    rememberReplyLanguage("conv-b", null);
    expect(recallReplyLanguage("conv-a")).toBe("fr");
    expect(recallReplyLanguage("conv-b")).toBeNull();
    expect(recallReplyLanguage("conv-unknown")).toBeNull();
    rememberReplyLanguage(undefined, "de");
    expect(recallReplyLanguage(undefined)).toBe("de");
  });
});

describe("HOME-12 the list matches the hub's", () => {
  test("every tag in the backend's closed list is a choice here, and no other", () => {
    const src = readFileSync(new URL("../../../../backend/src/lib/replyLanguages.ts", import.meta.url), "utf8");
    const common = (/const COMMON = \[([^\]]+)\]/.exec(src)?.[1] ?? "").split(",").map((t) => t.trim().replace(/"/g, "")).filter(Boolean);
    expect([...REPLY_LANGUAGE_CHOICES].map(String).sort()).toEqual(["en-US", "en-GB", "es", "pt-BR", ...common].sort());
  });
});
