// T3-02: Code has Chat's quote-a-selection parts, and the quoted words travel with the sent message.
import { describe, expect, test } from "bun:test";
import { threadComponents } from "@/apps/code/CodeThread";
import { withQuote } from "@/apps/chat/quoteText";

describe("Code: quote a selection", () => {
  test("the thread is given the kit's selection toolbar and composer preview", () => {
    for (const components of [threadComponents(false), threadComponents(true), threadComponents(true, true)]) {
      expect(components.SelectionToolbar).toBeDefined();
      expect(components.ComposerQuotePreview).toBeDefined();
    }
  });
  test("the quote leads the message, every line marked", () => {
    expect(withQuote({ text: "one\r\ntwo" }, "do it")).toBe("> one\n> two\n\ndo it");
    expect(withQuote(undefined, "do it")).toBe("do it");
    expect(withQuote({ text: "  " }, "do it")).toBe("do it");
  });
});
